import { getSupabaseServerClient } from '../../lib/supabase.js';
import { getAutoSettings, serverCanSendReminders, type AutoSettings } from './auto-settings.js';
import { clearEligiblePaymentCache, listEligiblePaymentInvoices, startManualPaymentJourney } from './manual-journeys.js';
import type { PaymentState } from './payment-status.js';
import { balancesFor, readSapHeaders } from './sap-balance.js';
import { holdPaymentCase, markPaymentCasePaid } from './repository.js';
import { getReminderSettings } from './settings.js';
import { serverCanSendCombined } from './combined-service.js';
import { getCombinedSettings } from './combined-settings.js';
import { allRows, rowsForIds } from '../../lib/all-rows.js';

const AUTO_USER = 'automatic';
const RUN_EVERY_MS = 60_000;
const MAX_STARTS_PER_RUN = 5;
const MAX_STARTS_PER_HOUR = 30;
const RETRY_AFTER_FAILURE_MS = 15 * 60_000;

type Row = Record<string, unknown>;
type EligibleRow = Awaited<ReturnType<typeof listEligiblePaymentInvoices>>[number];

const SKIP_REASON: Partial<Record<PaymentState, string>> = {
  paid: 'Fully paid in SAP',
  cancelled: 'Cancelled in SAP',
  unknown: 'SAP did not report a payment status',
  unavailable: 'SAP could not be read just now',
};

/** Whether the automatic start would begin a journey for this invoice. The reason is plain words for the confirm screen. */
export function decideAutoStart(row: Pick<EligibleRow, 'payment' | 'dueDate' | 'customerNumber' | 'hold'>, settings: Pick<AutoSettings, 'goLiveDate' | 'customers'>): { start: boolean; reason: string | null } {
  if (!settings.customers[row.customerNumber]) return { start: false, reason: 'Payment reminders are off for this customer' };
  if (row.payment !== 'not_paid' && row.payment !== 'partly_paid') return { start: false, reason: SKIP_REASON[row.payment] ?? 'Not shown as unpaid in SAP' };
  if (row.hold) return { start: false, reason: row.hold };
  if (settings.goLiveDate && row.dueDate < settings.goLiveDate) return { start: false, reason: `Became due before the go-live date (${settings.goLiveDate})` };
  return { start: true, reason: null };
}

/** What switching one customer to automatic would do. Read-only; the customer is treated as automatic only for this answer. */
export async function previewAutoStart(customerNumber: string) {
  clearEligiblePaymentCache();
  const [settings, rules, rows] = await Promise.all([getAutoSettings(), getReminderSettings(true), listEligiblePaymentInvoices()]);
  const hypothetical = { goLiveDate: settings.goLiveDate, customers: { ...settings.customers, [customerNumber]: { enabledAt: '', enabledBy: null } } };
  const mine = rows.filter((row) => row.customerNumber === customerNumber);
  const wouldStart: Array<{ invoiceNumber: string; invoiceDate: string; dueDate: string; amount: number; currency: string }> = [];
  const skipped: Array<{ invoiceNumber: string; invoiceDate: string; amount: number; currency: string; reason: string }> = [];
  for (const row of mine) {
    const decision = decideAutoStart(row, hypothetical);
    if (decision.start) wouldStart.push({ invoiceNumber: row.invoiceNumber, invoiceDate: row.invoiceDate, dueDate: row.dueDate, amount: row.amount, currency: row.currency });
    else skipped.push({ invoiceNumber: row.invoiceNumber, invoiceDate: row.invoiceDate, amount: row.amount, currency: row.currency, reason: decision.reason ?? 'Skipped' });
  }
  const last4 = mine[0]?.recipient ? String(mine[0].recipient).replace(/\D/g, '').slice(-4) : null;
  return {
    masterOn: settings.enabled, goLiveDate: settings.goLiveDate, alreadyAutomatic: Boolean(settings.customers[customerNumber]),
    serverCanSend: serverCanSendReminders(), toLast4: last4,
    timing: { firstDelaySeconds: rules.firstReminderDelaySeconds, repeatDelaySeconds: rules.repeatReminderDelaySeconds, maximum: rules.maximumReminders },
    wouldStart, skipped,
  };
}

const failedAt = new Map<string, number>();

async function startedLastHour(): Promise<number> {
  const since = new Date(Date.now() - 3_600_000).toISOString();
  const { count, error } = await getSupabaseServerClient().from('audit_logs').select('id', { count: 'exact', head: true })
    .eq('action', 'manual_payment_journey_started').eq('metadata->>username', AUTO_USER).gte('created_at', since);
  if (error) throw new Error('Unable to count recent automatic starts');
  return count ?? 0;
}

/** Starts journeys by itself for customers that are turned on, only for due invoices with money still owed. Every normal start check still runs. */
export async function runAutoStart(): Promise<{ started: string[]; skipped: number }> {
  const settings = await getAutoSettings();
  if (!settings.enabled || Object.keys(settings.customers).length === 0 || !serverCanSendReminders()) return { started: [], skipped: 0 };
  // With combined reminders on, turned-on customers get one statement instead; starting per-invoice journeys too would double up.
  // Only when statements can really go: if the server side is switched off, per-invoice reminders carry on.
  if (serverCanSendCombined() && (await getCombinedSettings()).enabled) return { started: [], skipped: 0 };
  const room = MAX_STARTS_PER_HOUR - await startedLastHour();
  if (room <= 0) { console.warn('Automatic payment reminders: hourly start limit reached'); return { started: [], skipped: 0 }; }
  const rows = await listEligiblePaymentInvoices();
  const todo = rows.filter((row) => decideAutoStart(row, settings).start && !((failedAt.get(row.invoiceNumber) ?? 0) > Date.now()));
  const started: string[] = [];
  for (const row of todo.slice(0, Math.min(MAX_STARTS_PER_RUN, room))) {
    try {
      // The list can be a few minutes old; starting reads SAP again and refuses if anything changed.
      await startManualPaymentJourney(row.invoiceNumber, { confirmedUnpaid: true, outstandingAmount: row.amount }, AUTO_USER);
      started.push(row.invoiceNumber);
    } catch (error) {
      failedAt.set(row.invoiceNumber, Date.now() + RETRY_AFTER_FAILURE_MS);
      console.error(`Automatic payment reminder could not start for ${row.invoiceNumber}:`, error instanceof Error ? error.message : error);
    }
  }
  if (started.length) console.log(`Automatic payment reminders started: ${started.join(', ')}`);
  return { started, skipped: todo.length - started.length };
}

/** Writes or clears the "why nothing is going out" note on a running journey, without disturbing anything else. */
async function noteWaiting(invoiceId: number, note: string | null): Promise<void> {
  const client = getSupabaseServerClient();
  const fresh = await client.from('invoice_receivables').select('raw_data').eq('invoice_id', invoiceId).maybeSingle();
  if (fresh.error || !fresh.data) return;
  const { reminder_wait: current, ...rest } = (fresh.data.raw_data ?? {}) as Row & { reminder_wait?: { note?: string } };
  if ((current?.note ?? null) === note) return;
  await client.from('invoice_receivables')
    .update({ raw_data: note ? { ...rest, reminder_wait: { note, at: new Date().toISOString() } } : rest })
    .eq('invoice_id', invoiceId);
}

/**
 * Looks at running journeys in SAP. Fully paid: the journey is closed as paid ("SAP shows cleared").
 * Balance lower than when it began: it is paused for the team, because the amount in the message is now wrong.
 * Money not matched, cancelled, or the customer turned off: the journey notes why nothing is going out.
 */
export async function syncJourneysWithSap(): Promise<{ cleared: number[]; held: number[] }> {
  const client = getSupabaseServerClient();
  const cases = await allRows<{ id: number; invoice_id: number; status: string }>((from, to) => client.from('payment_follow_up_cases')
    .select('id,invoice_id,status').in('status', ['active', 'paused']).order('id').range(from, to), 'Unable to read running journeys');
  if (!cases.length) return { cleared: [], held: [] };
  const invoiceIds = cases.map((row) => Number(row.invoice_id));
  const [receivables, invoices] = await Promise.all([
    rowsForIds<{ invoice_id: number; outstanding_amount: number; raw_data: unknown }>(invoiceIds, (chunk) => client.from('invoice_receivables')
      .select('invoice_id,outstanding_amount,raw_data').in('invoice_id', chunk), 'Unable to read running journeys'),
    rowsForIds<{ id: number }>(invoiceIds, (chunk) => client.from('invoices')
      .select('id,sap_billing_document,customers!invoices_sold_to_customer_id_fkey(sap_customer_number)').in('id', chunk), 'Unable to read running journeys'),
  ]);
  const balanceRow = new Map(receivables.map((row) => [Number(row.invoice_id), row]));
  const invoiceRow = new Map(invoices.map((row) => [Number(row.id), row as unknown as Row]));
  const work = cases.filter((row) => {
    const data = (balanceRow.get(Number(row.invoice_id))?.raw_data ?? {}) as Row;
    return data.manual_payment_journey === true && !data.journey_hold && invoiceRow.has(Number(row.invoice_id));
  });
  if (!work.length) return { cleared: [], held: [] };
  const numberOf = (invoiceId: number) => String(invoiceRow.get(invoiceId)!.sap_billing_document);
  const baselines = new Map<string, number>();
  for (const row of work) {
    const baseline = ((balanceRow.get(Number(row.invoice_id))!.raw_data ?? {}) as Row).sap_unlinked_baseline;
    if (typeof baseline === 'number') baselines.set(numberOf(Number(row.invoice_id)), baseline);
  }
  const headers = await readSapHeaders(work.map((row) => numberOf(Number(row.invoice_id))));
  const balances = await balancesFor([...headers.values()], baselines);
  const switches = await getAutoSettings();
  const cleared: number[] = [];
  const held: number[] = [];
  for (const row of work) {
    const invoiceId = Number(row.invoice_id);
    try {
      const sap = balances.get(numberOf(invoiceId));
      const owner = invoiceRow.get(invoiceId)!.customers as Row | Row[] | undefined;
      const customerNumber = String((Array.isArray(owner) ? owner[0] : owner)?.sap_customer_number ?? '');
      // The same invoice number can belong to someone else in SAP; that must never close or change a journey.
      if (!sap || !customerNumber || sap.header.soldToParty !== customerNumber) continue;
      const { verdict } = sap;
      const stored = Number(balanceRow.get(invoiceId)!.outstanding_amount);
      if (verdict.action === 'stop' && verdict.reason === 'paid') {
        await markPaymentCasePaid(Number(row.id), undefined, { notes: 'SAP shows this invoice as fully paid' }, 'sap_cleared');
        cleared.push(Number(row.id));
      } else if (sap.owed !== null && sap.owed > 0 && sap.owed < stored - 0.005) {
        await holdPaymentCase(Number(row.id), 'partly_paid_in_sap', { username: AUTO_USER });
        held.push(Number(row.id));
      } else {
        await noteWaiting(invoiceId, !switches.customers[customerNumber] ? 'Payment reminders are off for this customer'
          : verdict.action === 'send' ? null : verdict.note);
      }
    } catch (error) {
      console.error(`Could not check SAP payment status for journey ${row.id}:`, error instanceof Error ? error.message : error);
    }
  }
  if (cleared.length) console.log(`Journeys closed because SAP shows them paid: ${cleared.join(', ')}`);
  if (held.length) console.log(`Journeys paused because SAP shows them partly paid: ${held.join(', ')}`);
  return { cleared, held };
}

let lastRun = 0;
let running = false;

/** Called from the scheduler tick. At most one run at a time, at most once a minute. */
export async function runPaymentAutomationIfDue(): Promise<void> {
  if (running || Date.now() - lastRun < RUN_EVERY_MS) return;
  running = true;
  lastRun = Date.now();
  try {
    // Stopping a paid journey comes first and runs whether or not automatic start is on.
    await syncJourneysWithSap();
    await runAutoStart();
  } catch (error) {
    console.error('Payment automation failed', error instanceof Error ? error.message : error);
  } finally {
    running = false;
  }
}
