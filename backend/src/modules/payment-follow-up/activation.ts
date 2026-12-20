import { createHash } from 'node:crypto';
import { digitsOnly } from '../../config/env.js';
import { HttpError } from '../../lib/http.js';
import { getSupabaseServerClient } from '../../lib/supabase.js';
import { persistInvoiceAndEnqueue } from '../invoice-delivery/repository.js';
import { SapInvoiceSource, SapPdfUnavailableError } from '../invoice-delivery/sap-source.js';
import { getCustomerSetting } from '../messaging/repository.js';
import { getAutoSettings, setAutoCustomer } from './auto-settings.js';
import { previewStatement, serverCanSendCombined } from './combined-service.js';
import { getCombinedSettings } from './combined-settings.js';
import type { CombinedInvoice } from './combined-reminder.js';
import { wasDeliveredToCustomer } from './manual-journeys.js';

// Switching a customer's payment reminders on, when combined reminders are live, does two things after a person has seen
// the numbers and confirmed: it sends the customer's overdue invoices that this app never delivered (the PDF, as a
// resend), and then the reminder statement follows. Invoices the app already delivered are not sent again.

export type ActivationPreview = {
  customerNumber: string;
  customerName: string;
  toLast4: string | null;
  /** Why nothing at all would go to this customer now, or null. */
  holdReason: string | null;
  /** Overdue invoices that would be sent now, because this app never delivered them. */
  toSend: CombinedInvoice[];
  /** Overdue invoices already delivered earlier. They appear in the statement but are not sent again. */
  alreadySent: CombinedInvoice[];
  statement: { messages: number; invoices: number; totalDue: string };
};

/** Whether switching a customer on sends invoices and a statement. Otherwise it only switches the customer on, as before. */
export async function activationApplies(): Promise<boolean> {
  return serverCanSendCombined() && (await getCombinedSettings()).enabled;
}

async function deliveredAlready(numbers: string[]): Promise<Set<string>> {
  const delivered = new Set<string>();
  const client = getSupabaseServerClient();
  for (let start = 0; start < numbers.length; start += 100) {
    const { data, error } = await client.from('invoices')
      .select('sap_billing_document,communication_jobs!communication_jobs_primary_invoice_id_fkey(job_type,status,messages(status))')
      .in('sap_billing_document', numbers.slice(start, start + 100));
    if (error) throw new Error('Unable to check which invoices were already delivered');
    for (const row of data ?? []) if (wasDeliveredToCustomer(row.communication_jobs)) delivered.add(String(row.sap_billing_document));
  }
  return delivered;
}

/** What switching this customer on would send. Reads SAP and the database; sends and writes nothing. */
export async function previewActivation(customerNumber: string): Promise<ActivationPreview> {
  const statement = await previewStatement(customerNumber);
  const setting = await getCustomerSetting(customerNumber);
  const toLast4 = setting?.approvedPhone ? digitsOnly(setting.approvedPhone).slice(-4) : null;
  const base = {
    customerNumber, customerName: statement.customerName, toLast4, holdReason: statement.holdReason,
    statement: { messages: statement.messages.length, invoices: statement.included, totalDue: statement.totalDue },
  };
  if (statement.holdReason || statement.messages.length === 0) return { ...base, toSend: [], alreadySent: [] };
  const delivered = await deliveredAlready(statement.invoices.map((invoice) => invoice.invoiceNumber));
  return {
    ...base,
    toSend: statement.invoices.filter((invoice) => !delivered.has(invoice.invoiceNumber)),
    alreadySent: statement.invoices.filter((invoice) => delivered.has(invoice.invoiceNumber)),
  };
}

export type ActivationResult = { queued: string[]; failed: Array<{ invoiceNumber: string; reason: string }> };

/**
 * Switches the customer on and queues the invoices the person confirmed. The list is worked out again here, and if it is
 * not exactly the confirmed one nothing happens. The statement waits until these invoices have gone.
 */
export async function activateCustomer(customerNumber: string, confirmed: string[], actor?: { id: string; username: string }): Promise<ActivationResult> {
  if ((await getAutoSettings()).customers[customerNumber]) throw new HttpError(409, 'Payment reminders are already on for this customer');
  const preview = await previewActivation(customerNumber);
  const expected = preview.toSend.map((invoice) => invoice.invoiceNumber).sort().join();
  if (expected !== [...new Set(confirmed)].sort().join()) {
    throw new HttpError(409, 'What would be sent has changed since you looked. Nothing was sent or switched on. Review the new list and confirm again.');
  }
  const setting = await getCustomerSetting(customerNumber);
  const phone = digitsOnly(setting?.approvedPhone ?? '');
  if (!phone) throw new HttpError(409, 'Turn messaging on for this customer first');
  await setAutoCustomer(customerNumber, true, actor);

  const result: ActivationResult = { queued: [], failed: [] };
  const source = new SapInvoiceSource();
  for (const { invoiceNumber } of preview.toSend) {
    try {
      const candidate = await source.get(invoiceNumber);
      if (candidate.billingDocumentType !== 'F2' || candidate.isCancelled || candidate.currency !== 'INR') throw new Error('Not an open INR invoice');
      if (candidate.customer.customerNumber !== customerNumber) throw new Error('SAP shows this invoice for another customer');
      if (digitsOnly(candidate.contact.normalizedValue) !== phone) throw new Error("SAP's phone number differs from the approved one");
      await persistInvoiceAndEnqueue(candidate, phone, {
        source: 'sap', triggerType: 'manual', startedBy: actor?.username, jobType: 'manual_resend', backfill: true,
        idempotencyKey: createHash('sha256').update(`activation-invoice:${invoiceNumber}:${phone}`).digest('hex'),
        metadata: { activation_backfill: true, skip_manager_copy: true, activation_customer: customerNumber, handoff: 'switched_on_with_confirmation' },
      });
      result.queued.push(invoiceNumber);
    } catch (error) {
      const reason = error instanceof SapPdfUnavailableError ? `SAP could not produce the PDF (${error.reason})` : error instanceof Error ? error.message : 'Unknown error';
      result.failed.push({ invoiceNumber, reason });
    }
  }
  await getSupabaseServerClient().from('audit_logs').insert({
    actor_type: 'user', action: 'payment_reminders_activation_confirmed', entity_type: 'customer', entity_id: customerNumber,
    after_data: { confirmed: preview.toSend.length, queued: result.queued.length, failed: result.failed, statementMessages: preview.statement.messages },
    metadata: { username: actor?.username ?? null },
  });
  return result;
}
