import 'dotenv/config';
import { z } from 'zod';

const envSchema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  PORT: z.coerce.number().int().positive().default(3000),
  FRONTEND_ORIGIN: z.string().url().default('http://localhost:5173'),
  SUPABASE_URL: z.string().url().optional(),
  SUPABASE_PUBLISHABLE_KEY: z.string().min(1).optional(),
  SUPABASE_SERVICE_ROLE_KEY: z.string().min(1).optional(),
  ADMIN_USERNAME: z.string().min(1).max(64).default('admin'),
  ADMIN_PASSWORD: z.string().min(1).max(128).default('admin'),
  AUTH_SESSION_HOURS: z.coerce.number().int().min(1).max(720).default(720),
  AUTH_SESSION_SECRET: z.string().min(32).optional(),
  INVOICE_SOURCE: z.enum(['fixture', 'sap']).default('fixture'),
  FIXTURE_DIRECTORY: z.string().min(1).default('fixtures/sap'),
  DELIVERY_MODE: z.enum(['test', 'production']).default('test'),
  SAP_BASE_URL: z.string().url().optional(),
  SAP_API_BASE_URL: z.string().url().optional(),
  SAP_API_USERNAME: z.string().min(1).optional(),
  SAP_API_PASSWORD: z.string().min(1).optional(),
  // Optional separate communication user, used only for the SALES GROUP lookup.
  // Optional separate connection for the SAP Product Master. When unset the
  // main SAP connection is used. Only product types listed here are shown in Settings.
  SAP_PRODUCT_API_BASE_URL: z.string().url().optional(),
  SAP_PRODUCT_API_USERNAME: z.string().min(1).optional(),
  SAP_PRODUCT_API_PASSWORD: z.string().min(1).optional(),
  SAP_PRODUCT_TYPES: z.string().default('ZFG,ZSFG,ZBYP,ZRM'),
  SAP_SALES_GROUP_API_USERNAME: z.string().default(''),
  SAP_SALES_GROUP_API_PASSWORD: z.string().default(''),
  SAP_POLL_ENABLED: z.enum(['true', 'false']).default('false').transform((value) => value === 'true'),
  SAP_POLL_INTERVAL_MS: z.coerce.number().int().min(5000).max(300000).default(15000),
  SAP_POLL_START_DATE: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).default('2026-10-20'),
  SAP_POLL_START_AT: z.union([z.literal(''), z.string().datetime({ offset: true })]).default(''),
  SAP_ALLOWED_CUSTOMERS: z.string().default(''),
  CUSTOMER_APPROVAL_MODE: z.enum(['server_list', 'dashboard']).default('server_list'),
  TMT_MATERIAL_CONTROL_MODE: z.enum(['server_list', 'dashboard']).default('server_list'),
  SAP_ALLOWED_BILLING_DOCUMENTS: z.string().default(''),
  SAP_TMT_MATERIAL_IDS: z.string().default(''),
  SAP_TMT_MATERIAL_PREFIXES: z.string().default('TMT,STEEL-TMT'),
  SAP_TMT_MATERIAL_GROUPS: z.string().default(''),
  SAP_REQUEST_TIMEOUT_MS: z.coerce.number().int().min(1000).max(120000).default(30000),
  JOB_POLL_INTERVAL_MS: z.coerce.number().int().min(1000).max(60000).default(5000),
  JOB_LOCK_TIMEOUT_MINUTES: z.coerce.number().int().min(1).max(120).default(15),
  MSG91_AUTHKEY: z.string().min(1).optional(),
  MSG91_INTEGRATED_NUMBER: z.string().optional(),
  MSG91_SEND_ENABLED: z.enum(['true', 'false']).default('false').transform((value) => value === 'true'),
  MSG91_MARKETING_COPY_ENABLED: z.enum(['true', 'false']).default('false').transform((value) => value === 'true'),
  MSG91_MARKETING_COPY_SOURCE: z.enum(['manual', 'sap']).default('manual'),
  // Ceiling for per-client marketing manager numbers. Managers are assigned per
  // customer in Settings; in test mode a manager number must also be listed here.
  MARKETING_MANAGER_ALLOWED_RECIPIENTS: z.string().default(''),
  // SAP host this deployment is allowed to read from while DELIVERY_MODE=test.
  SAP_EXPECTED_HOST: z.string().default(''),
  // DELIVERY_MODE=production removes every test-mode recipient and document
  // restriction, so it additionally requires this explicit second switch.
  ALLOW_PRODUCTION_DELIVERY: z.enum(['true', 'false']).default('false').transform((value) => value === 'true'),
  MSG91_TEMPLATE_NAME: z.string().min(1).default('share_invoice'),
  MSG91_CANCELLATION_TEMPLATE_NAME: z.string().min(1).default('share_invoice_cancellation_v3'),
  MSG91_RETURN_CREDIT_MEMO_TEMPLATE_NAME: z.string().min(1).default('share_return_credit_memo_v3'),
  MSG91_CREDIT_MEMO_TEMPLATE_NAME: z.string().min(1).default('share_credit_memo_v2'),
  MSG91_DEBIT_MEMO_TEMPLATE_NAME: z.string().min(1).default('share_debit_memo_v2'),
  MSG91_TEMPLATE_LANGUAGE: z.string().min(1).default('en'),
  MSG91_TEMPLATE_TEAM_NAME: z.string().min(1).default('SuryaDev'),
  MSG91_HELP_REQUEST_ALERT_ENABLED: z.enum(['true', 'false']).default('true').transform((value) => value === 'true'),
  MSG91_HELP_REQUEST_TEMPLATE_NAME: z.string().min(1).default('invoice_help_request_alert_v1'),
  MSG91_HELP_REQUEST_TEMPLATE_LANGUAGE: z.string().min(1).default('en'),
  MSG91_HELP_REQUEST_ALERT_RECIPIENT: z.string().default('917019339764'),
  MSG91_WEBHOOK_SECRET: z.string().min(16).optional(),
  MSG91_STATUS_POLL_ENABLED: z.enum(['true', 'false']).default('true').transform((value) => value === 'true'),
  MSG91_STATUS_POLL_INTERVAL_MS: z.coerce.number().int().min(5000).max(300000).default(15000),
  WHATSAPP_DEFAULT_TEST_RECIPIENT: z.string().default(''),
  WHATSAPP_TEST_RECIPIENTS: z.string().default(''),
  PAYMENT_FOLLOW_UP_ENABLED: z.enum(['true', 'false']).default('false').transform((value) => value === 'true'),
  PAYMENT_JOURNEY_MODE: z.enum(['manual', 'legacy_test']).default('manual'),
  PAYMENT_FOLLOW_UP_SEND_ENABLED: z.enum(['true', 'false']).default('false').transform((value) => value === 'true'),
  PAYMENT_TEST_DEPLOYMENT_ENABLED: z.enum(['true', 'false']).default('false').transform((value) => value === 'true'),
  // Lets manual payment journeys run on the production deployment. Off unless set; see isPaymentManualProductionAllowed.
  PAYMENT_PRODUCTION_ENABLED: z.enum(['true', 'false']).default('false').transform((value) => value === 'true'),
  PAYMENT_SIMULATION_AUTO_FOLLOW_UP: z.enum(['true', 'false']).default('false').transform((value) => value === 'true'),
  PAYMENT_RECEIVABLE_SOURCE: z.enum(['test_fixture', 'sap']).default('test_fixture'),
  PAYMENT_TEST_RECIPIENT: z.string().default(''),
  PAYMENT_TEST_RECIPIENTS: z.string().default(''),
  PAYMENT_TEST_CUSTOMER: z.string().default(''),
  PAYMENT_TEST_INVOICE: z.string().default(''),
  PAYMENT_TEST_OUTSTANDING_AMOUNT: z.coerce.number().positive().optional(),
  // The "Test demo" screen: payment reminders read from the SAP TEST system and sent only to team numbers.
  PAYMENT_DEMO_ENABLED: z.enum(['true', 'false']).default('false').transform((value) => value === 'true'),
  PAYMENT_DEMO_SAP_BASE_URL: z.string().default(''),
  PAYMENT_DEMO_SAP_USERNAME: z.string().default(''),
  PAYMENT_DEMO_SAP_PASSWORD: z.string().default(''),
  PAYMENT_DEMO_ACCOUNTING_USERNAME: z.string().default(''),
  PAYMENT_DEMO_ACCOUNTING_PASSWORD: z.string().default(''),
  // Extra invoices that are always listed. Recent test invoices are found by themselves and need no entry here.
  PAYMENT_DEMO_INVOICES: z.string().default(''),
  PAYMENT_DEMO_RECENT_DAYS: z.coerce.number().int().min(1).max(60).default(14),
  MSG91_PAYMENT_TEMPLATE_NAME: z.string().min(1).default('payment_reminder_v3'),
  MSG91_PAYMENT_TEMPLATE_LANGUAGE: z.string().min(1).default('en'),
  // Combined reminders: templates are named <prefix>01 to <prefix>10 by number of invoice lines.
  // Which approved WhatsApp template set combined reminders use: v1 = the first layout, v2 = "days late", v3 = "days due".
  COMBINED_TEMPLATE_SET: z.enum(['v1', 'v2', 'v3']).default('v1'),
  // Combined reminders also need the switch in Settings. Off unless the server says otherwise.
  COMBINED_REMINDER_SEND_ENABLED: z.enum(['true', 'false']).default('false').transform((value) => value === 'true'),
  PAYMENT_FIRST_REMINDER_DELAY_SECONDS: z.coerce.number().int().min(5).max(86400).default(120),
  PAYMENT_REPEAT_REMINDER_DELAY_SECONDS: z.coerce.number().int().min(5).max(604800).default(604800),
  PAYMENT_TEST_MAX_REMINDERS: z.coerce.number().int().min(1).max(10).default(2),
  PAYMENT_SCHEDULER_POLL_INTERVAL_MS: z.coerce.number().int().min(1000).max(60000).default(5000),
}).refine((value) => Boolean(value.SAP_SALES_GROUP_API_USERNAME) === Boolean(value.SAP_SALES_GROUP_API_PASSWORD), {
  message: 'Set both sales-group API username and password, or leave both unset',
  path: ['SAP_SALES_GROUP_API_USERNAME'],
});

const parsed = envSchema.safeParse(process.env);

if (!parsed.success) {
  console.error('Invalid environment configuration', parsed.error.flatten().fieldErrors);
  process.exit(1);
}

export const env = parsed.data;

export function isDashboardCustomerApprovalEnabled(): boolean {
  return env.CUSTOMER_APPROVAL_MODE === 'dashboard';
}

if (env.DELIVERY_MODE === 'production' && !env.ALLOW_PRODUCTION_DELIVERY) {
  console.error(
    'DELIVERY_MODE=production is refused unless ALLOW_PRODUCTION_DELIVERY=true is also set',
  );
  process.exit(1);
}

export const isSupabaseConfigured = Boolean(
  env.SUPABASE_URL &&
    (env.SUPABASE_SERVICE_ROLE_KEY || env.SUPABASE_PUBLISHABLE_KEY),
);

export const isSupabaseServiceConfigured = Boolean(
  env.SUPABASE_URL && env.SUPABASE_SERVICE_ROLE_KEY,
);

export function digitsOnly(value: string | undefined): string {
  return (value ?? '').replace(/\D/g, '');
}

export const defaultWhatsappTestRecipient = digitsOnly(
  env.WHATSAPP_DEFAULT_TEST_RECIPIENT,
);

export const whatsappTestRecipients = new Set([
  ...env.WHATSAPP_TEST_RECIPIENTS.split(',').map(digitsOnly),
  defaultWhatsappTestRecipient,
].filter(Boolean));

export const sapAllowedBillingDocuments = new Set(
  env.SAP_ALLOWED_BILLING_DOCUMENTS.split(',').map((value) => value.trim()).filter(Boolean),
);

export function isSapTestBoundaryConfigured(): boolean {
  return sapAllowedBillingDocuments.size > 0 || Boolean(env.SAP_POLL_START_AT);
}

export function isSapTestDocumentAllowed(
  billingDocument: string,
  creationDateTime: string | null | undefined,
): boolean {
  if (env.DELIVERY_MODE !== 'test') return true;
  if (sapAllowedBillingDocuments.size > 0) {
    return sapAllowedBillingDocuments.has(billingDocument);
  }
  if (!env.SAP_POLL_START_AT || !creationDateTime) return false;
  const createdAt = Date.parse(creationDateTime);
  return Number.isFinite(createdAt) && createdAt >= Date.parse(env.SAP_POLL_START_AT);
}

export const isMsg91Configured = Boolean(
  env.MSG91_AUTHKEY && digitsOnly(env.MSG91_INTEGRATED_NUMBER),
);

export const helpRequestAlertRecipient = digitsOnly(
  env.MSG91_HELP_REQUEST_ALERT_RECIPIENT,
);

export const isHelpRequestAlertConfigured = Boolean(
  env.MSG91_HELP_REQUEST_ALERT_ENABLED &&
    isMsg91Configured &&
    env.MSG91_SEND_ENABLED,
);

export const isInvoiceDeliveryRuntimeConfigured = Boolean(
  isSupabaseServiceConfigured &&
    isMsg91Configured &&
    env.MSG91_SEND_ENABLED &&
    (env.DELIVERY_MODE !== 'test' ||
      ((whatsappTestRecipients.size > 0 || isDashboardCustomerApprovalEnabled()) &&
        (env.INVOICE_SOURCE !== 'sap' || isSapTestBoundaryConfigured()))),
);

export const marketingManagerAllowedRecipients = new Set(
  env.MARKETING_MANAGER_ALLOWED_RECIPIENTS.split(',').map(digitsOnly).filter(Boolean),
);

export function hostnameOf(url: string | undefined): string {
  try {
    return url ? new URL(url).hostname.toLowerCase() : '';
  } catch {
    return '';
  }
}

export const sapHostname = hostnameOf(env.SAP_API_BASE_URL);

// In test mode every SAP read and every send is refused unless the configured
// SAP host exactly matches the host this deployment was approved for.
export const isSapHostApproved =
  env.DELIVERY_MODE !== 'test' ||
  (Boolean(env.SAP_EXPECTED_HOST) &&
    sapHostname === env.SAP_EXPECTED_HOST.trim().toLowerCase());

export const isSapConfigured = Boolean(
  env.SAP_API_BASE_URL &&
    env.SAP_API_USERNAME &&
    env.SAP_API_PASSWORD &&
    isSapHostApproved,
);

// Product Master connection: its own credentials when set, otherwise the main SAP connection.
export const sapProductConnection = env.SAP_PRODUCT_API_BASE_URL && env.SAP_PRODUCT_API_USERNAME && env.SAP_PRODUCT_API_PASSWORD
  ? { baseUrl: env.SAP_PRODUCT_API_BASE_URL, username: env.SAP_PRODUCT_API_USERNAME, password: env.SAP_PRODUCT_API_PASSWORD }
  : isSapConfigured
    ? { baseUrl: env.SAP_API_BASE_URL!, username: env.SAP_API_USERNAME!, password: env.SAP_API_PASSWORD! }
    : undefined;

export const sapAllowedCustomers = new Set(
  env.SAP_ALLOWED_CUSTOMERS.split(',').map((value) => value.trim()).filter(Boolean),
);

function upperCaseSet(value: string): Set<string> {
  return new Set(
    value.split(',').map((item) => item.trim().toUpperCase()).filter(Boolean),
  );
}

export const sapTmtMaterialIds = upperCaseSet(env.SAP_TMT_MATERIAL_IDS);
export const sapTmtMaterialPrefixes = upperCaseSet(env.SAP_TMT_MATERIAL_PREFIXES);
export const sapTmtMaterialGroups = upperCaseSet(env.SAP_TMT_MATERIAL_GROUPS);

export const isSapPollingConfigured = Boolean(
  env.INVOICE_SOURCE === 'sap' &&
    env.SAP_POLL_ENABLED &&
    isInvoiceDeliveryRuntimeConfigured &&
    isSapConfigured &&
    (sapAllowedCustomers.size > 0 || isDashboardCustomerApprovalEnabled()) &&
    (env.DELIVERY_MODE !== 'test' || isSapTestBoundaryConfigured()),
);

// Payment reminders may go to any number listed here, and each one must also be
// on the WhatsApp test allowlist. PAYMENT_TEST_RECIPIENT is the older single-number form.
export const paymentTestRecipients = new Set(
  [...env.PAYMENT_TEST_RECIPIENTS.split(','), env.PAYMENT_TEST_RECIPIENT]
    .map(digitsOnly)
    .filter((recipient) => recipient && whatsappTestRecipients.has(recipient)),
);

export function isAllowedPaymentRecipient(recipient: string): boolean {
  return Boolean(recipient) && paymentTestRecipients.has(recipient);
}

export const isPaymentFollowUpRuntimeAllowed = Boolean(
  env.NODE_ENV !== 'production' || env.PAYMENT_TEST_DEPLOYMENT_ENABLED,
);

export const isPaymentFollowUpTestConfigured = Boolean(
  isPaymentFollowUpRuntimeAllowed &&
    env.DELIVERY_MODE === 'test' &&
    env.PAYMENT_FOLLOW_UP_ENABLED &&
    env.PAYMENT_RECEIVABLE_SOURCE === 'test_fixture' &&
    env.PAYMENT_TEST_CUSTOMER &&
    env.PAYMENT_TEST_INVOICE &&
    paymentTestRecipients.size > 0,
);

/**
 * Manual payment journeys on the live deployment. Every one of these must hold, and it only ever covers
 * journeys a person (or the automatic start) began from Payment follow-up: the old test-recipient paths
 * stay closed whenever DELIVERY_MODE is production.
 */
export const isPaymentManualProductionAllowed = Boolean(
  env.DELIVERY_MODE === 'production' &&
    env.PAYMENT_PRODUCTION_ENABLED &&
    env.PAYMENT_JOURNEY_MODE === 'manual' &&
    env.PAYMENT_FOLLOW_UP_ENABLED &&
    env.PAYMENT_FOLLOW_UP_SEND_ENABLED &&
    env.MSG91_SEND_ENABLED,
);

export const isPaymentFollowUpSchedulerConfigured = Boolean(
  isPaymentManualProductionAllowed ||
  (isPaymentFollowUpRuntimeAllowed &&
    env.DELIVERY_MODE === 'test' &&
    env.PAYMENT_FOLLOW_UP_ENABLED &&
    env.PAYMENT_RECEIVABLE_SOURCE === 'test_fixture' &&
    (env.PAYMENT_JOURNEY_MODE === 'manual' || (paymentTestRecipients.size > 0 &&
    (env.PAYMENT_SIMULATION_AUTO_FOLLOW_UP || isPaymentFollowUpTestConfigured)))),
);
