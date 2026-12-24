import { z } from 'zod';
import { env, sapTmtMaterialIds, isMsg91Configured, isPaymentFollowUpSchedulerConfigured } from '../../config/env.js';
import { getSupabaseServerClient } from '../../lib/supabase.js';
import { HttpError } from '../../lib/http.js';
import { SapInvoiceSource, SapPdfUnavailableError, combineSapDateAndTime, sapDateOnly } from '../invoice-delivery/sap-source.js';
import { persistInvoiceRecord } from '../invoice-delivery/repository.js';
import { listCustomerSettings } from '../messaging/repository.js';
import { DOCUMENT_SEND_CUTOFF, documentDateBlocker } from '../messaging/document-date-policy.js';
import { listSapOpenInvoices } from './sap-open-invoices.js';
import { materialItemsBlocker, readMaterialState, tmtMaterialBlocker } from '../messaging/tmt-materials.js';
import { assertDocumentSendAllowed } from '../messaging/guard.js';
import { getReminderSettings } from './settings.js';
import { todayInIndia } from './policy.js';
import { assertRemindersOn, getAutoSettings } from './auto-settings.js';
import { getCombinedSettings, isBelowMinimum } from './combined-settings.js';
import { balancesFor, knownNotEligible, readInvoiceBalance, readSapHeaders, readSapItems, rememberNotEligible } from './sap-balance.js';
import { isPaymentReminderTemplateApproved } from '../invoice-delivery/msg91-client.js';
import { clearingLetter, paymentStateFromSap, sapFactsFromHeader, type PaymentState, type SapInvoiceFacts } from './payment-status.js';

export const startJourneySchema = z.object({
  confirmedUnpaid: z.literal(true), outstandingAmount: z.number().finite().positive().multipleOf(0.01),
}).strict();

const CUTOFF_TEXT = new Date(`${DOCUMENT_SEND_CUTOFF}T00:00:00Z`).toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' });
const DELIVERY_JOB_TYPES = ['invoice_delivery', 'manual_resend'];
const SENT_MESSAGE_STATUSES = ['accepted', 'sent', 'delivered', 'read'];

/** True when the invoice itself reached the customer: a delivery job finished and its message was accepted. */
export function wasDeliveredToCustomer(jobs: unknown): boolean {
  const list = Array.isArray(jobs) ? jobs : jobs ? [jobs] : [];
  return list.some((job: { job_type?: string; status?: string; messages?: unknown }) => {
    if (!DELIVERY_JOB_TYPES.includes(String(job.job_type)) || job.status !== 'completed') return false;
    const messages = Array.isArray(job.messages) ? job.messages : job.messages ? [job.messages] : [];
    return messages.some((message: { status?: string }) => SENT_MESSAGE_STATUSES.includes(String(message.status)));
  });
}

export type EligibleRow = {
  invoiceNumber: string; customerNumber: string; customerName: string; invoiceDate: string; dueDate: string;
  amount: number; invoiceAmount: number; currency: string; payment: PaymentState; paymentTerms: string | null; createdAt: string | null;
  sap: SapInvoiceFacts; recipient: string;
  /** False when SAP has the invoice but this app never delivered it on WhatsApp. */
  delivered: boolean;
  /** Why no reminder should go now, or null. */
  hold: string | null;
  remindersOn: boolean;
  /** False for customers whose messaging is not turned on: listed for information only. */
  messagingOn: boolean;
};

async function discoverEligiblePaymentInvoices(): Promise<EligibleRow[]> {
  const client = getSupabaseServerClient();
  const [settings, reminderSwitches, materialState, customers] = await Promise.all([
    listCustomerSettings(), getAutoSettings(), readMaterialState(),
    client.from('customers').select('sap_customer_number,display_name').limit(10000),
  ]);
  if (customers.error || customers.data?.length === 10000) throw new Error('Unable to read customer names');
  const names = new Map((customers.data??[]).map(row=>[row.sap_customer_number,row.display_name]));
  const enabled = new Map(settings.filter(row => row.enabled && row.approvedPhone && row.enabledAt).map(row => [row.sapCustomerNumber, row]));
  type Prior = {sap_billing_document:string;customers: unknown;payment_follow_up_cases: unknown;invoice_receivables: unknown;communication_jobs: unknown};
  // Start from invoices this app already delivered; only those can be eligible, so SAP is asked about
  // just them instead of every invoice of every enabled customer (that took over 30 seconds).
  const candidates: Array<{prior: Prior; customerNumber: string}> = [];
  // Invoices that already have a journey, or are already paid: never offered again.
  const finished = new Set<string>();
  for (let offset=0; ; offset+=500) {
    if (offset>=10000) throw new Error('Existing invoice discovery exceeds its safety limit');
    const page = await client.from('invoices').select('id,sap_billing_document,customers!invoices_sold_to_customer_id_fkey(display_name,sap_customer_number),payment_follow_up_cases(id),invoice_receivables(payment_status,outstanding_amount),communication_jobs!communication_jobs_primary_invoice_id_fkey(job_type,status,messages(status))')
      .order('id').range(offset,offset+499);
    if (page.error) throw new Error('Unable to verify the complete existing journey list');
    for (const row of (page.data ?? []) as unknown as Prior[]) {
      const owner = Array.isArray(row.customers) ? row.customers[0] : row.customers as { sap_customer_number?: string } | null;
      const customerNumber = owner?.sap_customer_number;
      const cases = row.payment_follow_up_cases;
      if (Array.isArray(cases) ? cases.length > 0 : Boolean(cases)) { finished.add(row.sap_billing_document); continue; }
      if (!customerNumber || !enabled.has(customerNumber)) continue;
      const balances = row.invoice_receivables as {payment_status:string;outstanding_amount:number} | {payment_status:string;outstanding_amount:number}[] | undefined;
      const balance = Array.isArray(balances) ? balances[0] : balances;
      if (balance && (Number(balance.outstanding_amount) <= 0 || ['paid','written_off','cancelled'].includes(balance.payment_status))) { finished.add(row.sap_billing_document); continue; }
      candidates.push({ prior: row, customerNumber });
    }
    if ((page.data?.length ?? 0)<500) break;
  }
  // Unpaid invoices of enabled customers that this app did not deliver are listed too, but held: a reminder
  // must not refer to an invoice the customer never received here. The same cutoff date still applies.
  const listed = new Set(candidates.map((item) => item.prior.sap_billing_document));
  const notOn: EligibleRow[] = [];
  for (const open of (await listSapOpenInvoices()).invoices) {
    if (listed.has(open.invoiceNumber) || finished.has(open.invoiceNumber)) continue;
    if (!enabled.has(open.customerNumber)) {
      // Customers whose messaging is off are listed from what SAP already told us, with no further SAP reads.
      notOn.push({
        invoiceNumber: open.invoiceNumber, customerNumber: open.customerNumber, customerName: open.customerName || names.get(open.customerNumber) || open.customerNumber,
        invoiceDate: open.invoiceDate ?? '', dueDate: open.dueDate ?? '', amount: open.amount, invoiceAmount: open.invoiceAmount, currency: 'INR',
        payment: open.status, paymentTerms: null, createdAt: null,
        sap: { state: open.status, label: open.status === 'partly_paid' ? 'Partly paid in SAP' : 'Not paid in SAP', clearingStatus: null, paymentTerms: null, createdAt: null, documentType: null, currency: 'INR' },
        recipient: '', delivered: false, hold: 'Messaging is not turned on for this customer', remindersOn: false, messagingOn: false,
      });
      continue;
    }
    candidates.push({ prior: { sap_billing_document: open.invoiceNumber, customers: null, payment_follow_up_cases: null, invoice_receivables: null, communication_jobs: [] }, customerNumber: open.customerNumber });
  }
  // Due date and balance come from SAP's accounts, not from counting days after the invoice date.
  const today = todayInIndia();
  // Invoices already found paid, cancelled, out of range, or not due until a later day are not asked about again.
  const toRead = candidates.map((item) => item.prior.sap_billing_document).filter((number) => !knownNotEligible(number, today));
  const headers = await readSapHeaders(toRead, "BillingDocumentType eq 'F2'");
  const balances = await balancesFor([...headers.values()]);
  if ([...balances.values()].some((balance) => !balance.readable)) throw new Error('SAP accounting could not be read, so the eligible list cannot be built');
  for (const number of toRead) {
    const balance = balances.get(number);
    if (!headers.has(number) || balance?.verdict.action === 'stop') rememberNotEligible(number);
    else if (balance?.dueDate && balance.dueDate > today) rememberNotEligible(number, balance.dueDate);
  }
  const due = candidates.flatMap(({ prior, customerNumber }) => {
    const customer = enabled.get(customerNumber)!;
    const number = prior.sap_billing_document;
    const header = headers.get(number), balance = balances.get(number);
    if (!header || !balance || balance.verdict.action === 'stop' || !balance.dueDate || balance.dueDate > today) return [];
    if (String(header.SoldToParty) !== customerNumber || header.TransactionCurrency !== 'INR') return [];
    const date = sapDateOnly(header.BillingDocumentDate);
    const created = combineSapDateAndTime(header.CreationDate, header.CreationTime);
    const dates = { documentDate: date, documentCreatedAt: created };
    // An invoice this app delivered must have been created after the customer was enabled. One it never delivered
    // is only listed (held), so it is checked against the fixed cutoff alone and marked if it predates enabling.
    const delivered = wasDeliveredToCustomer(prior.communication_jobs);
    const dateProblem = documentDateBlocker(dates, customer.enabledAt);
    if (delivered ? dateProblem : dateProblem && /missing or invalid/.test(dateProblem)) return [];
    // Why an undelivered invoice cannot be reminded on date grounds: older than the cutoff, or created before the customer was enabled.
    const dateHold = delivered || !dateProblem ? null
      : dateProblem.includes('customer was enabled') ? 'Created before this customer was enabled, so not delivered here'
        : `Dated before ${CUTOFF_TEXT}, so it was never delivered and reminders can't start`;
    return [{ prior, customerNumber, customer, number, header, balance, date, created, delivered, dateHold }];
  });
  const items = await readSapItems(due.map((item) => item.number));
  const eligible = due.flatMap(({ prior, customerNumber, customer, number, header, balance, date, created, delivered, dateHold }) => {
    const lines = items.get(number) ?? [];
    if (materialItemsBlocker(lines.map(row => ({ itemNumber: String(row.BillingDocumentItem), productId: String(row.Material ?? ''), rawData: row })), materialState)) return [];
    const sapFacts = sapFactsFromHeader(header, created);
    const name = Array.isArray(prior.customers) ? prior.customers[0]?.display_name : (prior.customers as { display_name?: string } | undefined)?.display_name;
    const gross = Number(header.TotalGrossAmount);
    return [{ invoiceNumber: number, customerNumber, customerName: name ?? names.get(customerNumber) ?? customerNumber,
      invoiceDate: date, dueDate: balance.dueDate!, amount: balance.owed ?? gross, invoiceAmount: gross, currency: String(header.TransactionCurrency),
      payment: balance.verdict.payment as PaymentState, paymentTerms: sapFacts.paymentTerms, createdAt: sapFacts.createdAt,
      sap: sapFacts, recipient: customer.approvedPhone ?? '',
      /** False when SAP has the invoice but this app never delivered it on WhatsApp. */
      delivered,
      /** Why no reminder should go now, or null. */
      hold: !delivered ? (dateHold ?? 'Not delivered on WhatsApp by this app') : balance.verdict.action === 'wait' ? balance.verdict.note : null,
      remindersOn: Boolean(reminderSwitches.customers[customerNumber]), messagingOn: true }];
  });
  return [...new Map([...eligible, ...notOn].map(row=>[row.invoiceNumber,row])).values()].sort((a,b) => a.dueDate.localeCompare(b.dueDate) || a.invoiceNumber.localeCompare(b.invoiceNumber));
}

type EligibleRows = Awaited<ReturnType<typeof discoverEligiblePaymentInvoices>>;
let eligibleCache: { rows: EligibleRows; at: number } | null = null;
let eligibleRefresh: Promise<EligibleRows> | null = null;
let eligibleGeneration = 0;
const ELIGIBLE_FRESH_MS = 60_000;
const ELIGIBLE_STALE_MS = 180_000;

/** The list is rebuilt from SAP, which is slow; a recent copy is reused and one rebuild is shared by all callers. */
export async function listEligiblePaymentInvoices(): Promise<EligibleRows> {
  lastAsked = Date.now();
  const [rows, settings] = await Promise.all([loadEligiblePaymentInvoices(), getCombinedSettings()]);
  // Applied here, not when the list is built, so a changed minimum takes effect straight away.
  return rows.filter((row) => !isBelowMinimum(row.amount, settings.minimumAmount));
}

let lastAsked = 0;
/**
 * A cold rebuild takes about 35 seconds, longer than a browser request is allowed to wait, so the first person after a
 * restart would see an error. Build once at start-up, then keep the list fresh while someone has used it recently.
 */
export function keepEligibleListWarm(): void {
  const refresh = () => { loadEligiblePaymentInvoices().catch((error: unknown) => console.error('Eligible list warm-up failed:', error instanceof Error ? error.message : error)); };
  setTimeout(refresh, 5_000).unref();
  setInterval(() => { if (Date.now() - lastAsked < 30 * 60_000) refresh(); }, 120_000).unref();
}

async function loadEligiblePaymentInvoices(): Promise<EligibleRows> {
  const age = eligibleCache ? Date.now() - eligibleCache.at : Infinity;
  if (eligibleCache && age < ELIGIBLE_FRESH_MS) return eligibleCache.rows;
  if (!eligibleRefresh) {
    const generation = eligibleGeneration;
    const refresh: Promise<EligibleRows> = discoverEligiblePaymentInvoices()
      // A rebuild that started before the cache was cleared (settings or journeys changed) must not be stored.
      .then((rows) => { if (generation === eligibleGeneration) eligibleCache = { rows, at: Date.now() }; return rows; })
      .finally(() => { if (eligibleRefresh === refresh) eligibleRefresh = null; });
    eligibleRefresh = refresh;
    refresh.catch(() => undefined);
  }
  // A slightly old list is shown at once while a new one is built in the background.
  if (eligibleCache && age < ELIGIBLE_STALE_MS) return eligibleCache.rows;
  return eligibleRefresh;
}

/** The row for one invoice from the most recent eligible list (at most a few minutes old), or null. */
export function cachedEligibleRow(invoiceNumber: string): EligibleRows[number] | null {
  if (!eligibleCache || Date.now() - eligibleCache.at >= ELIGIBLE_STALE_MS) return null;
  return eligibleCache.rows.find((row) => row.invoiceNumber === invoiceNumber) ?? null;
}

export function clearEligiblePaymentCache() {
  eligibleCache = null;
  eligibleGeneration += 1;
  eligibleRefresh = null; // the next caller starts a fresh rebuild instead of joining an outdated one
}

export async function startManualPaymentJourney(number: string, input: z.infer<typeof startJourneySchema>, username: string) {
  if (env.PAYMENT_JOURNEY_MODE !== 'manual' || !isPaymentFollowUpSchedulerConfigured || !isMsg91Configured || !env.PAYMENT_FOLLOW_UP_ENABLED || !env.PAYMENT_FOLLOW_UP_SEND_ENABLED || !env.MSG91_SEND_ENABLED) throw new HttpError(409, 'Manual payment reminder sending is not enabled on the server');
  if (env.COMBINED_REMINDER_SEND_ENABLED && (await getCombinedSettings()).enabled) throw new HttpError(409, 'Combined reminders are on, so separate reminders per invoice cannot be started. Turn them off in Settings first.');
  if (!await isPaymentReminderTemplateApproved()) throw new HttpError(409, 'The WhatsApp payment-reminder template is not approved for the current sender');
  const delivery = await getSupabaseServerClient().from('invoices')
    .select('id,communication_jobs!communication_jobs_primary_invoice_id_fkey(job_type,status,messages(status))')
    .eq('sap_billing_document', number).maybeSingle();
  if (delivery.error) throw new Error('Unable to check whether this invoice was delivered');
  if (!delivery.data || !wasDeliveredToCustomer(delivery.data.communication_jobs)) throw new HttpError(409, `Invoice ${number} has not been delivered to the customer, so payment reminders can't be started for it.`);
  const rules = await getReminderSettings(true);
  const candidate = await new SapInvoiceSource().get(number).catch((error: unknown) => {
    if (error instanceof SapPdfUnavailableError) throw new HttpError(409, `SAP could not generate the PDF for invoice ${number}, so reminders can't be started for it yet. Ask your SAP team to check this invoice's output. (${error.reason})`);
    if (error instanceof Error && /^SAP /.test(error.message)) throw new HttpError(409, `SAP did not return invoice ${number}: ${error.message}`);
    throw error;
  });
  if (candidate.billingDocumentType !== 'F2' || candidate.isCancelled || candidate.currency !== 'INR') throw new HttpError(409, 'Invoice is cancelled or not an eligible INR invoice');
  await assertRemindersOn(candidate.customer.customerNumber);
  const sapHeader = (candidate.rawData.billingDocument ?? {}) as Record<string, unknown>;
  const sapPayment = paymentStateFromSap(sapHeader);
  if (sapPayment.state === 'paid') throw new HttpError(409, `SAP shows invoice ${number} as fully paid, so reminders can't be started for it.`);
  const balance = await readInvoiceBalance(number);
  if (!balance || balance.header.soldToParty !== candidate.customer.customerNumber) throw new HttpError(409, `SAP's accounts do not match invoice ${number}, so reminders can't be started for it.`);
  if (balance.verdict.action !== 'send') throw new HttpError(409, `No reminder can start for invoice ${number}: ${balance.verdict.note}.`);
  if (!balance.dueDate || balance.dueDate > todayInIndia()) throw new HttpError(409, balance.dueDate ? `Invoice ${number} is not due until ${balance.dueDate} in SAP.` : `SAP has no due date for invoice ${number}.`);
  const minimum = (await getCombinedSettings()).minimumAmount;
  if (isBelowMinimum(balance.verdict.amount, minimum)) throw new HttpError(409, `Invoice ${number} owes less than the minimum of ₹${new Intl.NumberFormat('en-IN').format(minimum)}, so reminders can't be started for it.`);
  if (Math.abs(input.outstandingAmount - balance.verdict.amount) > 0.005) throw new HttpError(409, `SAP now shows ${balance.verdict.amount} owed on invoice ${number}. Refresh the list and start again.`);
  const materialBlocker = await tmtMaterialBlocker(candidate.items);
  if (materialBlocker) throw new HttpError(409, materialBlocker);
  const recipient = candidate.contact.normalizedValue ?? '';
  const route = await assertDocumentSendAllowed({ source: 'sap', customerNumber: candidate.customer.customerNumber, recipient,
    documentDate: candidate.billingDocumentDate, documentCreatedAt: candidate.creationDateTime ?? null });
  if (route !== 'customer') throw new HttpError(409, 'A manual journey can only target this customer’s exact approved SAP phone');
  const client = getSupabaseServerClient();
  const invoice = await persistInvoiceRecord(client, candidate, 'sap');
  const contact = await client.from('customer_contacts').select('id').eq('id',invoice.contactId)
    .eq('is_active',true).eq('do_not_contact',false).eq('normalized_value',recipient).maybeSingle();
  if (contact.error || !contact.data) throw new HttpError(409,'The customer contact is inactive or marked do not contact');
  const { data, error } = await client.rpc('start_payment_journey_from_sap', {
    p_invoice_id: invoice.invoiceId, p_recipient: recipient, p_outstanding: input.outstandingAmount, p_due_date: balance.dueDate,
    p_rules: rules, p_default_materials: [...sapTmtMaterialIds], p_username: username,
  });
  if (error) throw new HttpError(error.code === 'PGRST202' ? 503 : 409, error.code === 'PGRST202' ? 'The new payment journey database migration (20261208110000) must be applied before starting journeys.' : error.message);
  clearEligiblePaymentCache();
  // Remember what SAP showed at the start, so money that arrives later can be told apart from what was already there.
  const stored = await client.from('invoice_receivables').select('raw_data').eq('invoice_id', invoice.invoiceId).maybeSingle();
  const storedRaw = stored.data?.raw_data;
  if (storedRaw && typeof storedRaw === 'object' && !Array.isArray(storedRaw)) {
    await client.from('invoice_receivables').update({ raw_data: { ...storedRaw, sap_clearing_baseline: clearingLetter(sapHeader), sap_unlinked_baseline: balance.unmatched } }).eq('invoice_id', invoice.invoiceId);
  }
  return { caseId: Number(data) };
}

export const sendNowSchema = z.object({
  caseIds: z.array(z.number().int().positive()).min(1).max(100),
}).strict();

/**
 * Brings the next scheduled reminder of started journeys forward to now. It never sends
 * directly: the scheduler still queues each reminder, so every send-time guard, the reminder
 * cap and the paid/stopped checks apply exactly as for a scheduled reminder.
 */
export async function sendManualRemindersNow(caseIds: number[], username: string) {
  if (env.PAYMENT_JOURNEY_MODE !== 'manual' || !isPaymentFollowUpSchedulerConfigured || !isMsg91Configured || !env.PAYMENT_FOLLOW_UP_ENABLED || !env.PAYMENT_FOLLOW_UP_SEND_ENABLED || !env.MSG91_SEND_ENABLED) throw new HttpError(409, 'Manual payment reminder sending is not enabled on the server');
  const ids = [...new Set(caseIds)];
  const client = getSupabaseServerClient();
  const found = await client.from('payment_follow_up_cases').select('id,invoice_id,status,next_action_at').in('id', ids);
  if (found.error) throw new Error('Unable to read the selected journeys');
  const cases = new Map((found.data ?? []).map(row => [Number(row.id), row]));
  const receivables = await client.from('invoice_receivables').select('invoice_id,raw_data')
    .in('invoice_id', (found.data ?? []).map(row => Number(row.invoice_id)));
  if (receivables.error) throw new Error('Unable to read the selected journeys');
  type Raw = { manual_payment_journey?: unknown; reminder_wait?: { note?: string } } | null;
  const manual = new Map((receivables.data ?? [])
    .filter(row => (row.raw_data as Raw)?.manual_payment_journey === true)
    .map(row => [Number(row.invoice_id), (row.raw_data as Raw)?.reminder_wait?.note ?? '']));
  const queued: number[] = [];
  const skipped: Array<{ caseId: number; reason: string }> = [];
  for (const id of ids) {
    const row = cases.get(id);
    const nextAt = row?.next_action_at ? Date.parse(String(row.next_action_at)) : NaN;
    const reason = !row ? 'Journey not found'
      : !manual.has(Number(row.invoice_id)) ? 'Not a manually started journey'
      : row.status !== 'active' ? 'Journey is stopped or paid'
      : Number.isNaN(nextAt) ? 'A reminder is already on its way'
      : manual.get(Number(row.invoice_id)) ? manual.get(Number(row.invoice_id))!
      : nextAt <= Date.now() ? 'Already due — it will send shortly'
      : '';
    if (reason) { skipped.push({ caseId: id, reason }); continue; }
    const now = new Date().toISOString();
    // The conditions repeat here so a double click, or a journey paid in the meantime, changes nothing.
    const update = await client.from('payment_follow_up_cases').update({ next_action_at: now })
      .eq('id', id).eq('status', 'active').gt('next_action_at', now).select('id');
    if (update.error || !update.data?.length) skipped.push({ caseId: id, reason: 'Changed while sending — check it again' });
    else queued.push(id);
  }
  if (queued.length) {
    await client.from('audit_logs').insert({
      actor_type: 'user', action: 'manual_payment_reminders_send_now', entity_type: 'payment_follow_up_case',
      entity_id: queued.join(',').slice(0, 200), after_data: { caseIds: queued }, metadata: { username },
    });
  }
  return { queued, skipped };
}
