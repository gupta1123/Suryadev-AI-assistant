import { getSupabaseServerClient } from '../../lib/supabase.js';
import { HttpError } from '../../lib/http.js';
import { todayInIndia } from './policy.js';
import { assertRemindersOn } from './auto-settings.js';
import { readInvoiceBalance } from './sap-balance.js';

/**
 * Checked just before an older invoice is sent as part of switching a customer's reminders on, and again at the moment of
 * dispatch. The date rules are skipped for these sends, so this is what keeps them safe: the customer must still be
 * switched on, and SAP must still show the invoice as due, unpaid and for the same customer.
 */
export async function assertActivationInvoiceStillDue(customerNumber: string, invoiceNumber: string): Promise<void> {
  await assertRemindersOn(customerNumber);
  const sap = await readInvoiceBalance(invoiceNumber);
  if (!sap || sap.header.soldToParty !== customerNumber) throw new HttpError(409, 'SAP does not show this invoice for this customer; sending is blocked');
  if (sap.verdict.action !== 'send') throw new HttpError(409, `Invoice not sent: ${sap.verdict.note}`);
  if (!sap.dueDate || sap.dueDate > todayInIndia()) throw new HttpError(409, 'Invoice is not due yet; sending is blocked');
}

const WAIT_AT_MOST_MS = 60 * 60_000;

/**
 * True while the older invoices sent when a customer was switched on are still going out, so the statement
 * follows them rather than arriving first. After an hour it stops waiting, so a stuck invoice cannot hold it back for ever.
 */
export async function activationInvoicesPending(customerNumber: string): Promise<boolean> {
  const since = new Date(Date.now() - WAIT_AT_MOST_MS).toISOString();
  const { data, error } = await getSupabaseServerClient().from('communication_jobs').select('id')
    .eq('metadata->>activation_customer', customerNumber).in('status', ['pending', 'queued', 'processing']).gte('created_at', since).limit(1);
  if (error) throw new Error(`Unable to check whether the first invoices are still sending: ${error.message}`);
  return (data?.length ?? 0) > 0;
}
