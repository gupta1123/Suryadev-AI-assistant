import { Send } from 'lucide-react';
import { useCallback, useEffect, useRef, useState } from 'react';
import { apiRequest } from '../lib/api';
import { formatCurrency, formatDateTime, toMessage } from '../lib/format';
import type { PaymentDemoInvoice, PaymentDemoOverview } from '../types';
import { Modal } from './Modal';
import { ReminderText } from './ReminderText';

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
  if (item.action === 'wait') return { label: 'Held back', tone: 'paused', detail: 'See details' };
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
