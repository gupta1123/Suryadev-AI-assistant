// "Nothing should fail silently": what was meant to go by now and has not. Read-only.
import { allRows, rowsForIds } from '../../lib/all-rows.js';
import { getSupabaseServerClient } from '../../lib/supabase.js';
import { getAutoSettings } from './auto-settings.js';
import { combinedHealth } from './combined-service.js';

const LATE_AFTER_MS = 24 * 60 * 60_000;
const SHOWN = 20;

export type ReminderAlarm = {
  /** Problems with the system as a whole. */
  warnings: string[];
  /** Per-invoice reminders more than a day late. */
  lateCount: number;
  late: Array<{ invoiceNumber: string; dueSince: string; reason: string }>;
  /** Customers whose combined statement did not go when it was tried. */
  notReminded: Array<{ customerNumber: string; reason: string }>;
};

export async function reminderAlarm(now = Date.now()): Promise<ReminderAlarm> {
  const client = getSupabaseServerClient();
  const cutoff = new Date(now - LATE_AFTER_MS).toISOString();
  const cases = await allRows<{ id: number; invoice_id: number; next_action_at: string }>((from, to) => client.from('payment_follow_up_cases')
    .select('id,invoice_id,next_action_at').eq('status', 'active').lt('next_action_at', cutoff).order('next_action_at').order('id').range(from, to), 'Unable to check late reminders');
  const shown = cases.slice(0, SHOWN);
  const ids = shown.map((row) => Number(row.invoice_id));
  const [invoices, records, auto, combined] = await Promise.all([
    rowsForIds<{ id: number; sap_billing_document: string; customers: unknown }>(ids, (chunk) => client.from('invoices')
      .select('id,sap_billing_document,customers!invoices_sold_to_customer_id_fkey(sap_customer_number)').in('id', chunk), 'Unable to check late reminders'),
    rowsForIds<{ invoice_id: number; raw_data: unknown }>(ids, (chunk) => client.from('invoice_receivables').select('invoice_id,raw_data').in('invoice_id', chunk), 'Unable to check late reminders'),
    getAutoSettings(),
    combinedHealth(now),
  ]);
  const late = shown.map((row) => {
    const invoice = invoices.find((item) => Number(item.id) === Number(row.invoice_id));
    const owner = (Array.isArray(invoice?.customers) ? invoice?.customers[0] : invoice?.customers) as { sap_customer_number?: string } | undefined;
    const data = (records.find((item) => Number(item.invoice_id) === Number(row.invoice_id))?.raw_data ?? {}) as { reminder_wait?: { note?: string } };
    const reason = data.reminder_wait?.note
      ?? (owner?.sap_customer_number && !auto.customers[owner.sap_customer_number] ? 'Payment reminders are off for this customer' : 'No reason recorded; check that sending is running');
    return { invoiceNumber: invoice?.sap_billing_document ?? `journey ${row.id}`, dueSince: row.next_action_at, reason };
  });
  return { warnings: combined.warnings, lateCount: cases.length, late, notReminded: combined.notReminded.slice(0, SHOWN) };
}
