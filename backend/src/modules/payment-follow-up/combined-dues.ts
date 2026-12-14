import type { CombinedInvoice } from './combined-reminder.js';

// Which of a customer's overdue invoices go into a statement. Pure, so it can be tested.

export type DueInvoice = CombinedInvoice;

const rupeesText = (value: number) => `₹${new Intl.NumberFormat('en-IN', { maximumFractionDigits: 2 }).format(value)}`;
const round2 = (value: number) => Math.round(value * 100) / 100;

/**
 * Money received but not matched to an invoice. Held by default: the customer may already have paid. Otherwise it is
 * taken off the oldest invoices first, and only what is still owed is listed.
 */
export function applyUnmatched(invoices: DueInvoice[], unmatched: number, hold: boolean): { invoices: DueInvoice[]; holdReason: string | null } {
  const oldestFirst = [...invoices].sort((a, b) => a.dueDate.localeCompare(b.dueDate) || a.invoiceNumber.localeCompare(b.invoiceNumber));
  if (unmatched <= 0.5) return { invoices: oldestFirst, holdReason: null };
  if (hold) {
    return { invoices: [], holdReason: `${rupeesText(unmatched)} received from this customer is not yet matched to an invoice. Match it in SAP, or change the setting.` };
  }
  let left = unmatched;
  const owed: DueInvoice[] = [];
  for (const invoice of oldestFirst) {
    const used = Math.min(left, invoice.amount);
    left = round2(left - used);
    const amount = round2(invoice.amount - used);
    if (amount > 0.5) owed.push({ ...invoice, amount });
  }
  return { invoices: owed, holdReason: owed.length === 0 && invoices.length > 0 ? 'Unmatched money covers everything this customer owes' : null };
}

/** Reminders go out between these hours, India time. */
export const SEND_FROM_HOUR = 10;
export const SEND_UNTIL_HOUR = 19;

const INDIA_OFFSET_MS = 330 * 60_000;
const DAY_MS = 86_400_000;

/** The calendar day in India, as a whole number, so two days can be subtracted. */
export const indiaDayNumber = (at: number) => Math.floor((at + INDIA_OFFSET_MS) / DAY_MS);

export function inSendingWindow(now: number): boolean {
  const hour = new Date(now + INDIA_OFFSET_MS).getUTCHours();
  return hour >= SEND_FROM_HOUR && hour < SEND_UNTIL_HOUR;
}

/**
 * Whether a new round is due. The first waits a short time after the switch was turned on. Later ones count calendar
 * days, so a round sent at 10:07 is due again at 10:00 and not a day late; there is never more than one a day.
 */
export function isDue(input: { now: number; switchedOnAt: string; lastAttemptAt: string | null; firstDelaySeconds: number; repeatDelaySeconds: number }): boolean {
  if (input.lastAttemptAt) {
    const days = Math.max(1, Math.round(input.repeatDelaySeconds / 86_400));
    return indiaDayNumber(input.now) - indiaDayNumber(Date.parse(input.lastAttemptAt)) >= days;
  }
  const from = Date.parse(input.switchedOnAt);
  return Number.isFinite(from) && input.now >= from + input.firstDelaySeconds * 1000;
}

/** Leaves out invoices that were stopped, paid, held, or have their own per-invoice reminders. */
export function stillToRemind(invoices: DueInvoice[], handledElsewhere: Set<string>): DueInvoice[] {
  return invoices.filter((invoice) => !handledElsewhere.has(invoice.invoiceNumber));
}
