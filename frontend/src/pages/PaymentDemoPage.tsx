import { RefreshCw, Send, Square } from 'lucide-react';
import { useCallback, useEffect, useRef, useState } from 'react';
import { AppShell } from '../components/AppShell';
import { BackLink } from '../components/BackLink';
import { PaymentPill } from '../components/EligibleInvoicePanel';
import { Modal } from '../components/Modal';
import { ReminderText } from '../components/ReminderText';
import { apiRequest } from '../lib/api';
import { formatCurrency, formatDate, formatDateTime, toMessage } from '../lib/format';
import type { AdminUser, AppRoute, PaymentDemoInvoice, PaymentDemoOverview } from '../types';

const REFRESH_MS = 15_000;
const STOPPED_LABEL = { manual: 'Stopped by you', paid: 'Stopped: paid', cancelled: 'Stopped: cancelled' } as const;
const LOG_LABEL = { started: 'Switched on', sent: 'Sent', failed: 'Failed', unknown: 'Check phone', held: 'Held back', stopped: 'Stopped' } as const;

function countdown(nextAt: string | null, now: number): string {
  if (!nextAt) return '—';
  const seconds = Math.round((Date.parse(nextAt) - now) / 1000);
  if (seconds <= 0) return 'Due now';
  return `in ${Math.floor(seconds / 60)}m ${String(seconds % 60).padStart(2, '0')}s`;
}

export function PaymentDemoPage({ route, onNavigate, user, onLogout, loggingOut }: {
  route: AppRoute;
  onNavigate: (path: string) => void;
  user: AdminUser;
  onLogout: () => Promise<void>;
  loggingOut: boolean;
}) {
  const [data, setData] = useState<PaymentDemoOverview | null>(null);
  const [error, setError] = useState('');
  const [actionError, setActionError] = useState('');
  const [busy, setBusy] = useState('');
  const [chosen, setChosen] = useState<Record<string, string>>({});
  const [confirming, setConfirming] = useState<PaymentDemoInvoice | null>(null);
  const [now, setNow] = useState(() => Date.now());
  const loading = useRef(false);

  const load = useCallback(async () => {
    if (loading.current) return;
    loading.current = true;
    try {
      setData(await apiRequest<PaymentDemoOverview>('/payment-demo'));
      setError('');
    } catch (problem) {
      setError(toMessage(problem));
    } finally {
      loading.current = false;
    }
  }, []);

  useEffect(() => {
    void load();
    const refresh = window.setInterval(() => { if (!document.hidden) void load(); }, REFRESH_MS);
    const clock = window.setInterval(() => setNow(Date.now()), 1000);
    return () => { window.clearInterval(refresh); window.clearInterval(clock); };
  }, [load]);

  async function act(key: string, path: string, body?: unknown) {
    setBusy(key);
    setActionError('');
    try {
      await apiRequest(path, { method: 'POST', ...(body ? { body: JSON.stringify(body) } : {}) });
    } catch (problem) {
      setActionError(toMessage(problem));
    } finally {
      setBusy('');
      setConfirming(null);
      loading.current = false;
      await load();
    }
  }

  const invoices = data?.invoices ?? [];
  const running = invoices.filter((item) => item.run?.enabled);
  const recipientFor = (item: PaymentDemoInvoice) => chosen[item.invoiceNumber] ?? item.suggestedRecipient ?? '';
  const labelFor = (value: string) => data?.recipients.find((entry) => entry.value === value)?.label ?? value;
  const every = data?.intervalMinutes ?? 15;

  return (
    <AppShell
      route={route}
      title="Test demo"
      eyebrow="Payment reminders from the SAP test system, sent to team phones only"
      headerLeading={<BackLink fallbackPath="/payments" fallbackLabel="Payments" onNavigate={onNavigate} />}
      onNavigate={onNavigate}
      user={user}
      onLogout={onLogout}
      loggingOut={loggingOut}
      actions={(
        <>
          <button className="button button--secondary" type="button" onClick={() => void load()}>
            <RefreshCw size={15} aria-hidden="true" /> Refresh
          </button>
          {running.length > 0 && (
            <button className="button button--danger" type="button" disabled={busy !== ''} onClick={() => void act('all', '/payment-demo/stop-all')}>
              <Square size={14} aria-hidden="true" /> Stop all
            </button>
          )}
        </>
      )}
    >
      <div className="alert alert--info demo-alert">
        <strong>This is a test screen.</strong> Invoices come from the SAP <strong>test</strong> system and messages go only to team numbers.
        Your live customers and live messages are not touched. Once switched on, a reminder goes out straight away and then every {every} minutes,
        until you stop it or SAP shows the invoice as paid or cancelled.
      </div>
      {error && <div className="alert alert--error demo-alert">{error}</div>}
      {actionError && <div className="alert alert--error demo-alert">{actionError}</div>}
      {data && !data.ready && <div className="alert alert--error demo-alert"><strong>Not ready yet.</strong> {data.problems.join(' ')}</div>}
      {data?.sapError && <div className="alert alert--error demo-alert">Test SAP could not be read: {data.sapError}</div>}
      {!data && !error && <p className="muted-copy">Reading the test invoices…</p>}

      <div className="demo-grid">
        {invoices.map((item) => {
          const run = item.run;
          const on = Boolean(run?.enabled);
          const recipient = recipientFor(item);
          return (
            <section className="panel demo-card" key={item.invoiceNumber} aria-label={`Invoice ${item.invoiceNumber}`}>
              <header>
                <div>
                  <h2>{item.invoiceNumber}</h2>
                  <p>{item.customerName ?? 'Customer not read'}{item.customerNumber ? ` · ${item.customerNumber}` : ''}</p>
                </div>
                <div className="demo-pills">
                  <PaymentPill state={item.payment} />
                  <span className={`demo-state demo-state--${on ? 'on' : 'off'}`}>
                    {on ? 'Reminders on' : run?.stopped ? STOPPED_LABEL[run.stopped.reason] : 'Reminders off'}
                  </span>
                </div>
              </header>

              <dl className="demo-facts">
                <div><dt>Invoice amount</dt><dd>{item.amount === null ? '—' : formatCurrency(item.amount)}</dd></div>
                <div><dt>Still owed</dt><dd>{item.owed === null ? '—' : formatCurrency(item.owed)}</dd></div>
                <div><dt>Invoice date</dt><dd>{formatDate(item.invoiceDate)}</dd></div>
                <div><dt>Due date</dt><dd>{formatDate(item.dueDate)}</dd></div>
                <div><dt>Messages sent</dt><dd>{run?.sentCount ?? 0}</dd></div>
                <div><dt>Next message</dt><dd>{on ? countdown(run!.nextAt, now) : '—'}</dd></div>
              </dl>

              <p className={`demo-note demo-note--${item.action}`}>
                {item.action === 'stop' ? `No reminder: ${item.note}.` : item.action === 'wait' ? `Held back: ${item.note}.` : `${item.note}.`}
                {item.unlinkedCredit > 0 && ` This customer also has ${formatCurrency(item.unlinkedCredit)} received but not linked to any invoice.`}
              </p>

              <div className="demo-controls">
                {on ? (
                  <>
                    <span>Sending to <strong>{run!.recipient}</strong></span>
                    <button className="button button--danger" type="button" disabled={busy !== ''} onClick={() => void act(item.invoiceNumber, `/payment-demo/${item.invoiceNumber}/stop`)}>
                      <Square size={14} aria-hidden="true" /> Stop reminders
                    </button>
                  </>
                ) : item.action === 'send' ? (
                  <>
                    <label>
                      Send to
                      <select value={recipient} onChange={(event) => setChosen((current) => ({ ...current, [item.invoiceNumber]: event.target.value }))}>
                        <option value="">Choose a team number</option>
                        {data!.recipients.map((entry) => (
                          <option key={entry.value} value={entry.value}>{entry.label}{entry.value === item.suggestedRecipient ? ' (number in test SAP)' : ''}</option>
                        ))}
                      </select>
                    </label>
                    <button className="button button--primary" type="button" disabled={!data!.ready || !recipient || busy !== ''} onClick={() => setConfirming(item)}>
                      <Send size={14} aria-hidden="true" /> Switch on reminders
                    </button>
                  </>
                ) : (
                  <span className="muted-copy">Reminders cannot be switched on for this invoice.</span>
                )}
              </div>

              {run && run.log.length > 0 && (
                <details className="demo-log">
                  <summary>History ({run.log.length})</summary>
                  <ul>
                    {run.log.map((entry, index) => (
                      <li key={`${entry.at}-${index}`} data-kind={entry.kind}>
                        <time>{formatDateTime(entry.at)}</time>
                        <span><strong>{LOG_LABEL[entry.kind]}</strong>{entry.amount ? ` ${formatCurrency(entry.amount)}` : ''} · {entry.detail}</span>
                      </li>
                    ))}
                  </ul>
                </details>
              )}
            </section>
          );
        })}
      </div>

      {confirming && (
        <Modal
          title={`Switch on reminders for ${confirming.invoiceNumber}?`}
          description={`A real WhatsApp message goes to ${labelFor(recipientFor(confirming))} now, then every ${every} minutes.`}
          onClose={() => setConfirming(null)}
        >
          <ReminderText customerName={confirming.customerName ?? undefined} amount={confirming.owed ?? 0} invoiceNumber={confirming.invoiceNumber} invoiceDate={confirming.invoiceDate} />
          <p className="muted-copy">It keeps repeating, day and night, until you stop it or SAP shows the invoice as paid or cancelled. That is up to 96 messages a day.</p>
          <div className="demo-confirm">
            <button className="button button--secondary" type="button" onClick={() => setConfirming(null)}>Cancel</button>
            <button
              className="button button--primary"
              type="button"
              disabled={busy !== ''}
              onClick={() => void act(confirming.invoiceNumber, `/payment-demo/${confirming.invoiceNumber}/enable`, { recipient: recipientFor(confirming) })}
            >
              {busy === confirming.invoiceNumber ? 'Sending…' : 'Switch on and send'}
            </button>
          </div>
        </Modal>
      )}
    </AppShell>
  );
}
