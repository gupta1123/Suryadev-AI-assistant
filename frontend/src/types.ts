export type AdminUser = {
  id: 'local-admin';
  username: string;
  displayName: 'Administrator';
  role: 'admin';
};

export type DeliveryConfig = {
  invoiceSource: 'fixture' | 'sap';
  deliveryMode: 'test' | 'production';
  supabaseServiceConfigured: boolean;
  msg91Configured: boolean;
  sendEnabled: boolean;
  marketingCopy?: { enabled: boolean; recipient: string };
  msg91WebhookConfigured: boolean;
  msg91StatusPollingEnabled: boolean;
  templateName: string;
  templateLanguage: string;
  billingDocumentTypes: Array<{
    type: 'F2' | 'S1' | 'CBRE' | 'G2' | 'L2';
    kind: 'invoice' | 'cancelled_invoice' | 'return_credit_memo' | 'credit_memo' | 'debit_memo';
    label: string;
    templateName: string;
  }>;
  testRecipients: string[];
  defaultTestRecipient: string;
  simulationReady: boolean;
  simulationBlockers: string[];
  sapConfigured: boolean;
  sapHost?: string;
  sapHostApproved?: boolean;
  sapPollingEnabled: boolean;
  sapPollingReady: boolean;
  sapPollIntervalMs: number;
  sapPollStartDate: string;
  sapAllowedCustomers: string[];
  tmtMaterialIds: string[];
  tmtMaterialPrefixes: string[];
  tmtMaterialGroups: string[];
};

export type BillingDocumentTemplateStatus = {
  type: 'F2' | 'S1' | 'CBRE' | 'G2' | 'L2';
  kind: 'invoice' | 'cancelled_invoice' | 'return_credit_memo' | 'credit_memo' | 'debit_memo';
  label: string;
  templateName: string;
  language: string;
  approved: boolean;
};

export type BillingDocumentTemplateReadiness = {
  templates: BillingDocumentTemplateStatus[];
  allApproved: boolean;
  checkedAt: string;
};

export type SapPollingStatus = {
  id: number;
  resource_type: string;
  cursor_value?: string | null;
  watermark_at?: string | null;
  last_started_at?: string | null;
  last_completed_at?: string | null;
  last_status: string;
  last_error?: string | null;
  records_processed: number;
} | null;

export type Fixture = {
  id: string;
  label: string;
  billingDocument: string;
  billingDocumentType: string;
  customerName: string;
  amount: number;
  currency: string;
};

export type Validation = {
  code: string;
  label: string;
  passed: boolean;
  blocking: boolean;
};

export type InvoicePreview = {
  fixtureId: string;
  fixtureLabel: string;
  source: 'fixture';
  actualRecipient: string;
  maskedRecipient: string;
  sendAllowed: boolean;
  invoice: {
    billingDocument: string;
    billingDocumentType: string;
    billingDocumentDate: string;
    customerName: string;
    customerNumber: string;
    fixtureContact: string;
    currency: string;
    totalGrossAmount: number;
    itemCount: number;
    pdfFileName: string;
  };
  template: {
    name: string;
    language: string;
    variables: Record<string, string>;
  };
  validations: Validation[];
};

export type MessageAttempt = {
  id: number;
  attempt_number: number;
  status: string;
  provider_request_id?: string | null;
  response_status?: number | null;
  request_payload?: Record<string, unknown> | null;
  response_payload?: Record<string, unknown> | null;
  error_code?: string | null;
  error_message?: string | null;
  is_retryable?: boolean | null;
  started_at: string;
  finished_at?: string | null;
};

export type DeliveryMessage = {
  id: number;
  direction: string;
  channel: string;
  purpose: string;
  subject?: string | null;
  body?: string | null;
  provider_message_id?: string | null;
  provider_thread_id?: string | null;
  status: string;
  sent_at?: string | null;
  delivered_at?: string | null;
  read_at?: string | null;
  received_at?: string | null;
  failed_at?: string | null;
  failure_code?: string | null;
  failure_reason?: string | null;
  metadata?: Record<string, unknown>;
  created_at: string;
  updated_at: string;
  message_attempts?: MessageAttempt[];
};

export type CustomerSummary = {
  id?: number;
  sap_business_partner_id?: string | null;
  sap_customer_number?: string | null;
  display_name?: string;
  legal_name?: string | null;
  language_code?: string | null;
  country_code?: string | null;
  default_currency?: string | null;
  is_active?: boolean;
  last_synced_at?: string;
  created_at?: string;
  updated_at?: string;
};

export type InvoiceSummary = {
  id?: number;
  sap_billing_document?: string;
  billing_document_type?: string;
  billing_document_category?: string | null;
  billing_document_date?: string;
  creation_datetime?: string | null;
  sales_organization?: string | null;
  distribution_channel?: string | null;
  division?: string | null;
  transaction_currency?: string;
  total_net_amount?: number;
  total_tax_amount?: number;
  total_gross_amount?: number;
  accounting_posting_status?: string | null;
  overall_billing_status?: string | null;
  is_cancelled?: boolean;
  source_version?: number;
  eligibility_status?: string;
  eligibility_reason?: string | null;
  last_synced_at?: string;
  created_at?: string;
  updated_at?: string;
};

export type DeliveryJob = {
  id: number;
  customer_id?: number;
  status: string;
  channel?: string;
  source_version?: number;
  attempt_count: number;
  max_attempts: number;
  approval_status?: string;
  scheduled_at: string;
  available_at?: string;
  completed_at?: string | null;
  created_at?: string;
  updated_at?: string;
  last_error?: string | null;
  idempotency_key?: string;
  metadata?: {
    masked_recipient?: string;
    source?: string;
    fixture_id?: string;
    billing_document_type?: string;
    billing_document_kind?: string;
    template_name?: string;
  };
  customers?: CustomerSummary | CustomerSummary[];
  invoices?: InvoiceSummary | InvoiceSummary[];
  messages?: DeliveryMessage | DeliveryMessage[];
};

export type DeliveryJobDetail = Omit<DeliveryJob, 'messages'> & {
  marketing_copy?: MarketingCopyInfo;
  payment_case_id?: number | null;
  messages?: DeliveryMessage[];
  agent_run?: {
    id: number;
    agent_type: string;
    trigger_type: string;
    status: string;
    started_at: string;
    finished_at?: string | null;
    records_examined: number;
    records_succeeded: number;
    records_failed: number;
    error_summary?: string | null;
    metadata?: Record<string, unknown>;
  } | null;
  customer_contacts?: {
    id: number;
    channel: string;
    label?: string | null;
    is_primary: boolean;
    is_verified: boolean;
    is_whatsapp_capable?: boolean | null;
    consent_status: string;
    do_not_contact: boolean;
    is_active: boolean;
    validation_error?: string | null;
    created_at: string;
    updated_at: string;
  };
  communication_templates?: {
    id: number;
    code: string;
    purpose: string;
    channel: string;
    locale: string;
    name: string;
    body_template: string;
    provider_template_id?: string | null;
    version: number;
    status: string;
    required_variables: string[];
    created_at: string;
    updated_at: string;
  };
  invoice_items?: Array<{
    id: number;
    sap_item_number: string;
    product_id?: string | null;
    description?: string | null;
    quantity?: number | null;
    quantity_unit?: string | null;
    net_amount?: number | null;
    tax_amount?: number | null;
    currency?: string | null;
  }>;
  invoice_documents?: Array<{
    id: number;
    document_type: string;
    source_version: number;
    storage_bucket: string;
    storage_path: string;
    file_name?: string | null;
    mime_type: string;
    size_bytes?: number | null;
    is_current: boolean;
    created_at: string;
    preview_url?: string | null;
    download_url?: string | null;
  }>;
};

export type SimulationResult = {
  jobId: number;
  duplicate: boolean;
  status: string;
  billingDocument: string;
  billingDocumentType: 'F2' | 'S1' | 'CBRE' | 'G2' | 'L2';
  customerName: string;
  amount: number;
  currency: string;
  maskedRecipient: string;
  pdfFileName: string;
};

export type HelpRequestStatus = 'open' | 'in_progress' | 'resolved';

export type HelpRequest = {
  id: number;
  status: HelpRequestStatus;
  requestedAt: string;
  resolvedAt: string | null;
  customer: {
    id: number;
    name: string;
    sapCustomerNumber: string | null;
  } | null;
  invoice: {
    id: number;
    billingDocument: string;
    billingDocumentDate: string;
    currency: string;
    totalGrossAmount: number | null;
  } | null;
  communicationJobId: number | null;
  inboundMessageId: number | null;
  buttonText: string;
};

export type CursorPage<T> = {
  items: T[];
  nextCursor: number | null;
};

export type OffsetPage<T> = {
  items: T[];
  page: number;
  pageSize: number;
  total: number;
  pageCount: number;
};

export type HelpRequestPage = CursorPage<HelpRequest> & {
  counts: Record<'all' | HelpRequestStatus, number>;
};

export type PaymentFollowUpConfig = {
  manualJourneys: boolean;
  dueDays: number;
  enabled: boolean;
  sendEnabled: boolean;
  controlledTest: boolean;
  configured: boolean;
  invoiceSource: 'sap';
  receivableSource: 'test_fixture' | 'sap' | 'user_confirmed';
  testCustomer: string;
  testInvoice: string;
  maskedRecipient: string;
  templateName: string;
  firstReminderDelaySeconds: number;
  repeatReminderDelaySeconds: number;
  maximumTestReminders: number;
  reminderSettingsSource: 'saved' | 'server_default';
  reminderSettingsUpdatedAt: string | null;
  deploymentAllowed: boolean;
};

export type ReminderSettings = {
  dueDays: number;
  firstReminderDelaySeconds: number;
  repeatReminderDelaySeconds: number;
  maximumReminders: number;
  source: 'saved' | 'server_default';
  updatedAt: string | null;
};

export type HelpRequestAlertSettings = {
  recipient: string;
  formattedRecipient: string;
  source: 'saved' | 'server_default';
  updatedAt: string | null;
};

export type PaymentTestPreview = {
  mode: 'controlled_test';
  invoiceSource: 'sap';
  receivableSource: 'test_fixture';
  invoice: {
    billingDocument: string;
    billingDocumentDate: string;
    customerName: string;
    customerNumber: string;
    currency: string;
    totalGrossAmount: number;
    accountingPostingStatus?: string;
  };
  receivable: {
    source: 'test_fixture';
    originalAmount: number;
    outstandingAmount: number;
    paidAmount: number;
    currency: string;
    dueDate: string;
    paymentStatus: string;
    agingBucket: string;
    daysOverdue: number;
  };
  maskedRecipient: string;
  template: {
    name: string;
    language: string;
    approved: boolean;
    message: string;
  };
  validations: Validation[];
  sendAllowed: boolean;
  disclosure: string;
};

export type PaymentReminderMessage = {
  id: number;
  status: string;
  body?: string | null;
  provider_message_id?: string | null;
  sent_at?: string | null;
  delivered_at?: string | null;
  read_at?: string | null;
  failed_at?: string | null;
  failure_reason?: string | null;
  message_attempts?: MessageAttempt[];
};

export type PaymentReminderJob = {
  marketing_copy?: MarketingCopyInfo;
  metadata?: { outstanding_amount?: number | string } & Record<string, unknown>;
  id: number;
  status: string;
  attempt_count: number;
  max_attempts?: number;
  last_error?: string | null;
  completed_at?: string | null;
  created_at: string;
  messages?: PaymentReminderMessage | PaymentReminderMessage[];
};

export type PaymentFollowUpCase = {
  id: number;
  invoice_id: number;
  status: string;
  next_action_at?: string | null;
  last_reminder_at?: string | null;
  resolved_at?: string | null;
  reminder_count?: number;
  reminder_limit?: number;
  created_at: string;
  updated_at: string;
  customer: {
    id: number;
    sap_customer_number: string;
    display_name: string;
  } | null;
  invoice: {
    id: number;
    sap_billing_document: string;
    billing_document_date: string;
    transaction_currency: string;
    total_gross_amount: number;
  } | null;
  receivable: {
    invoice_id: number;
    original_amount: number;
    outstanding_amount: number;
    paid_amount: number;
    currency: string;
    due_date: string;
    payment_status: string;
    aging_bucket: string;
    days_overdue: number;
    last_synced_at: string;
    raw_data?: {
      manual_payment_journey?: boolean;
      source?: string;
      confirmed_by?: string;
      confirmed_at?: string;
      journey_settings?: ReminderSettings;
      sap_clearing_baseline?: string;
      journey_hold?: { reason: 'partly_paid_in_sap' | 'stopped_by_user'; at: string; by?: string | null };
      /** Set while a running journey cannot send: the customer is off, or SAP has unmatched money. */
      reminder_wait?: { note: string; at: string };
      due_date_source?: string;
      payment_confirmation?: {
        source: string;
        marked_by?: string | null;
        confirmed_at: string;
        outstanding_before?: number;
        payment_date?: string;
        payment_method?: 'bank_transfer' | 'upi' | 'cheque' | 'cash' | 'card' | 'other';
        reference_number?: string;
        notes?: string;
      };
    };
  } | null;
  latestJob: PaymentReminderJob | null;
  jobs?: PaymentReminderJob[];
  restartable?: boolean;
  whatsappNumber?: string | null;
};

export type EligiblePaymentInvoice = {
  invoiceNumber: string; customerNumber: string; customerName: string;
  invoiceDate: string; dueDate: string; amount: number; invoiceAmount: number; currency: string;
  payment: PaymentState; paymentTerms: string | null; createdAt: string | null; recipient: string;
  /** Why SAP's accounts say no reminder should go now. */
  hold: string | null;
  remindersOn: boolean;
  /** False when SAP has it but this app never delivered it on WhatsApp (shown held). */
  delivered?: boolean;
  /** False for customers whose messaging is off: listed for information only. */
  messagingOn?: boolean;
};

export type PaymentState = 'not_paid' | 'partly_paid' | 'paid' | 'cancelled' | 'unknown' | 'unavailable';

export type AutoReminderState = { enabled: boolean; goLiveDate: string | null; customers: string[]; serverCanSend: boolean; updatedAt?: string | null };

export type AutoPreview = {
  masterOn: boolean; goLiveDate: string | null; alreadyAutomatic: boolean; serverCanSend: boolean; toLast4: string | null;
  timing: { firstDelaySeconds: number; repeatDelaySeconds: number; maximum: number };
  wouldStart: Array<{ invoiceNumber: string; invoiceDate: string; dueDate: string; amount: number; currency: string }>;
  skipped: Array<{ invoiceNumber: string; invoiceDate: string; amount: number; currency: string; reason: string }>;
};

export type EligibleManagers = { enabled: boolean; last4: string[]; numbers: string[]; reason: string | null };

export type ActivationInvoice = { invoiceNumber: string; amount: number; invoiceDate: string; dueDate: string };
export type ActivationPreview = {
  customerNumber: string; customerName: string; toLast4: string | null; holdReason: string | null;
  toSend: ActivationInvoice[]; alreadySent: ActivationInvoice[];
  statement: { messages: number; invoices: number; totalDue: string };
};

export type CombinedPreview = {
  customerNumber: string;
  customerName: string;
  holdReason: string | null;
  excluded: boolean;
  remindersOn: boolean;
  unmatched: number;
  included: number;
  notIncluded: number;
  totalDue: string;
  messages: Array<{ part: number; of: number; templateName: string; lines: string[]; text: string }>;
};

export type CombinedSettings = {
  enabled: boolean;
  holdUnmatched: boolean;
  managerCopy: boolean;
  /** Invoices owing less than this many rupees are never reminded. 0 means no minimum. */
  minimumAmount: number;
  excludedCustomers: string[];
  /** Why the server switched sending off by itself, or null. */
  stoppedReason: string | null;
  serverCanSend: boolean;
  managerCopyAvailable: boolean;
  customersOn: number;
};

export type ReminderAlarm = {
  warnings: string[];
  lateCount: number;
  late: Array<{ invoiceNumber: string; dueSince: string; reason: string }>;
  notReminded: Array<{ customerNumber: string; reason: string }>;
};

export type CombinedSends = {
  customers: number;
  accepted: number;
  failed: number;
  unknown: number;
  notSent: number;
  problems: Array<{ customerNumber: string; status: string; detail: string }>;
};

export type EligibleInvoiceDetails = {
  invoiceNumber: string; customerName: string; customerNumber: string;
  invoiceDate: string; createdAt: string | null; amount: number; owed: number | null; currency: string;
  dueDate: string | null; daysPastDue: number | null; hold: string | null; remindersOn: boolean;
  payment: { state: PaymentState; label: string; clearingStatus: string | null; paymentTerms: string | null };
  delivery: { delivered: boolean; status: string | null; sentAt: string | null; deliveredAt: string | null; readAt: string | null; toLast4: string | null; to: string | null; attempts: number };
  items: Array<{ number: string; productId: string; description: string | null; quantity: number | null; unit: string | null; amount: number | null; batches: string[]; enabled: boolean }>;
  reminders: { firstDelaySeconds: number; repeatDelaySeconds: number; maximum: number; toLast4: string | null; to: string | null };
  checks: Array<{ key: string; label: string; state: 'pass' | 'fail' | 'warn' | 'unknown'; detail: string }>;
};

export type MarketingCopyInfo = {
  enabled: boolean;
  recipient: string;
  copies: {
    id: number;
    recipient: string;
    status: 'pending' | 'processing' | 'accepted' | 'failed' | 'unknown';
    attempt_count: number;
    accepted_at: string | null;
    last_error: string | null;
    created_at: string;
  }[];
};

export type PaymentTestRunResult = {
  caseId: number;
  jobId: number | null;
  duplicate: boolean;
  status: string;
  invoice: string;
  customer: string;
  outstandingAmount: number;
  currency: string;
  dueDate: string;
  maskedRecipient: string;
};

export type AppRoute =
  | { page: 'marketingManager' }
  | { page: 'marketingManagerDetail'; copyId: number }
  | { page: 'overview' }
  | { page: 'inbox' }
  | { page: 'deliveries' }
  | { page: 'delivery'; jobId: number }
  | { page: 'customers' }
  | { page: 'customer'; customerId: number }
  | { page: 'paymentFollowUps' }
  | { page: 'paymentDemo' }
  | { page: 'paymentDemoInvoice'; invoiceNumber: string }
  | { page: 'paymentFollowUp'; caseId: number }
  | { page: 'discounts' }
  | { page: 'interest' }
  | { page: 'settings' };

export type CustomerContact = {
  id: number;
  channel: string;
  label: string | null;
  phone: string;
  isPrimary: boolean;
  isVerified: boolean;
  isWhatsappCapable: boolean | null;
  consentStatus: string;
  doNotContact: boolean;
  isActive: boolean;
  validationError: string | null;
};

export type CustomerSummaryRow = {
  id: number;
  sapCustomerNumber: string | null;
  name: string;
  legalName: string | null;
  isActive: boolean;
  whatsapp: CustomerContact | null;
  documentsSent: number;
  failedDocuments: number;
  lastDocumentAt: string | null;
  amountDue: number;
  overdueAmount: number;
  currency: string;
};

export type CustomerDetail = {
  id: number;
  sapCustomerNumber: string | null;
  sapBusinessPartnerId: string | null;
  name: string;
  legalName: string | null;
  languageCode: string | null;
  countryCode: string | null;
  isActive: boolean;
  lastSyncedAt: string | null;
  contacts: CustomerContact[];
  documents: Array<{
    jobId: number;
    document: string | null;
    type: string | null;
    documentDate: string | null;
    amount: number | null;
    currency: string;
    status: string;
    sentAt: string | null;
    createdAt: string | null;
    failureReason: string | null;
  }>;
  payments: Array<{
    caseId: number | null;
    invoice: string;
    invoiceDate: string | null;
    currency: string;
    originalAmount: number;
    outstandingAmount: number;
    dueDate: string | null;
    daysOverdue: number;
    agingBucket: string | null;
    paymentStatus: string | null;
    nextReminderAt: string | null;
    resolved: boolean;
  }>;
};

export function relationOne<T>(value: T | T[] | undefined): T | undefined {
  return Array.isArray(value) ? value[0] : value;
}

export type MessagingSetting = {
  sapCustomerNumber: string;
  enabled: boolean;
  approvedPhone: string | null;
  enabledAt: string | null;
  managerName: string | null;
  managerPhone: string | null;
  managerSource: 'manual' | 'sap';
  updatedBy: string | null;
  updatedAt: string | null;
};

export type MessagingCustomer = {
  customerNumber: string;
  name: string | null;
  livePhone: string | null;
  insideCeiling: boolean;
  status: 'locked' | 'not_enabled' | 'enabled' | 'phone_changed';
  setting: MessagingSetting | null;
  managerPhoneApproved: boolean;
  managerCopy?: { source: 'manual' | 'sap'; recipient: string | null; recipients?: string[]; skippedAreas?: number; allowed: boolean; reason: string | null };
};

export type InternalRecipientRow = {
  phone: string;
  label: string | null;
  allowSimulator: boolean;
  allowPaymentReminders: boolean;
  paymentCeiling: boolean;
  alsoCustomerPhone: boolean;
  updatedAt: string | null;
};

export type MessagingOverview = {
  approvalMode?: 'server_list' | 'dashboard';
  dashboardApprovalReady?: boolean;
  approvalBlocker?: string | null;
  documentCutoff?: string;
  deliveryMode: 'test' | 'production';
  sapHost: string;
  sapHostApproved: boolean;
  directoryError: string | null;
  customers: MessagingCustomer[];
  internalRecipients: InternalRecipientRow[];
  managerCeilingSize: number;
};

export type EligibilityResult = {
  customerNumber: string;
  checks: Array<{ label: string; passed: boolean; detail: string | null }>;
};

export type CustomerApprovalPreview = {
  customerNumber: string; name: string; phone: string | null; canEnable: boolean;
  documentCutoff: string; managerRecipient: string | null; managerRecipients?: string[]; managerReason: string | null; blocker: string | null;
  sharedPhoneCustomers: Array<{ customerNumber: string; name: string }>;
};

export type SapMasterDirectoryItem = {
  customerNumber: string;
  name: string;
  primaryPhone: string | null;
  phones: { number: string; isDefault: boolean }[];
  salesAssignments: Array<{
    salesOrganization: string;
    distributionChannel: string;
    division: string;
    salesGroup: string;
    salesOffice: string;
    marketingManagerPhone: string | null;
    managerStatus: 'mapped' | 'missing' | 'unavailable' | 'conflicting';
  }>;
};

export type SapMasterDirectory = {
  source: 'sap';
  checkedAt: string;
  managerMappingAvailable: boolean;
  items: SapMasterDirectoryItem[];
};

export type PaymentDemoRun = {
  enabled: boolean;
  recipient: string;
  nextAt: string | null;
  sentCount: number;
  enabledAt: string;
  stopped: { reason: 'manual' | 'paid' | 'cancelled'; at: string; by: string | null } | null;
  log: Array<{ at: string; kind: 'sent' | 'failed' | 'unknown' | 'held' | 'started' | 'stopped'; detail: string; amount?: number }>;
};

export type PaymentDemoInvoice = {
  invoiceNumber: string;
  invoiceDate: string | null;
  customerNumber: string | null;
  customerName: string | null;
  amount: number | null;
  payment: 'not_paid' | 'partly_paid' | 'paid' | 'cancelled' | 'unknown';
  action: 'send' | 'wait' | 'stop';
  note: string;
  owed: number | null;
  dueDate: string | null;
  paymentTerms: string | null;
  /** Days from the invoice date to the due date. Null when SAP gives no due date. */
  termDays: number | null;
  unlinkedCredit: number;
  /** The customer's number in test SAP, which is where reminders go. */
  recipient: string | null;
  recipientProblem: string | null;
  run: PaymentDemoRun | null;
};

export type PaymentDemoOverview = {
  ready: boolean;
  problems: string[];
  sapError: string | null;
  intervalMinutes: number;
  /** Invoices left off because they are not in SAP's accounts yet. */
  notPosted: number;
  settings: {
    startDate: string;
    startDateChosen: boolean;
    defaultStartDate: string;
    earliestStartDate: string;
    today: string;
  };
  invoices: PaymentDemoInvoice[];
};

export type SapUnpaidInvoice = {
  invoiceNumber: string; customerNumber: string; customerName: string;
  invoiceDate: string | null; dueDate: string | null; invoiceAmount: number;
  /** Still to pay. */
  amount: number; status: 'not_paid' | 'partly_paid'; daysLate: number;
  /** What the customer owes overall once payments and credits are netted (negative = in credit). */
  customerNet: number;
  /** Customer payments received but not yet matched to any invoice. */
  customerUnmatched: number;
};
export type SapUnpaidResult = { since: string; checkedAt: string; invoices: SapUnpaidInvoice[] };

/** A customer's discount and interest settings. Each is null when not set; they are set separately. */
export type TermsRuleValues = { discountPercent: number | null; interestPercent: number | null; graceDays: number | null };

export type TermsStatus = 'paid_on_time' | 'paid_late' | 'part_paid' | 'not_due' | 'overdue' | 'settled_other' | 'no_due_date';

/** One invoice with what was paid and when, and the discount or interest its customer's rule gives (null when no rule is set). */
export type TermsInvoice = {
  invoiceNumber: string; customerNumber: string; customerName: string;
  invoiceDate: string | null; dueDate: string | null;
  invoiceAmount: number; paidAmount: number; outstanding: number; lastPaymentDate: string | null;
  status: TermsStatus; paidOnTime: number; paidLate: number; lateDays: number; daysOverdue: number;
  review: string | null; paymentTerms: string;
  discountSet: boolean; interestSet: boolean; rule: TermsRuleValues | null;
  discount: { amount: number; working: string; stillPossible: number } | null;
  interest: { charged: number; chargedWorking: string; estimate: number; estimateWorking: string } | null;
};

export type TermsList = { ready: boolean; checkedAt: string | null; today: string; days: number; rows: TermsInvoice[] };

export type TermsCustomer = { customerNumber: string; name: string; rule: TermsRuleValues | null };
