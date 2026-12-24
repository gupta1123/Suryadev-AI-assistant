import { digitsOnly, env, isPaymentFollowUpSchedulerConfigured, paymentTestRecipients } from '../../config/env.js';
import { HttpError } from '../../lib/http.js';
import { getSupabaseServerClient } from '../../lib/supabase.js';
import { getSapMasterCustomers, readCurrentSapPrimaryPhone } from '../customers/sap-masters.js';
import { isWhatsappTemplateApproved, sendCombinedReminderTemplate } from '../invoice-delivery/msg91-client.js';
import { resolveManagerCopyRecipients } from '../messaging/guard.js';
import { evaluateLivePhone } from '../messaging/policy.js';
import { getCustomerSetting } from '../messaging/repository.js';
import { activationInvoicesPending } from './activation-guard.js';
import { getAutoSettings, serverCanSendReminders } from './auto-settings.js';
import { applyUnmatched, indiaDayNumber, inSendingWindow, isDue, stillToRemind } from './combined-dues.js';
import { buildMsg91CombinedReminderPayload, COMBINED_LINES_PER_MESSAGE, planCombinedReminders, templateNameFor, type CombinedInvoice, type CombinedMessage, type CombinedPlan } from './combined-reminder.js';
import { getCombinedSettings, isBelowMinimum, isNeverRemind, saveCombinedSettings } from './combined-settings.js';
import { todayInIndia } from './policy.js';
import { readCustomerOverdue } from './sap-open-invoices.js';
import { getReminderSettings } from './settings.js';

// One reminder statement per customer. Every run reads SAP fresh, so paid invoices drop off by themselves.
// Nothing sends unless all of these are on: the server flag, the Settings switch and the customer's reminder switch.
//
// A row is written for every message before the first one goes:
//   pending   not sent yet            claimed    being sent this moment
//   accepted  MSG91 took it           unknown    it may have gone, so it is never sent again
//   failed    MSG91 refused it        cancelled  the round stopped before reaching it

const TABLE = 'combined_reminder_sends';
/** A row in one of these states means the message went, or may have gone. */
const WENT = ['claimed', 'accepted', 'unknown'];
/** A round in one of these states was tried, so the customer is not tried again the same day. */
const TRIED = [...WENT, 'failed'];
const CUSTOMERS_AT_ONCE = 8;
/** This many problems in a row means something is broken, not one unlucky customer. */
const STOP_AFTER_FAILURES = 5;
const PAUSE_AFTER_ERRORS_MS = 15 * 60_000;
const STALE_CLAIM_MS = 10 * 60_000;
const GAP_BETWEEN_MESSAGES_MS = 3_000;
const RUN_EVERY_MS = 60_000;

type SendRow = {
  customer_number: string; cycle: number; part: number; status: string;
  invoice_numbers: string[]; total_due: number | string; created_at: string; updated_at?: string; provider_response?: unknown;
};
const COLUMNS = 'customer_number,cycle,part,status,invoice_numbers,total_due,created_at,updated_at';

export function serverCanSendCombined(): boolean {
  return env.COMBINED_REMINDER_SEND_ENABLED && isPaymentFollowUpSchedulerConfigured && serverCanSendReminders();
}

/** Why sending must not start because of the WhatsApp templates, or null. */
export async function combinedTemplatesProblem(): Promise<string | null> {
  const names = Array.from({ length: COMBINED_LINES_PER_MESSAGE }, (_, index) => templateNameFor(index + 1));
  const approved = await Promise.all(names.map((name) => isWhatsappTemplateApproved(name, env.MSG91_PAYMENT_TEMPLATE_LANGUAGE)));
  const missing = names.filter((_, index) => !approved[index]);
  return missing.length ? `These WhatsApp templates are not showing as approved: ${missing.join(', ')}` : null;
}

/** All rows that match, past the database's 1,000-row limit. */
async function readRows(filter: { customerNumber?: string; since?: string } = {}, columns = COLUMNS): Promise<SendRow[]> {
  const rows: SendRow[] = [];
  for (let offset = 0; ; offset += 1000) {
    let query = getSupabaseServerClient().from(TABLE).select(columns);
    if (filter.customerNumber) query = query.eq('customer_number', filter.customerNumber);
    if (filter.since) query = query.gte('created_at', filter.since);
    const { data, error } = await query.order('id').range(offset, offset + 999);
    if (error) throw new Error(`Unable to read the reminder record: ${error.message}`);
    rows.push(...(data as unknown as SendRow[] | null ?? []));
    if ((data?.length ?? 0) < 1000) return rows;
  }
}

/** Invoices the per-invoice reminders or the team already deal with: any journey, or closed or held in the app. */
async function invoicesHandledElsewhere(numbers: string[]): Promise<Set<string>> {
  const client = getSupabaseServerClient();
  const found = new Set<string>();
  for (let start = 0; start < numbers.length; start += 100) {
    const invoices = await client.from('invoices').select('id,sap_billing_document').in('sap_billing_document', numbers.slice(start, start + 100));
    if (invoices.error) throw new Error('Unable to check which invoices are stopped or paid');
    const byId = new Map((invoices.data ?? []).map((row) => [Number(row.id), String(row.sap_billing_document)]));
    if (byId.size === 0) continue;
    const [cases, balances] = await Promise.all([
      client.from('payment_follow_up_cases').select('invoice_id').in('invoice_id', [...byId.keys()]),
      client.from('invoice_receivables').select('invoice_id,payment_status,raw_data').in('invoice_id', [...byId.keys()]),
    ]);
    if (cases.error || balances.error) throw new Error('Unable to check which invoices are stopped or paid');
    const handled = [
      ...(cases.data ?? []),
      ...(balances.data ?? []).filter((row) => ['paid', 'cancelled', 'written_off', 'disputed'].includes(String(row.payment_status))
        || Boolean((row.raw_data as { journey_hold?: unknown } | null)?.journey_hold)),
    ];
    for (const row of handled) {
      const number = byId.get(Number(row.invoice_id));
      if (number) found.add(number);
    }
  }
  return found;
}

/** Why this customer's number cannot be messaged, or the approved phone it goes to. */
async function approvedRecipient(customerNumber: string): Promise<string> {
  const setting = await getCustomerSetting(customerNumber);
  if (!setting?.enabled || !setting.approvedPhone) throw new HttpError(409, 'The customer is not enabled for messages');
  const live = evaluateLivePhone(setting, await readCurrentSapPrimaryPhone(customerNumber));
  if (!live.allowed) throw new HttpError(409, live.reason);
  const phone = digitsOnly(setting.approvedPhone);
  if (env.DELIVERY_MODE === 'test' && !paymentTestRecipients.has(phone)) throw new HttpError(409, 'Test mode: this number is not a test number');
  const blocked = await getSupabaseServerClient().from('customer_contacts').select('id')
    .eq('channel', 'whatsapp').eq('normalized_value', phone).eq('do_not_contact', true).limit(1);
  if (blocked.error) throw new Error('Unable to check do-not-contact numbers');
  if (blocked.data?.length) throw new HttpError(409, 'This number is marked do not contact');
  return phone;
}

export type CustomerStatement = CombinedPlan & {
  /** The invoices the statement lists, oldest first. */
  invoices: CombinedInvoice[];
  customerNumber: string;
  customerName: string;
  /** Why nothing would go to this customer right now, or null. Turned-off switches are reported separately. */
  holdReason: string | null;
  excluded: boolean;
  remindersOn: boolean;
  unmatched: number;
};

/** Rounds that reached the customer since the reminder switch was last turned on. */
function roundsSent(rows: SendRow[], since: string | undefined, ignoreCycle?: number): number {
  const from = since ? Date.parse(since) : 0;
  return new Set(rows.filter((row) => row.cycle !== ignoreCycle && WENT.includes(row.status) && Date.parse(row.created_at) >= from)
    .map((row) => row.cycle)).size;
}

/** What this customer would be sent now. Reads SAP and the database; sends and writes nothing. */
export async function buildStatement(customerNumber: string, options: { ignoreCycle?: number } = {}): Promise<CustomerStatement> {
  const [settings, auto, timing, directory, overdue, rows] = await Promise.all([
    getCombinedSettings(), getAutoSettings(), getReminderSettings(), getSapMasterCustomers(), readCustomerOverdue(customerNumber), readRows({ customerNumber }),
  ]);
  const customerName = directory.items.find((item) => item.customerNumber === customerNumber)?.name
    ?? overdue.invoices[0]?.customerName ?? customerNumber;
  const excluded = isNeverRemind(customerNumber, settings.excludedCustomers);
  const matched = applyUnmatched(overdue.invoices.map((row) => ({
    invoiceNumber: row.invoiceNumber, amount: row.amount, invoiceDate: row.invoiceDate!, dueDate: row.dueDate!,
  })), overdue.unmatched, settings.holdUnmatched);
  const handled = await invoicesHandledElsewhere(matched.invoices.map((row) => row.invoiceNumber));
  const remaining = stillToRemind(matched.invoices, handled);
  // Judged on what is still owed after unmatched money is taken off, which is the amount the statement would show.
  const invoices = remaining.filter((row) => !isBelowMinimum(row.amount, settings.minimumAmount));
  const smallOnly = remaining.length > 0 && invoices.length === 0;
  const finished = roundsSent(rows, auto.customers[customerNumber]?.enabledAt, options.ignoreCycle) >= timing.maximumReminders;
  const blocked = excluded ? 'This customer is on the never-remind list'
    : finished ? `Already reminded ${timing.maximumReminders} times; the team should follow up` : matched.holdReason;
  const plan = planCombinedReminders({ customerName, invoices: blocked ? [] : invoices, today: todayInIndia() });
  const holdReason = blocked ?? (plan.messages.length === 0 ? (smallOnly ? `Every overdue invoice owes less than the minimum of ₹${new Intl.NumberFormat('en-IN').format(settings.minimumAmount)}` : 'No overdue invoice needs a reminder') : null);
  return { ...plan, invoices: blocked ? [] : [...invoices].sort((a, b) => a.dueDate.localeCompare(b.dueDate) || a.invoiceNumber.localeCompare(b.invoiceNumber)), customerNumber, customerName, holdReason, excluded, remindersOn: Boolean(auto.customers[customerNumber]), unmatched: overdue.unmatched };
}

/** The statement as the screen shows it, with anything about the phone that would stop it. */
export async function previewStatement(customerNumber: string): Promise<CustomerStatement> {
  const statement = await buildStatement(customerNumber);
  if (statement.holdReason) return statement;
  try {
    await approvedRecipient(customerNumber);
    return statement;
  } catch (error) {
    if (!(error instanceof HttpError)) throw error;
    return { ...statement, holdReason: error.message };
  }
}

/** The switches and the approved phone, read fresh. Throws when a message must not go. Returns the phone. */
async function assertMaySend(customerNumber: string, expectedPhone?: string): Promise<string> {
  const [settings, auto] = await Promise.all([getCombinedSettings(), getAutoSettings()]);
  if (!serverCanSendCombined() || !settings.enabled) throw new HttpError(409, 'Combined reminders are switched off');
  if (!auto.customers[customerNumber]) throw new HttpError(409, 'Payment reminders are off for this customer');
  if (isNeverRemind(customerNumber, settings.excludedCustomers)) throw new HttpError(409, 'This customer is on the never-remind list');
  if (!inSendingWindow(Date.now())) throw new HttpError(409, 'Outside sending hours');
  const phone = await approvedRecipient(customerNumber);
  if (expectedPhone && phone !== expectedPhone) throw new HttpError(409, 'The approved phone changed');
  return phone;
}

const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** Changes one message's row. With `from`, only when it is still in that state; returns whether it changed. */
async function mark(customerNumber: string, cycle: number, part: number, values: Record<string, unknown>, from?: string): Promise<boolean> {
  let query = getSupabaseServerClient().from(TABLE).update({ ...values, updated_at: new Date().toISOString() })
    .eq('customer_number', customerNumber).eq('cycle', cycle).eq('part', part);
  if (from) query = query.eq('status', from);
  const { data, error } = await query.select('part');
  if (error) console.error(`Could not record reminder ${customerNumber} ${cycle}/${part}: ${error.message}`);
  return !error && (data?.length ?? 0) > 0;
}

/** True when a fresh statement would send exactly what this round recorded. */
function sameRound(statement: CustomerStatement, rows: SendRow[]): boolean {
  return statement.messages.length === rows.length && rows.every((row) => {
    const message = statement.messages[row.part - 1];
    return message && message.invoiceNumbers.join() === row.invoice_numbers.join() && Math.abs(Number(row.total_due) - statement.totalAmount) < 0.005;
  });
}

export type SendResult = { sent: number; reason: string | null; providerFailed?: boolean };

/** Sends one customer's statement if it is due, or finishes today's round if it was interrupted. */
export async function sendStatement(customerNumber: string): Promise<SendResult> {
  const phone = await assertMaySend(customerNumber);
  if (await activationInvoicesPending(customerNumber)) return { sent: 0, reason: 'Waiting for the first invoices to finish sending' };
  const [auto, timing, past] = await Promise.all([getAutoSettings(), getReminderSettings(), readRows({ customerNumber })]);
  const now = Date.now();
  // A message left "being sent" by a restart may have gone, so it is never sent again.
  for (const row of past.filter((item) => item.status === 'claimed' && now - Date.parse(item.updated_at ?? item.created_at) > STALE_CLAIM_MS)) {
    await mark(customerNumber, row.cycle, row.part, { status: 'unknown' }, 'claimed');
    row.status = 'unknown';
  }

  const lastCycle = Math.max(0, ...past.map((row) => row.cycle));
  const current = past.filter((row) => row.cycle === lastCycle).sort((a, b) => a.part - b.part);
  let cycle = lastCycle;
  let statement: CustomerStatement | null = null;
  let rows: SendRow[] = [];
  if (current.some((row) => row.status === 'pending')) {
    // Finish it only on the same day and only if SAP still shows exactly the same figures.
    if (indiaDayNumber(Date.parse(current[0]!.created_at)) === indiaDayNumber(now)) {
      const fresh = await buildStatement(customerNumber, { ignoreCycle: lastCycle });
      if (sameRound(fresh, current)) { statement = fresh; rows = current.filter((row) => row.status === 'pending'); }
    }
    if (!statement) for (const row of current.filter((item) => item.status === 'pending')) {
      await mark(customerNumber, lastCycle, row.part, { status: 'cancelled' }, 'pending');
      row.status = 'cancelled';
    }
  }

  if (!statement) {
    const last = past.filter((row) => TRIED.includes(row.status)).map((row) => row.created_at).sort().at(-1) ?? null;
    if (!isDue({ now, switchedOnAt: auto.customers[customerNumber]!.enabledAt, lastAttemptAt: last,
      firstDelaySeconds: timing.firstReminderDelaySeconds, repeatDelaySeconds: timing.repeatReminderDelaySeconds })) {
      return { sent: 0, reason: 'Not due yet' };
    }
    statement = await buildStatement(customerNumber);
    if (statement.messages.length === 0) return { sent: 0, reason: statement.holdReason };
    cycle = lastCycle + 1;
    const total = statement.totalAmount;
    const planned = statement.messages.map((message) => ({
      customer_number: customerNumber, cycle, part: message.part, parts: message.of, template_name: message.templateName,
      recipient: phone, invoice_numbers: message.invoiceNumbers, total_due: total, status: 'pending', created_at: new Date().toISOString(),
    }));
    // The unique key makes a second sender of the same round fail here.
    const claim = await getSupabaseServerClient().from(TABLE).insert(planned);
    if (claim.error) return { sent: 0, reason: `Could not record the reminder, so nothing was sent: ${claim.error.message}` };
    rows = planned;
  }

  const settings = await getCombinedSettings();
  const managers = settings.managerCopy && env.MSG91_MARKETING_COPY_ENABLED
    ? (await resolveManagerCopyRecipients(customerNumber)).recipients.filter((number) => digitsOnly(number) !== phone) : [];
  const messages = rows.map((row) => statement.messages[row.part - 1]!);
  let sent = 0;
  const stopRest = async (after: number) => {
    for (const rest of messages.filter((item) => item.part > after)) await mark(customerNumber, cycle, rest.part, { status: 'cancelled' }, 'pending');
  };

  for (const [index, message] of messages.entries()) {
    if (index > 0) {
      // SAP is read again while waiting. If anything changed, the figures already sent no longer add up, so it stops.
      const [fresh] = await Promise.all([buildStatement(customerNumber, { ignoreCycle: cycle }), pause(GAP_BETWEEN_MESSAGES_MS)]);
      if (!sameRound(fresh, await readRows({ customerNumber }).then((all) => all.filter((row) => row.cycle === cycle)))) {
        await stopRest(message.part - 1);
        return { sent, reason: 'What this customer owes changed while sending' };
      }
    }
    if (!await mark(customerNumber, cycle, message.part, { status: 'claimed' }, 'pending')) return { sent, reason: 'This message is already being handled' };
    const outcome = await deliver(customerNumber, phone, message);
    if (outcome.status === 'not_sent') {
      // Nothing left this server, so it stays waiting and can be finished later today.
      await mark(customerNumber, cycle, message.part, { status: 'pending' });
      return { sent, reason: outcome.reason };
    }
    let copies = 0;
    if (outcome.status === 'accepted') {
      sent += 1;
      for (const manager of managers) {
        const copy = await deliver(customerNumber, phone, message, manager);
        if (copy.status === 'accepted') copies += 1;
        else console.error(`Manager copy of a reminder failed for ${customerNumber}: ${copy.reason}`);
      }
    }
    await mark(customerNumber, cycle, message.part, { status: outcome.status, provider_response: outcome.response, manager_copies: copies });
    if (outcome.status !== 'accepted') {
      await stopRest(message.part);
      return { sent, reason: outcome.reason, providerFailed: true };
    }
  }
  return { sent, reason: null };
}

type Outcome =
  | { status: 'accepted'; response: unknown; reason: null }
  | { status: 'failed' | 'unknown'; response: unknown; reason: string }
  | { status: 'not_sent'; reason: string };

/** One request to MSG91, after the last permission check. */
async function deliver(customerNumber: string, phone: string, message: CombinedMessage, copyTo?: string): Promise<Outcome> {
  let requested = false;
  try {
    const result = await sendCombinedReminderTemplate(buildMsg91CombinedReminderPayload({ recipient: copyTo ?? phone, message }), async () => {
      await assertMaySend(customerNumber, phone);
      requested = true;
    });
    if (result.ok) return { status: 'accepted', response: result.body ?? null, reason: null };
    return result.ambiguous
      ? { status: 'unknown', response: result.body ?? null, reason: 'MSG91 timed out' }
      : { status: 'failed', response: result.body ?? null, reason: `MSG91 refused the message (HTTP ${result.statusCode})` };
  } catch (error) {
    const reason = error instanceof Error ? error.message : 'Unknown sending error';
    // Once the request has started, a broken connection does not prove it did not arrive.
    return requested ? { status: 'unknown', response: { error: reason }, reason } : { status: 'not_sent', reason };
  }
}

const startOfIndiaDay = () => new Date(`${todayInIndia()}T00:00:00+05:30`).toISOString();

export async function todaysCombinedSends() {
  const rows = await readRows({ since: startOfIndiaDay() }, `${COLUMNS},provider_response`);
  const count = (status: string) => rows.filter((row) => row.status === status).length;
  return {
    customers: new Set(rows.filter((row) => WENT.includes(row.status)).map((row) => row.customer_number)).size,
    accepted: count('accepted'), failed: count('failed'), unknown: count('unknown'), notSent: count('pending') + count('cancelled'),
    problems: rows.filter((row) => row.status === 'failed' || row.status === 'unknown').slice(-20)
      .map((row) => ({ customerNumber: row.customer_number, status: row.status, detail: JSON.stringify(row.provider_response ?? '').slice(0, 160) })),
  };
}

/** Customers not to look at again until the time given: nothing to send today, or a passing error. */
const skipUntil = new Map<string, number>();
let lastRun = 0;
let running = false;
let pausedUntil = 0;
let templatesCheckedDay = 0;

/** Why the last try for a customer did not send, for the warning on screen. */
const problems = new Map<string, string>();
/** Why the last whole run could not proceed, or null. */
let runProblem: string | null = null;
let lastCompletedRun = 0;
let serverStartedAt = Date.now();

export function resetCombinedSkips(): void {
  problems.clear();
  runProblem = null;
  lastCompletedRun = 0;
  serverStartedAt = Date.now();
  skipUntil.clear();
  lastRun = 0;
  pausedUntil = 0;
  templatesCheckedDay = 0;
}

async function stopSending(reason: string): Promise<void> {
  console.error(`Combined reminders switched off by the server: ${reason}`);
  await saveCombinedSettings({ enabled: false, stoppedReason: reason });
}

const startOfTomorrow = () => Date.parse(startOfIndiaDay()) + 86_400_000;

/** Called from the scheduler tick. Does nothing at all unless sending is switched on and it is sending hours. */
export async function runCombinedRemindersIfDue(): Promise<void> {
  const now = Date.now();
  if (!env.COMBINED_REMINDER_SEND_ENABLED || running || now - lastRun < RUN_EVERY_MS || now < pausedUntil) return;
  running = true;
  lastRun = now;
  try {
    const [settings, auto, timing] = await Promise.all([getCombinedSettings(), getAutoSettings(), getReminderSettings()]);
    if (!settings.enabled || !serverCanSendCombined() || !inSendingWindow(now)) return;

    const lastTried = new Map<string, string>();
    const unfinished = new Set<string>();
    // Only recent history decides who is due; the table keeps growing and this runs every minute.
    const since = new Date(now - Math.max(90 * 86_400_000, 2 * timing.repeatReminderDelaySeconds * 1000)).toISOString();
    for (const row of await readRows({ since }, 'customer_number,status,created_at')) {
      if (TRIED.includes(row.status) && row.created_at > (lastTried.get(row.customer_number) ?? '')) lastTried.set(row.customer_number, row.created_at);
      if (row.status === 'pending' && indiaDayNumber(Date.parse(row.created_at)) === indiaDayNumber(now)) unfinished.add(row.customer_number);
    }
    // Whoever has waited longest goes first, so nobody is left out when there are many.
    const queue = Object.entries(auto.customers)
      .filter(([number, item]) => !isNeverRemind(number, settings.excludedCustomers) && (skipUntil.get(number) ?? 0) <= now
        && (unfinished.has(number) || isDue({ now, switchedOnAt: item.enabledAt, lastAttemptAt: lastTried.get(number) ?? null,
          firstDelaySeconds: timing.firstReminderDelaySeconds, repeatDelaySeconds: timing.repeatReminderDelaySeconds })))
      .map(([number]) => number)
      .sort((a, b) => (lastTried.get(a) ?? '').localeCompare(lastTried.get(b) ?? ''));
    if (queue.length === 0) return;

    if (templatesCheckedDay !== indiaDayNumber(now)) {
      const problem = await combinedTemplatesProblem();
      // A failed check may be a passing network fault, so it waits and tries again rather than switching off.
      if (problem) { console.error(problem); runProblem = problem; pausedUntil = now + PAUSE_AFTER_ERRORS_MS; return; }
      templatesCheckedDay = indiaDayNumber(now);
    }
    runProblem = null;

    let next = 0;
    let providerFailures = 0;
    let errors = 0;
    let proven = false;
    let stopped = false;
    let customers = 0;
    let messages = 0;
    const one = async () => {
      const customerNumber = queue[next++]!;
      try {
        const result = await sendStatement(customerNumber);
        errors = 0;
        // "Nothing is owed" is normal; anything else that stopped a message is worth showing.
        if (result.reason && result.reason !== 'Not due yet' && result.reason !== 'No overdue invoice needs a reminder') problems.set(customerNumber, result.reason);
        else problems.delete(customerNumber);
        if (result.sent > 0) { customers += 1; messages += result.sent; providerFailures = 0; proven = true; }
        if (result.providerFailed) providerFailures += 1;
        else if (result.sent === 0 && result.reason !== 'Not due yet') skipUntil.set(customerNumber, startOfTomorrow());
        if (providerFailures >= STOP_AFTER_FAILURES && !stopped) {
          stopped = true;
          await stopSending(`${STOP_AFTER_FAILURES} messages in a row failed. Last one: ${result.reason}`);
        }
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        problems.set(customerNumber, message);
        if (error instanceof HttpError) {
          // This customer may not be messaged (phone changed, not enabled): look again tomorrow.
          skipUntil.set(customerNumber, startOfTomorrow());
        } else {
          skipUntil.set(customerNumber, Date.now() + PAUSE_AFTER_ERRORS_MS);
          errors += 1;
          if (errors >= STOP_AFTER_FAILURES) { runProblem = `Checks keep failing, so the run is paused for 15 minutes. Last error: ${message}`; stopped = true; pausedUntil = Date.now() + PAUSE_AFTER_ERRORS_MS; }
        }
        console.error(`Combined reminder for ${customerNumber} did not go: ${message}`);
      }
    };
    // One at a time until a message has gone through, so a broken setup touches very few customers.
    while (!stopped && !proven && next < queue.length) await one();
    await Promise.all(Array.from({ length: CUSTOMERS_AT_ONCE }, async () => {
      while (!stopped && next < queue.length) await one();
    }));
    if (customers) console.log(`Combined reminders: ${messages} message(s) to ${customers} customer(s)`);
  } catch (error) {
    runProblem = `The last combined reminder run failed: ${error instanceof Error ? error.message : String(error)}`;
    console.error('Combined reminders failed', error instanceof Error ? error.message : error);
  } finally {
    running = false;
    lastCompletedRun = Date.now();
  }
}

const RUN_SILENT_AFTER_MS = 20 * 60_000;

/** Signs that combined reminders are switched on but not doing their job. */
export async function combinedHealth(now = Date.now()): Promise<{ warnings: string[]; notReminded: Array<{ customerNumber: string; reason: string }> }> {
  const settings = await getCombinedSettings();
  const warnings: string[] = [];
  if (settings.stoppedReason) warnings.push(`Combined reminders were switched off automatically. ${settings.stoppedReason}`);
  if (!settings.enabled) return { warnings, notReminded: [] };
  if (runProblem) warnings.push(runProblem);
  if (!serverCanSendCombined()) warnings.push('Combined reminders are on in Settings, but sending is switched off on the server.');
  else if (inSendingWindow(now) && !running && now - Math.max(lastCompletedRun, serverStartedAt) > RUN_SILENT_AFTER_MS) {
    warnings.push('The combined reminder run has not happened for over 20 minutes.');
  }
  return { warnings, notReminded: [...problems].map(([customerNumber, reason]) => ({ customerNumber, reason })) };
}
