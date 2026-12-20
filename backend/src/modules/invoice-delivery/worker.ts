import { randomUUID } from 'node:crypto';
import { enqueueMarketingCopy } from './marketing-copies.js';
import {
  digitsOnly,
  env,
  isInvoiceDeliveryRuntimeConfigured,
  isSapTestDocumentAllowed,
  sapAllowedCustomers,
  whatsappTestRecipients,
  isDashboardCustomerApprovalEnabled,
} from '../../config/env.js';
import {
  buildMsg91InvoicePayload,
  isWhatsappTemplateApproved,
  sanitizeMsg91Payload,
  sendInvoiceTemplate,
} from './msg91-client.js';
import { formatInvoiceAmount, formatInvoiceDate } from './policy.js';
import { assertDocumentSendAllowed, jobSource } from '../messaging/guard.js';
import { assertInvoiceTmtAllowed } from '../messaging/tmt-materials.js';
import { assertActivationInvoiceStillDue } from '../payment-follow-up/activation-guard.js';
import { getBillingDocumentDefinition } from './document-policy.js';
import {
  claimNextDeliveryJob,
  createInvoiceDocumentUrl,
  deferClaimedJob,
  getDeliveryJobContext,
  getOrCreateMessage,
  markDeliveryAccepted,
  markDeliveryFailed,
  markClaimedJobFailed,
  startMessageAttempt,
} from './repository.js';

let timer: NodeJS.Timeout | undefined;
let running = false;
const workerName = `invoice-delivery-${randomUUID().slice(0, 8)}`;

export function startDeliveryWorker(): () => void {
  if (timer || !isInvoiceDeliveryRuntimeConfigured) return stopDeliveryWorker;
  timer = setInterval(() => {
    void processDeliveryQueue();
  }, env.JOB_POLL_INTERVAL_MS);
  timer.unref();
  void processDeliveryQueue();
  return stopDeliveryWorker;
}

export function stopDeliveryWorker(): void {
  if (timer) clearInterval(timer);
  timer = undefined;
}

export async function processDeliveryQueue(): Promise<void> {
  if (running || !isInvoiceDeliveryRuntimeConfigured) return;
  running = true;
  try {
    while (true) {
      const job = await claimNextDeliveryJob(workerName);
      if (!job) break;
      try {
        await processClaimedJob(job);
      } catch (error) {
        const message = error instanceof Error ? error.message : 'Unknown delivery worker error';
        await markClaimedJobFailed(job.id, message);
      }
    }
  } catch (error) {
    console.error('Invoice delivery worker failed', error);
  } finally {
    running = false;
  }
}

async function processClaimedJob(job: Awaited<ReturnType<typeof claimNextDeliveryJob>> & {}): Promise<void> {
  if (!job) return;
  const context = await getDeliveryJobContext(job);
  if (
    env.DELIVERY_MODE === 'test' &&
    env.INVOICE_SOURCE === 'sap' &&
    ((!isDashboardCustomerApprovalEnabled() && !sapAllowedCustomers.has(context.customer.sap_customer_number)) ||
      !isSapTestDocumentAllowed(
        context.invoice.sap_billing_document,
        context.invoice.creation_datetime,
      ))
  ) {
    throw new Error('Delivery worker refused a billing document outside the SAP test boundary');
  }
  const recipient = digitsOnly(String(context.metadata.actual_recipient ?? ''));
  if (
    env.DELIVERY_MODE === 'test' &&
    !(isDashboardCustomerApprovalEnabled() && jobSource(context.metadata) === 'sap') &&
    (!recipient || !whatsappTestRecipients.has(recipient))
  ) {
    throw new Error('Delivery worker refused a recipient outside the test allowlist');
  }
  // Check before preparing anything, then again at the HTTP dispatch boundary.
  // A catch-up send of an older invoice, confirmed by a person when switching the customer's reminders on. It skips only
  // the date rules, and only while the customer is still switched on and SAP still shows the invoice due and unpaid.
  const backfill = context.metadata.activation_backfill === true;
  const assertApproved = async () => {
    if (backfill) await assertActivationInvoiceStillDue(context.customer.sap_customer_number, context.invoice.sap_billing_document);
    await assertDocumentSendAllowed({
      source: jobSource(context.metadata),
      customerNumber: context.customer.sap_customer_number,
      recipient,
      documentCreatedAt: context.invoice.creation_datetime,
      documentDate: context.invoice.billing_document_date,
      ...(backfill ? { backfill: true } : {}),
    });
    await assertInvoiceTmtAllowed(context.invoice.id);
  };
  await assertApproved();

  const documentDefinition = getBillingDocumentDefinition(context.invoice.billing_document_type);
  if (!documentDefinition) {
    throw new Error(`Delivery worker refused unsupported billing document type ${context.invoice.billing_document_type}`);
  }
  if (
    !(await isWhatsappTemplateApproved(
      documentDefinition.templateName,
      env.MSG91_TEMPLATE_LANGUAGE,
    ))
  ) {
    await deferClaimedJob(
      context.id,
      `Waiting for MSG91 template ${documentDefinition.templateName} approval for ${env.MSG91_TEMPLATE_LANGUAGE}`,
    );
    return;
  }
  const message = await getOrCreateMessage(context);
  const documentUrl = await createInvoiceDocumentUrl(context);
  const templateInput = {
    templateName: documentDefinition.templateName,
    templateLanguage: env.MSG91_TEMPLATE_LANGUAGE,
    parameterFormat: documentDefinition.parameterFormat,
    recipient,
    documentUrl,
    documentFileName:
      context.document.file_name ?? `${context.invoice.sap_billing_document}.pdf`,
    customerName: context.customer.display_name,
    billingDocument: context.invoice.sap_billing_document,
    billingDocumentDate: formatInvoiceDate(context.invoice.billing_document_date),
    formattedAmount: formatInvoiceAmount(Number(context.invoice.total_gross_amount)),
    teamName: env.MSG91_TEMPLATE_TEAM_NAME,
  };
  const payload = buildMsg91InvoicePayload(templateInput);
  // The sales manager is not copied on catch-up sends of older invoices.
  if (context.metadata.skip_manager_copy !== true) await enqueueMarketingCopy(context.id, payload, context.customer.sap_customer_number);
  const attempt = await startMessageAttempt(
    context,
    message.id,
    sanitizeMsg91Payload(payload),
  );

  try {
    const result = await sendInvoiceTemplate(templateInput, assertApproved);
    if (result.ok) {
      await markDeliveryAccepted({
        jobId: context.id,
        messageId: message.id,
        attemptId: attempt.id,
        attemptNumber: attempt.attemptNumber,
        statusCode: result.statusCode,
        responseBody: result.body,
        ...(result.providerRequestId
          ? { providerRequestId: result.providerRequestId }
          : {}),
        ...(result.providerMessageId
          ? { providerMessageId: result.providerMessageId }
          : {}),
      });
      return;
    }

    const errorMessage = result.ambiguous
      ? 'MSG91 request timed out; delivery outcome is unknown and requires manual review'
      : `MSG91 rejected the invoice template (HTTP ${result.statusCode})`;
    await markDeliveryFailed({
      jobId: context.id,
      messageId: message.id,
      attemptId: attempt.id,
      attemptNumber: attempt.attemptNumber,
      statusCode: result.statusCode,
      responseBody: result.body,
      errorMessage,
      ambiguous: result.ambiguous,
    });
  } catch (error) {
    const errorMessage = error instanceof Error ? error.message : 'Unknown MSG91 error';
    await markDeliveryFailed({
      jobId: context.id,
      messageId: message.id,
      attemptId: attempt.id,
      attemptNumber: attempt.attemptNumber,
      statusCode: 0,
      responseBody: { error: errorMessage },
      errorMessage,
      ambiguous: false,
    });
  }
}
