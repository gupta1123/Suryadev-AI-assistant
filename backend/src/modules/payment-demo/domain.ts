// Rules for the "Test demo" screen: payment reminders for invoices that live in the SAP TEST system.
// Pure functions only. Nothing here reads settings, calls SAP or sends messages.

export const DEMO_INTERVAL_MS = 15 * 60_000;
/** How often SAP is asked whether a running invoice has been paid or cancelled, between messages. */
export const DEMO_WATCH_MS = 60_000;
export const DEMO_LOG_LIMIT = 40;
/** A send still marked "in progress" after this long was interrupted (for example by a server restart). */
export const DEMO_CLAIM_STALE_MS = 5 * 60_000;

export type DemoHeader = {
  billingDocument: string;
  billingDocumentDate: string;
  gross: number;
  currency: string;
  /** SAP InvoiceClearingStatus: A not paid, B partly paid, C fully paid, blank not reported. */
  clearing: string;
  cancelled: boolean;
  soldToParty: string;
  payerParty: string;
  companyCode: string;
  fiscalYear: string;
  accountingDocument: string;
  billingDocumentType: string;
  /** SAP payment-terms code, for example Z001. Empty when SAP has none. */
  paymentTerms: string;
  /** The day the document was created in SAP (yyyy-mm-dd). */
  creationDate: string;
};

export type DemoAccounting =
  | { ok: true; hasEntry: boolean; openAmount: number; dueDate: string | null; unlinkedCredit: number }
  | { ok: false; reason: string };

export type DemoPayment = 'not_paid' | 'partly_paid' | 'paid' | 'cancelled' | 'unknown';

export type DemoVerdict =
  /** Reminders must end for good. */
  | { action: 'stop'; reason: 'paid' | 'cancelled'; payment: DemoPayment; note: string }
  /** Nothing is sent this time, but reminders stay switched on. */
  | { action: 'wait'; payment: DemoPayment; note: string; amount?: number }
  | { action: 'send'; payment: 'not_paid' | 'partly_paid'; amount: number; note: string };

const rupees = (value: number) => `₹${new Intl.NumberFormat('en-IN', { maximumFractionDigits: 2 }).format(value)}`;

/** The two answers SAP's invoice header gives on its own: cancelled, or fully paid. */
export function headerStop(header: DemoHeader): Extract<DemoVerdict, { action: 'stop' }> | null {
  // Cancelled is checked first: a cancelled invoice has nothing open, so it would otherwise look paid.
  if (header.cancelled) return { action: 'stop', reason: 'cancelled', payment: 'cancelled', note: 'Cancelled in SAP' };
  if (header.clearing === 'C') return { action: 'stop', reason: 'paid', payment: 'paid', note: 'Fully paid in SAP' };
  return null;
}

/**
 * Decides what to do for one invoice right now.
 * `unlinkedBaseline` is the money already received but not linked to any invoice when reminders were
 * switched on; only money that arrives after that holds a reminder back.
 */
export function judge(header: DemoHeader | null, accounting: DemoAccounting, unlinkedBaseline?: number): DemoVerdict {
  if (!header) return { action: 'wait', payment: 'unknown', note: 'Invoice not found in test SAP' };
  const stop = headerStop(header);
  if (stop) return stop;
  if (header.clearing !== 'A' && header.clearing !== 'B') {
    return { action: 'wait', payment: 'unknown', note: 'SAP does not report a payment status for this invoice' };
  }
  const reported: DemoPayment = header.clearing === 'B' ? 'partly_paid' : 'not_paid';
  if (header.currency !== 'INR') return { action: 'wait', payment: reported, note: `Currency ${header.currency} is not supported` };
  if (!accounting.ok) return { action: 'wait', payment: reported, note: `The amount owed could not be read: ${accounting.reason}` };
  if (!accounting.hasEntry) return { action: 'wait', payment: reported, note: 'SAP has no accounting entry for this invoice' };
  const open = Math.round(accounting.openAmount * 100) / 100;
  if (open <= 0.5) return { action: 'stop', reason: 'paid', payment: 'paid', note: 'Nothing is left to pay in SAP' };
  if (open > header.gross + 1) {
    return { action: 'wait', payment: reported, note: `SAP shows ${rupees(open)} owed, which is more than the invoice` };
  }
  const partly = open < header.gross - 0.5;
  if (!partly && header.clearing === 'B') {
    return { action: 'wait', payment: 'partly_paid', note: 'SAP says partly paid, but the amount received could not be matched' };
  }
  const payment = partly ? 'partly_paid' : 'not_paid';
  // The customer may already have paid: never chase them while their unmatched money covers what is owed.
  if (accounting.unlinkedCredit >= open - 0.5) {
    return {
      action: 'wait', payment, amount: open,
      note: `${rupees(accounting.unlinkedCredit)} received from this customer is not yet matched to a bill. Match it in SAP before reminding`,
    };
  }
  if (unlinkedBaseline !== undefined && accounting.unlinkedCredit > unlinkedBaseline + 0.5) {
    return {
      action: 'wait', payment, amount: open,
      note: `${rupees(accounting.unlinkedCredit - unlinkedBaseline)} was received from this customer but is not linked to an invoice`,
    };
  }
  return { action: 'send', payment, amount: open, note: partly ? `Balance ${rupees(open)} of ${rupees(header.gross)}` : 'Full amount owed' };
}

export type DemoLogEntry = {
  at: string;
  kind: 'sent' | 'failed' | 'unknown' | 'held' | 'started' | 'stopped';
  detail: string;
  amount?: number;
  requestId?: string;
};

export type DemoRun = {
  enabled: boolean;
  recipient: string;
  customerNumber: string;
  enabledAt: string;
  enabledBy: string | null;
  nextAt: string | null;
  sentCount: number;
  unlinkedBaseline: number;
  stopped: { reason: 'manual' | 'paid' | 'cancelled'; at: string; by: string | null } | null;
  claim: { id: string; at: string } | null;
  log: DemoLogEntry[];
};

export type DemoState = Record<string, DemoRun>;

const record = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value);
const text = (value: unknown) => (typeof value === 'string' ? value : '');

/** Reads stored state defensively: anything unclear counts as switched off. */
export function parseDemoState(stored: unknown): DemoState {
  const state: DemoState = {};
  if (!record(stored)) return state;
  for (const [invoice, value] of Object.entries(stored)) {
    if (!/^[A-Za-z0-9]{1,20}$/.test(invoice) || !record(value)) continue;
    const stopped = record(value.stopped) && ['manual', 'paid', 'cancelled'].includes(text(value.stopped.reason))
      ? { reason: value.stopped.reason as 'manual' | 'paid' | 'cancelled', at: text(value.stopped.at), by: text(value.stopped.by) || null }
      : null;
    const claim = record(value.claim) && text(value.claim.id) ? { id: text(value.claim.id), at: text(value.claim.at) } : null;
    state[invoice] = {
      enabled: value.enabled === true && !stopped,
      recipient: text(value.recipient),
      customerNumber: text(value.customerNumber),
      enabledAt: text(value.enabledAt),
      enabledBy: text(value.enabledBy) || null,
      nextAt: text(value.nextAt) || null,
      sentCount: Number.isFinite(Number(value.sentCount)) ? Number(value.sentCount) : 0,
      unlinkedBaseline: Number.isFinite(Number(value.unlinkedBaseline)) ? Number(value.unlinkedBaseline) : 0,
      stopped,
      claim,
      log: Array.isArray(value.log) ? (value.log.filter(record) as unknown as DemoLogEntry[]).slice(-DEMO_LOG_LIMIT) : [],
    };
  }
  return state;
}

export function withLog(run: DemoRun, entry: DemoLogEntry): DemoRun {
  const last = run.log.at(-1);
  // A hold that repeats for the same reason is shown once, with the latest time.
  const log = entry.kind === 'held' && last?.kind === 'held' && last.detail === entry.detail ? run.log.slice(0, -1) : run.log;
  return { ...run, log: [...log, entry].slice(-DEMO_LOG_LIMIT) };
}

export function stoppedRun(run: DemoRun, reason: 'manual' | 'paid' | 'cancelled', at: string, by: string | null, detail: string): DemoRun {
  return withLog({ ...run, enabled: false, nextAt: null, claim: null, stopped: { reason, at, by } }, { at, kind: 'stopped', detail });
}

/** What the person using the screen can choose. Empty means "use the server's default". */
export type DemoSettings = { startDate: string | null; maxListed: number | null };
export const DEMO_EARLIEST_START = '2025-01-01';
export const DEMO_LIMIT_RANGE = { min: 5, max: 50 } as const;

export function parseDemoSettings(stored: unknown): DemoSettings {
  const value = typeof stored === 'object' && stored !== null ? stored as Record<string, unknown> : {};
  const startDate = typeof value.startDate === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value.startDate) ? value.startDate : null;
  const max = Number(value.maxListed);
  const maxListed = Number.isInteger(max) && max >= DEMO_LIMIT_RANGE.min && max <= DEMO_LIMIT_RANGE.max ? max : null;
  return { startDate, maxListed };
}
