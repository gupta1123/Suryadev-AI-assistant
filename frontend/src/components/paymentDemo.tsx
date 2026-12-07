import { RotateCcw, Save, Send } from 'lucide-react';
import { useCallback, useEffect, useRef, useState } from 'react';
import { apiRequest } from '../lib/api';
import { formatCurrency, formatDate, formatDateTime, toMessage } from '../lib/format';
import type { PaymentDemoInvoice, PaymentDemoOverview } from '../types';
import { Modal } from './Modal';
import { ReminderText } from './ReminderText';
import { SidePanel } from './SidePanel';

const REFRESH_MS = 15_000;

/** Everything the test demo list and detail pages share: the data, a ticking clock and the two actions. */
export function usePaymentDemo() {
  const [data, setData] = useState<PaymentDemoOverview | null>(null);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState('');
  const [actionError, setActionError] = useState('');
  const [busy, setBusy] = useState('');
  const [confirming, setConfirming] = useState<PaymentDemoInvoice | null>(null);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [now, setNow] = useState(() => Date.now());
  const inFlight = useRef(false);

  const load = useCallback(async (visible = false) => {
    if (inFlight.current) return;
    inFlight.current = true;
    if (visible) setRefreshing(true);
    try {
      setData(await apiRequest<PaymentDemoOverview>('/payment-demo'));
      setError('');
    } catch (problem) {
      setError(toMessage(problem));
    } finally {
      inFlight.current = false;
      setLoading(false);
      setRefreshing(false);
    }
  }, []);

  useEffect(() => {
    void load();
    const refresh = window.setInterval(() => { if (!document.hidden) void load(); }, REFRESH_MS);
    const clock = window.setInterval(() => setNow(Date.now()), 1000);
    return () => { window.clearInterval(refresh); window.clearInterval(clock); };
  }, [load]);

  async function act(key: string, path: string) {
    setBusy(key);
    setActionError('');
    try {
      await apiRequest(path, { method: 'POST' });
    } catch (problem) {
      setActionError(toMessage(problem));
    } finally {
      setBusy('');
      setConfirming(null);
      inFlight.current = false;
      await load();
    }
  }

  return {
    data, loading, refreshing, error, actionError, busy, confirming, now,
    reload: () => void load(true),
    settingsOpen,
    openSettings: () => setSettingsOpen(true),
    closeSettings: () => setSettingsOpen(false),
    /** Saves the two choices (null puts one back to its default) and shows the new list straight away. */
    async saveSettings(startDate: string | null, maxListed: number | null) {
      setBusy('settings');
      setActionError('');
      try {
        setData(await apiRequest<PaymentDemoOverview>('/payment-demo/settings', { method: 'PUT', body: JSON.stringify({ startDate, maxListed }) }));
        setSettingsOpen(false);
      } catch (problem) {
        setActionError(toMessage(problem));
      } finally {
        setBusy('');
      }
    },
    askToSwitchOn: setConfirming,
    cancelSwitchOn: () => setConfirming(null),
    switchOn: (invoice: string) => void act(invoice, `/payment-demo/${invoice}/enable`),
    stop: (invoice: string) => void act(invoice, `/payment-demo/${invoice}/stop`),
    stopAll: () => void act('all', '/payment-demo/stop-all'),
  };
}

export type PaymentDemo = ReturnType<typeof usePaymentDemo>;

export function countdown(nextAt: string | null | undefined, now: number): string {
  if (!nextAt) return '—';
  const seconds = Math.round((Date.parse(nextAt) - now) / 1000);
  if (seconds <= 0) return 'due now';
  return `in ${Math.floor(seconds / 60)}m ${String(seconds % 60).padStart(2, '0')}s`;
}

export function indiaDay(date: Date): string {
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata', year: 'numeric', month: '2-digit', day: '2-digit' }).format(date);
}

/** Whole days since the due date, by the calendar in India. Negative means it is still ahead. */
export function daysPastDue(dueDate: string | null, now: number): number | null {
  if (!dueDate) return null;
  return Math.round((Date.parse(`${indiaDay(new Date(now))}T00:00:00Z`) - Date.parse(`${dueDate}T00:00:00Z`)) / 86_400_000);
}

/** Only names the client has confirmed. Every other code is described by its days. */
const CONFIRMED_TERM_NAMES: Record<string, string> = { Z001: 'Advance' };

export function termLabel(item: PaymentDemoInvoice): string {
  const code = item.paymentTerms;
  if (!code) return 'Not set';
  const name = CONFIRMED_TERM_NAMES[code];
  if (name) return name;
  if (item.termDays === null) return `${code} · days not known`;
  if (item.termDays <= 0) return `Same day (${code})`;
  return `${item.termDays} ${item.termDays === 1 ? 'day' : 'days'} (${code})`;
}

/** A second line for the term: the code behind a name, or what a named term means in days. */
export function termDetail(item: PaymentDemoInvoice): string {
  if (!item.paymentTerms || !CONFIRMED_TERM_NAMES[item.paymentTerms]) return 'Payment terms in SAP';
  return item.termDays === 0 ? `${item.paymentTerms} · due same day` : item.paymentTerms;
}

export type DueGroup = 'overdue' | 'today' | 'later' | 'unknown' | 'closed';

export const DUE_GROUP_LABEL: Record<DueGroup, string> = {
  overdue: 'Overdue', today: 'Due today', later: 'Not yet due', unknown: 'No due date', closed: 'Paid or cancelled',
};

export function dueGroup(item: PaymentDemoInvoice, now: number): DueGroup {
  if (item.payment === 'paid' || item.payment === 'cancelled') return 'closed';
  const days = daysPastDue(item.dueDate, now);
  if (days === null) return 'unknown';
  return days > 0 ? 'overdue' : days === 0 ? 'today' : 'later';
}

export function latenessText(item: PaymentDemoInvoice, now: number): string {
  if (item.payment === 'paid') return 'Paid';
  if (item.payment === 'cancelled') return 'Cancelled';
  const days = daysPastDue(item.dueDate, now);
  if (days === null) return ' ';
  if (days === 0) return 'Due today';
  return days > 0 ? `${days} ${days === 1 ? 'day' : 'days'} late` : 'Not yet due';
}

/** The newest history entry, when reminders are on but the last message was not sent. */
export function heldReason(item: PaymentDemoInvoice): string | null {
  const latest = item.run?.log[0];
  return item.run?.enabled && latest?.kind === 'held' ? latest.detail : null;
}

export function lastSentAt(item: PaymentDemoInvoice): string | null {
  return item.run?.log.find((entry) => entry.kind === 'sent')?.at ?? null;
}

export function journeyLabel(item: PaymentDemoInvoice, now: number): { label: string; tone: 'live' | 'done' | 'paused' | 'paid'; detail: string } {
  const run = item.run;
  const count = run?.sentCount ?? 0;
  const sent = `${count} ${count === 1 ? 'reminder' : 'reminders'} sent`;
  const held = heldReason(item);
  if (held) return { label: 'Held back', tone: 'paused', detail: `${sent} · see details` };
  if (run?.enabled) return { label: 'In progress', tone: 'live', detail: `${sent} · next ${countdown(run.nextAt, now)}` };
  if (item.payment === 'paid') return { label: 'Paid', tone: 'paid', detail: run ? sent : 'No reminder needed' };
  if (item.payment === 'cancelled') return { label: 'Cancelled', tone: 'done', detail: run ? sent : 'Never reminded' };
  if (item.action === 'wait') {
    const covered = item.owed !== null && item.unlinkedCredit >= item.owed - 0.5;
    return { label: 'Held back', tone: 'paused', detail: covered ? 'Money not matched in SAP' : 'See details' };
  }
  if (run?.stopped) return { label: 'Stopped', tone: 'paused', detail: `${sent}${run.stopped.by ? ` · by ${run.stopped.by}` : ''}` };
  return { label: 'Not started', tone: 'done', detail: 'Reminders off' };
}

export function canSwitchOn(demo: PaymentDemo, item: PaymentDemoInvoice): boolean {
  return Boolean(demo.data?.ready && !item.run?.enabled && item.action === 'send' && item.recipient && demo.busy === '');
}

export function DemoNotices({ demo }: { demo: PaymentDemo }) {
  return (
    <>
      {demo.error && <div className="alert alert--error" role="alert">{demo.error}</div>}
      {demo.actionError && <div className="alert alert--error" role="alert">{demo.actionError}</div>}
      {demo.data && !demo.data.ready && <div className="alert alert--error">Not ready yet. {demo.data.problems.join(' ')}</div>}
      {demo.data?.sapError && <div className="alert alert--error">Test SAP could not be read: {demo.data.sapError}</div>}
    </>
  );
}

export function SwitchOnModal({ demo }: { demo: PaymentDemo }) {
  const item = demo.confirming;
  if (!item) return null;
  const every = demo.data?.intervalMinutes ?? 15;
  const sending = demo.busy === item.invoiceNumber;
  return (
    <Modal
      title="Switch on reminders?"
      description={`A real WhatsApp message goes out now, then every ${every} minutes, day and night, until you stop it or SAP shows the invoice as paid or cancelled.`}
      onClose={() => { if (!sending) demo.cancelSwitchOn(); }}
    >
      <dl className="pf-recap">
        <div><dt>Customer</dt><dd>{item.customerName ?? '—'}</dd></div>
        <div><dt>Invoice</dt><dd>{item.invoiceNumber}</dd></div>
        <div><dt>WhatsApp (from test SAP)</dt><dd>{item.recipient ?? '—'}</dd></div>
        <div><dt>Payment terms</dt><dd>{termLabel(item)}</dd></div>
        <div><dt>Due date</dt><dd>{formatDate(item.dueDate)} · {latenessText(item, demo.now)}</dd></div>
        <div className="pf-recap__key"><dt>Amount in the reminder</dt><dd>{formatCurrency(item.owed ?? 0)}</dd></div>
      </dl>
      <ReminderText customerName={item.customerName ?? undefined} amount={item.owed ?? 0} invoiceNumber={item.invoiceNumber} invoiceDate={item.invoiceDate} />
      {item.run?.stopped && <p className="muted-copy">Last switched off {formatDateTime(item.run.stopped.at)}.</p>}
      <div className="modal-footer">
        <button className="button button--secondary" type="button" disabled={sending} onClick={demo.cancelSwitchOn}>Cancel</button>
        <button className="button button--primary" type="button" disabled={demo.busy !== ''} onClick={() => demo.switchOn(item.invoiceNumber)}>
          <Send size={15} aria-hidden="true" /> {sending ? 'Sending…' : 'Switch on and send'}
        </button>
      </div>
    </Modal>
  );
}

/** The live Payment followups ignore invoices dated before this. */
const LIVE_REMINDER_START = '2026-10-20';

function dayLabel(day: string) {
  return formatDate(day);
}

/** Mounted only while open, so it always starts from the saved values. */
export function SettingsPanel({ demo }: { demo: PaymentDemo }) {
  if (!demo.data || !demo.settingsOpen) return null;
  return <SettingsForm demo={demo} current={demo.data.settings} />;
}

function SettingsForm({ demo, current }: { demo: PaymentDemo; current: PaymentDemoOverview['settings'] }) {
  const [start, setStart] = useState(current.startDate);
  const [limit, setLimit] = useState(String(current.maxListed));
  const saving = demo.busy === 'settings';
  const number = Number(limit);
  const limitOk = Number.isInteger(number) && number >= current.limitRange.min && number <= current.limitRange.max;
  const startOk = /^\d{4}-\d{2}-\d{2}$/.test(start) && start >= current.earliestStartDate && start <= current.today;
  const earlierThanLive = startOk && start < LIVE_REMINDER_START;
  const unchanged = start === current.startDate && number === current.maxListed;
  const shortcuts: Array<{ label: string; day: string }> = [
    { label: `Same as live reminders (${dayLabel(LIVE_REMINDER_START)})`, day: LIVE_REMINDER_START },
    { label: 'Start of 2026 (1 Jan)', day: '2026-01-01' },
    { label: `Default: last 14 days (${dayLabel(current.defaultStartDate)})`, day: current.defaultStartDate },
  ];
  return (
    <SidePanel
      title="Test demo settings"
      subtitle="Which test invoices appear on this screen"
      busy={saving}
      onClose={demo.closeSettings}
      footer={(
        <>
          <button className="button button--secondary" type="button" disabled={saving} onClick={() => demo.saveSettings(null, null)} title="Go back to the server's own choices">
            <RotateCcw size={14} aria-hidden="true" /> Reset to default
          </button>
          <button className="button button--primary" type="button" disabled={saving || !startOk || !limitOk || unchanged} onClick={() => demo.saveSettings(start, number)}>
            <Save size={15} aria-hidden="true" /> {saving ? 'Saving…' : 'Save'}
          </button>
        </>
      )}
    >
      <label className="field">
        <span>Show invoices created on or after</span>
        <input type="date" value={start} min={current.earliestStartDate} max={current.today} onChange={(event) => setStart(event.target.value)} />
        <small>{current.startDateChosen ? 'You chose this date.' : 'This is the default: the last 14 days.'}</small>
      </label>
      <div className="demo-shortcuts" role="group" aria-label="Quick dates">
        {shortcuts.map((item) => (
          <button key={item.day + item.label} className="button button--secondary" type="button" disabled={saving} onClick={() => setStart(item.day)}>{item.label}</button>
        ))}
      </div>
      <label className="field">
        <span>Most invoices to show</span>
        <input type="number" inputMode="numeric" min={current.limitRange.min} max={current.limitRange.max} value={limit} onChange={(event) => setLimit(event.target.value)} />
        <small>From {current.limitRange.min} to {current.limitRange.max}. Only the newest are kept when more match, because every invoice is checked in SAP each time the screen refreshes.</small>
      </label>
      {demo.data?.truncated && <div className="alert alert--error">More invoices match than the limit, so the oldest are not shown. Move the date forward or raise the limit.</div>}
      {earlierThanLive && (
        <p className="sp-note">Live Payment followups skip invoices dated before {dayLabel(LIVE_REMINDER_START)}. An earlier date here shows more than the real flow would remind.</p>
      )}
      <p className="sp-note">This only changes this test screen. Live Payment followups and invoice messages are not affected. Invoices you have already switched on stay listed whatever the date.</p>
      {demo.actionError && <div className="alert alert--error" role="alert">{demo.actionError}</div>}
    </SidePanel>
  );
}
