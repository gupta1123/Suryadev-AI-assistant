import { digitsOnly, env } from '../../config/env.js';
import type { Msg91TemplateInput } from './domain.js';

const MSG91_TEMPLATE_URL =
  'https://control.msg91.com/api/v5/whatsapp/whatsapp-outbound-message/bulk/';
const MSG91_GET_TEMPLATE_URL =
  'https://control.msg91.com/api/v5/whatsapp/get-template-client/';

// These approved revisions have a fixed company signature, not a fifth variable.
export function hasFixedTemplateSignature(templateName: string): boolean {
  return new Set([
    'share_invoice_with_buttons_v2',
    'share_invoice_without_buttons_v1',
    'share_invoice_cancellation_v3',
    'share_return_credit_memo_v3',
    'share_credit_memo_v2',
    'share_debit_memo_v2',
    'payment_reminder_v3',
  ]).has(templateName);
}

export type Msg91SendResult = {
  ok: boolean;
  statusCode: number;
  body: unknown;
  providerRequestId?: string;
  providerMessageId?: string;
  ambiguous: boolean;
};

export type Msg91PaymentReminderInput = {
  recipient: string;
  customerName: string;
  outstandingAmount: string;
  billingDocument: string;
  billingDocumentDate: string;
  teamName: string;
};

export type Msg91HelpRequestAlertInput = {
  recipient: string;
  templateName: string;
  templateLanguage: string;
  customerName: string;
  customerNumber: string;
  billingDocument: string;
  billingDocumentDate: string;
  formattedAmount: string;
  requestedAt: string;
};

export async function isPaymentReminderTemplateApproved(
  timeoutMs = 20_000,
): Promise<boolean> {
  return isWhatsappTemplateApproved(
    env.MSG91_PAYMENT_TEMPLATE_NAME,
    env.MSG91_PAYMENT_TEMPLATE_LANGUAGE,
    timeoutMs,
  );
}

export async function isWhatsappTemplateApproved(
  templateName: string,
  templateLanguage: string,
  timeoutMs = 20_000,
): Promise<boolean> {
  if (!env.MSG91_AUTHKEY || !digitsOnly(env.MSG91_INTEGRATED_NUMBER)) return false;
  const url = new URL(`${MSG91_GET_TEMPLATE_URL}${digitsOnly(env.MSG91_INTEGRATED_NUMBER)}`);
  url.searchParams.set('template_name', templateName);
  url.searchParams.set('template_status', 'approved');
  url.searchParams.set('template_language', templateLanguage);
  url.searchParams.set('pagination', 'true');
  url.searchParams.set('page_size', '10');
  url.searchParams.set('page_num', '1');
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await fetch(url, {
      headers: {
        accept: 'application/json',
        authkey: env.MSG91_AUTHKEY,
        'content-type': 'text/plain',
      },
      signal: controller.signal,
    });
    if (!response.ok) return false;
    const body = await response.json().catch(() => ({}));
    return findApprovedTemplate(body, templateName, templateLanguage);
  } catch (error) {
    return false;
  } finally {
    clearTimeout(timeout);
  }
}

export function buildMsg91InvoicePayload(input: Msg91TemplateInput): Record<string, unknown> {
  const bodyPrefix = input.parameterFormat === 'named' ? 'body_var_' : 'body_';
  const bodyComponents = {
    [`${bodyPrefix}1`]: { type: 'text', value: input.customerName },
    [`${bodyPrefix}2`]: { type: 'text', value: input.billingDocument },
    [`${bodyPrefix}3`]: { type: 'text', value: input.billingDocumentDate },
    [`${bodyPrefix}4`]: { type: 'text', value: input.formattedAmount },
    ...(!hasFixedTemplateSignature(input.templateName)
      ? { [`${bodyPrefix}5`]: { type: 'text', value: input.teamName } }
      : {}),
  };
  return {
    integrated_number: digitsOnly(env.MSG91_INTEGRATED_NUMBER),
    content_type: 'template',
    payload: {
      type: 'template',
      template: {
        name: input.templateName,
        language: {
          code: input.templateLanguage,
          policy: 'deterministic',
        },
        to_and_components: [
          {
            to: [digitsOnly(input.recipient)],
            components: {
              header_1: {
                type: 'document',
                value: input.documentUrl,
                filename: input.documentFileName,
              },
              ...bodyComponents,
            },
          },
        ],
      },
    },
  };
}

export function buildMsg91PaymentReminderPayload(
  input: Msg91PaymentReminderInput,
): Record<string, unknown> {
  return {
    integrated_number: digitsOnly(env.MSG91_INTEGRATED_NUMBER),
    content_type: 'template',
    payload: {
      type: 'template',
      template: {
        name: env.MSG91_PAYMENT_TEMPLATE_NAME,
        language: {
          code: env.MSG91_PAYMENT_TEMPLATE_LANGUAGE,
          policy: 'deterministic',
        },
        to_and_components: [
          {
            to: [digitsOnly(input.recipient)],
            components: {
              body_1: { type: 'text', value: input.customerName },
              body_2: { type: 'text', value: input.outstandingAmount },
              body_3: { type: 'text', value: input.billingDocument },
              body_4: { type: 'text', value: input.billingDocumentDate },
              ...(!hasFixedTemplateSignature(env.MSG91_PAYMENT_TEMPLATE_NAME)
                ? { body_5: { type: 'text', value: input.teamName } }
                : {}),
            },
          },
        ],
      },
    },
  };
}

export function buildMsg91HelpRequestAlertPayload(
  input: Msg91HelpRequestAlertInput,
): Record<string, unknown> {
  return {
    integrated_number: digitsOnly(env.MSG91_INTEGRATED_NUMBER),
    content_type: 'template',
    payload: {
      type: 'template',
      template: {
        name: input.templateName,
        language: {
          code: input.templateLanguage,
          policy: 'deterministic',
        },
        to_and_components: [
          {
            to: [digitsOnly(input.recipient)],
            components: {
              body_1: { type: 'text', value: input.customerName },
              body_2: { type: 'text', value: input.customerNumber },
              body_3: { type: 'text', value: input.billingDocument },
              body_4: { type: 'text', value: input.billingDocumentDate },
              body_5: { type: 'text', value: input.formattedAmount },
              body_6: { type: 'text', value: input.requestedAt },
            },
          },
        ],
      },
    },
  };
}

export async function sendInvoiceTemplate(
  input: Msg91TemplateInput,
  beforeSend: () => Promise<unknown>,
  timeoutMs = 20_000,
): Promise<Msg91SendResult> {
  if (!env.MSG91_AUTHKEY || !digitsOnly(env.MSG91_INTEGRATED_NUMBER)) {
    throw new Error('MSG91 is not configured');
  }
  if (!env.MSG91_SEND_ENABLED) {
    throw new Error('MSG91 real sending is disabled');
  }

  return sendTemplatePayload(buildMsg91InvoicePayload(input), timeoutMs, beforeSend);
}

export async function sendPaymentReminderTemplate(
  input: Msg91PaymentReminderInput,
  beforeSend: () => Promise<unknown>,
  timeoutMs = 20_000,
): Promise<Msg91SendResult> {
  if (!env.MSG91_AUTHKEY || !digitsOnly(env.MSG91_INTEGRATED_NUMBER)) {
    throw new Error('MSG91 is not configured');
  }
  if (!env.MSG91_SEND_ENABLED || !env.PAYMENT_FOLLOW_UP_SEND_ENABLED) {
    throw new Error('Payment reminder sending is disabled');
  }
  return sendTemplatePayload(buildMsg91PaymentReminderPayload(input), timeoutMs, beforeSend);
}

/** One message of a combined payment reminder. The caller builds the payload; `beforeSend` re-checks permission. */
export async function sendCombinedReminderTemplate(
  payload: Record<string, unknown>,
  beforeSend: () => Promise<unknown>,
  timeoutMs = 20_000,
): Promise<Msg91SendResult> {
  if (!env.MSG91_AUTHKEY || !digitsOnly(env.MSG91_INTEGRATED_NUMBER)) throw new Error('MSG91 is not configured');
  if (!env.MSG91_SEND_ENABLED || !env.PAYMENT_FOLLOW_UP_SEND_ENABLED || !env.COMBINED_REMINDER_SEND_ENABLED) {
    throw new Error('Combined reminder sending is disabled');
  }
  return sendTemplatePayload(payload, timeoutMs, beforeSend);
}

export async function sendHelpRequestAlertTemplate(
  input: Msg91HelpRequestAlertInput,
  beforeSend: () => Promise<unknown>,
  timeoutMs = 20_000,
): Promise<Msg91SendResult> {
  if (!env.MSG91_AUTHKEY || !digitsOnly(env.MSG91_INTEGRATED_NUMBER)) {
    throw new Error('MSG91 is not configured');
  }
  if (!env.MSG91_SEND_ENABLED || !env.MSG91_HELP_REQUEST_ALERT_ENABLED) {
    throw new Error('Help request alert sending is disabled');
  }
  return sendTemplatePayload(buildMsg91HelpRequestAlertPayload(input), timeoutMs, beforeSend);
}

export async function sendTemplatePayload(
  payload: Record<string, unknown>,
  timeoutMs: number,
  beforeSend?: () => Promise<unknown>,
): Promise<Msg91SendResult> {
  const requestBody = JSON.stringify(payload);
  // Fail closed BEFORE the network try/catch and timeout start. A policy refusal
  // is not an ambiguous provider outcome, and must never issue an HTTP request.
  // No awaited preparation may be inserted between this check and fetch.
  if (beforeSend) await beforeSend();
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), timeoutMs);

  try {
    const response = await fetch(MSG91_TEMPLATE_URL, {
      method: 'POST',
      headers: {
        accept: 'application/json',
        authkey: env.MSG91_AUTHKEY,
        'content-type': 'application/json',
      },
      body: requestBody,
      signal: controller.signal,
    });
    const body = await readResponseBody(response);
    const bodyRecord = isRecord(body) ? body : undefined;
    const providerReportedError =
      bodyRecord?.hasError === true ||
      bodyRecord?.type === 'error' ||
      String(bodyRecord?.status ?? '').toLowerCase() === 'error';

    return {
      ok: response.ok && !providerReportedError,
      statusCode: response.status,
      body,
      ...findProviderIdentifiers(body),
      ambiguous: false,
    };
  } catch (error) {
    if (error instanceof DOMException && error.name === 'AbortError') {
      return {
        ok: false,
        statusCode: 0,
        body: { error: 'MSG91 request timed out; delivery outcome is unknown' },
        ambiguous: true,
      };
    }
    throw error;
  } finally {
    clearTimeout(timeout);
  }
}

export function sanitizeMsg91Payload(payload: Record<string, unknown>): Record<string, unknown> {
  const copy = structuredClone(payload);
  const wrapper = copy.payload as Record<string, unknown> | undefined;
  const template = wrapper?.template as Record<string, unknown> | undefined;
  const recipients = template?.to_and_components;
  if (!Array.isArray(recipients)) return copy;

  for (const entry of recipients) {
    if (!isRecord(entry)) continue;
    if (Array.isArray(entry.to)) entry.to = entry.to.map(() => '[redacted-phone]');
    const components = entry.components;
    if (!isRecord(components)) continue;
    const header = components.header_1;
    if (isRecord(header) && typeof header.value === 'string') {
      header.value = '[redacted-signed-url]';
    }
  }
  return copy;
}

async function readResponseBody(response: Response): Promise<unknown> {
  const text = await response.text();
  if (!text) return null;
  try {
    return JSON.parse(text) as unknown;
  } catch {
    return { raw: text.slice(0, 2_000) };
  }
}

function findProviderIdentifiers(value: unknown): {
  providerRequestId?: string;
  providerMessageId?: string;
} {
  const requestId = findStringByKeys(value, ['request_id', 'requestId', 'uuid']);
  const messageId = findStringByKeys(value, [
    'message_id',
    'messageId',
    'provider_message_id',
  ]);
  return {
    ...(requestId ? { providerRequestId: requestId } : {}),
    ...(messageId ? { providerMessageId: messageId } : {}),
  };
}

function findStringByKeys(value: unknown, keys: string[]): string | undefined {
  if (Array.isArray(value)) {
    for (const item of value) {
      const found = findStringByKeys(item, keys);
      if (found) return found;
    }
    return undefined;
  }
  if (!isRecord(value)) return undefined;
  for (const key of keys) {
    const candidate = value[key];
    if (typeof candidate === 'string' && candidate) return candidate;
  }
  for (const nested of Object.values(value)) {
    const found = findStringByKeys(nested, keys);
    if (found) return found;
  }
  return undefined;
}

function findApprovedTemplate(
  value: unknown,
  templateName: string,
  templateLanguage: string,
): boolean {
  if (Array.isArray(value)) {
    return value.some((item) => findApprovedTemplate(item, templateName, templateLanguage));
  }
  if (!isRecord(value)) return false;
  if (
    value.name === templateName &&
    value.language === templateLanguage &&
    String(value.status ?? '').toLowerCase() === 'approved'
  ) return true;
  return Object.values(value).some((item) =>
    findApprovedTemplate(item, templateName, templateLanguage),
  );
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}
