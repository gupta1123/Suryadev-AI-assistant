import { AlertCircle, BadgeIndianRupee, BellRing, Clock3, OctagonX, Send } from 'lucide-react';
import { useEffect, useRef } from 'react';
import { AppShell } from '../components/AppShell';
import { BackLink } from '../components/BackLink';
import { PaymentPill } from '../components/EligibleInvoicePanel';
import { ReminderText } from '../components/ReminderText';
import {
  DemoNotices, SwitchOnModal, canSwitchOn, countdown, daysPastDue, heldReason, indiaDay, lastSentAt, termDetail, termLabel, usePaymentDemo, type PaymentDemo,
} from '../components/paymentDemo';
import { Amount, Bubble, Journey, PhoneFrame, formatTime, rise, type JourneyItem, type PageTone } from '../components/statement';
import { formatCurrency, formatDate, formatDateTime } from '../lib/format';
import type { AdminUser, AppRoute, PaymentDemoInvoice } from '../types';

type PageProps = {
  route: AppRoute;
  invoiceNumber: string;
  onNavigate: (path: string) => void;
  user: AdminUser;
  onLogout: () => Promise<void>;
  loggingOut: boolean;
};

const LOG_LABEL = { started: 'Switched on', sent: 'Sent', failed: 'Failed', unknown: 'Check phone', held: 'Held back', stopped: 'Stopped' } as const;

export function PaymentDemoDetailPage({ route, invoiceNumber, onNavigate, user, onLogout, loggingOut }: PageProps) {
  const demo = usePaymentDemo();
  const item = demo.data?.invoices.find((entry) => entry.invoiceNumber === invoiceNumber) ?? null;
  return (
    <AppShell
      route={route}
      eyebrow={item?.customerName ?? undefined}
      title={`Invoice ${invoiceNumber}`}
      headerLeading={<BackLink fallbackPath="/payments/test" fallbackLabel="Test demo" onNavigate={onNavigate} />}
      onNavigate={onNavigate}
      user={user}
      onLogout={onLogout}
      loggingOut={loggingOut}
    >
      <DemoNotices demo={demo} />
      {demo.loading && <div className="detail-skeleton"><span /><div><span /><span /></div></div>}
      {!demo.loading && demo.data && !item && <div className="alert alert--error">This invoice is not one of the test cases.</div>}
      {item && <PaymentDemoStatement item={item} demo={demo} />}
      <SwitchOnModal demo={demo} />
    </AppShell>
  );
}

export function PaymentDemoStatement({ item, demo }: { item: PaymentDemoInvoice; demo: PaymentDemo }) {
  const { now } = demo;
  const run = item.run;
  const on = Boolean(run?.enabled);
  const every = demo.data?.intervalMinutes ?? 15;
  const paid = item.payment === 'paid';
  const cancelled = item.payment === 'cancelled';
  const overdue = daysPastDue(item.dueDate, now);
  const held = heldReason(item);
  const received = cancelled || item.amount === null || item.owed === null ? null : Math.max(0, item.amount - item.owed);
  const receivedShare = received !== null && item.amount ? Math.round((received / item.amount) * 100) : null;
  const recipient = item.recipient ?? run?.recipient ?? null;
  const lastSent = lastSentAt(item);

  const tone: PageTone = paid ? 'paid' : cancelled ? 'calm' : overdue !== null && overdue > 0 ? 'late' : overdue === 0 ? 'due' : 'calm';
  const pill = paid ? 'Paid in SAP'
    : cancelled ? 'Cancelled in SAP'
    : held ? 'Reminders on · held back'
    : on ? 'Reminders on'
    : item.action === 'wait' ? 'Held back'
    : `${item.payment === 'partly_paid' ? 'Partly paid' : 'Not paid'} · reminders off`;
  const amountLabel = paid || cancelled || item.owed === null ? 'Invoice total' : item.payment === 'partly_paid' ? 'Still to pay' : 'Amount due';
  const heroValue = amountLabel === 'Invoice total' ? item.amount : item.owed;
  const headline = held ? `The last message was held back: ${held}`
    : item.action === 'stop' ? `${item.note}. ${run?.stopped ? `Reminders stopped ${formatDateTime(run.stopped.at)}.` : 'No reminder is sent.'}`
    : item.action === 'wait' ? `Held back: ${item.note}`
    : item.dueDate ? `${overdue !== null && overdue > 0 ? 'Was due' : 'Due'} on ${formatDate(item.dueDate)}` : 'No due date in SAP';

  // History is kept newest first; the page tells it oldest first, like WhatsApp.
  const history = [...(run?.log ?? [])].reverse();
  const attempts = history.filter((entry) => entry.kind === 'sent' || entry.kind === 'failed' || entry.kind === 'unknown');
  const thisRun = attempts.filter((entry) => run && entry.at >= run.enabledAt);
  const sentThisRun = thisRun.filter((entry) => entry.kind === 'sent');
  // Only the latest history entries are kept, so numbering counts from the true total.
  const unseen = Math.max(0, (run?.sentCount ?? 0) - sentThisRun.length);
  const numberOf = (at: string) => {
    const index = sentThisRun.findIndex((entry) => entry.at === at);
    return index < 0 ? null : unseen + index + 1;
  };
  const tagFor = (entry: (typeof attempts)[number]) => {
    if (entry.kind === 'failed') return 'Not sent';
    if (entry.kind === 'unknown') return 'Check phone';
    const number = numberOf(entry.at);
    return number === null ? 'Earlier run' : `Reminder ${number}`;
  };

  const journey: Array<JourneyItem & { ms: number }> = [];
  if (item.invoiceDate) journey.push({ key: 'issued', ms: Date.parse(item.invoiceDate), state: 'done', title: 'Invoice issued', when: formatDate(item.invoiceDate) });
  if (item.dueDate) {
    const ahead = overdue !== null && overdue < 0;
    journey.push({ key: 'due', ms: Date.parse(item.dueDate) + 1, state: paid ? 'done' : ahead ? 'next' : 'bad', title: ahead ? 'Payment due' : 'Payment was due', when: formatDate(item.dueDate) });
  }
  thisRun.forEach((entry, index) => {
    journey.push({
      key: `attempt-${entry.at}-${index}`,
      ms: Date.parse(entry.at),
      state: entry.kind === 'sent' ? 'done' : 'bad',
      title: tagFor(entry),
      when: formatTime(entry.at),
      chip: { label: LOG_LABEL[entry.kind], tone: entry.kind === 'sent' ? 'sent' : 'failed' },
    });
  });
  if (run?.stopped) {
    const reason = run.stopped.reason;
    journey.push({ key: 'stopped', ms: Date.parse(run.stopped.at), state: reason === 'paid' ? 'good' : 'bad', title: reason === 'paid' ? 'Paid' : reason === 'cancelled' ? 'Cancelled' : 'Stopped', when: formatDateTime(run.stopped.at) });
  }
  // Also shown when reminders had been stopped by hand and SAP closed the invoice afterwards.
  if ((paid || cancelled) && (!run?.stopped || run.stopped.reason === 'manual')) {
    journey.push({ key: 'closed', ms: now, state: paid ? 'good' : 'bad', title: paid ? 'Paid' : 'Cancelled', when: 'In SAP' });
  }
  if (!paid && !cancelled) journey.push({ key: 'today', ms: now, state: 'now', title: 'Today', when: overdue !== null && overdue > 0 ? `${overdue} ${overdue === 1 ? 'day' : 'days'} overdue` : 'Unpaid' });
  if (on && run?.nextAt) {
    journey.push({ key: 'next', ms: Math.max(Date.parse(run.nextAt), now + 1), state: 'next', title: `Reminder ${(run.sentCount ?? 0) + 1}`, when: formatTime(run.nextAt), chip: { label: 'Scheduled', tone: 'scheduled' } });
  }
  journey.sort((a, b) => a.ms - b.ms);

  const days = attempts.reduce<Array<{ key: string; items: typeof attempts }>>((groups, entry) => {
    const key = indiaDay(new Date(entry.at));
    const last = groups.at(-1);
    if (last?.key === key) last.items.push(entry);
    else groups.push({ key, items: [entry] });
    return groups;
  }, []);
  const dayName = (key: string) => (key === indiaDay(new Date(now)) ? 'Today' : formatDate(key));

  const thread = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (thread.current) thread.current.scrollTop = thread.current.scrollHeight;
  }, [attempts.length]);

  return (
    <div className="pf pf--stack pf--doc" data-tone={tone}>
      <div className="dd-layout">
        <div className="dd-main">
          <section className="dd-card dd-summary dd-summary--flush pf-rise" style={rise(0)} aria-label="Summary">
            <div className="dd-summary__top">
              <span className="pf-pill"><i aria-hidden="true" />{pill}</span>
              <div className="pf-actions">
                {on && (
                  <button className="pf-btn pf-btn--ghost" type="button" disabled={demo.busy !== ''} onClick={() => demo.stop(item.invoiceNumber)}>
                    <OctagonX size={14} aria-hidden="true" /> Stop reminders
                  </button>
                )}
                {!on && item.action === 'send' && (
                  <button className="pf-btn pf-btn--solid" type="button" disabled={!canSwitchOn(demo, item)} title={item.recipientProblem ?? undefined} onClick={() => demo.askToSwitchOn(item)}>
                    <Send size={14} aria-hidden="true" /> Switch on reminders
                  </button>
                )}
              </div>
            </div>

            <div className="dd-figure">
              <div>
                <p className="pf-hero__label">{amountLabel}</p>
                <Amount value={heroValue ?? 0} currency="INR" available={heroValue !== null} />
              </div>
              <p className="dd-headline">
                <strong>{headline}</strong>
                {on && run?.nextAt && <span><BellRing size={12} aria-hidden="true" /> Next reminder {formatTime(run.nextAt)}, {countdown(run.nextAt, now)}</span>}
                {!on && item.action === 'send' && item.recipientProblem && <span>{item.recipientProblem}</span>}
              </p>
            </div>

            <Journey title="What happened" hint="Oldest to newest" items={journey} label="Payment history" />

            <dl className="dd-stats dd-stats--four">
              <div><dt>Invoice total</dt><dd>{item.amount === null ? '—' : formatCurrency(item.amount)}</dd><small>Invoice {item.invoiceNumber}</small></div>
              <div><dt>Received</dt><dd className={received ? 'pf-pos' : undefined}>{received === null ? '—' : formatCurrency(received)}</dd><small>{receivedShare === null ? ' ' : `${receivedShare}% of invoice`}</small></div>
              <div><dt>Reminders</dt><dd>{run?.sentCount ?? 0} sent</dd><small>{lastSent ? `Last ${formatDateTime(lastSent)}` : 'None yet'}</small></div>
              <div><dt>Next message</dt><dd>{on ? countdown(run?.nextAt, now) : '—'}</dd><small>Every {every} minutes</small></div>
            </dl>
          </section>

          <section className="dd-card dd-details pf-rise" style={rise(1)} aria-label="Details">
            <dl className="dd-facts">
              <div><dt>Customer</dt><dd>{item.customerName ?? '—'}</dd></div>
              <div><dt>Customer code</dt><dd>{item.customerNumber ?? '—'}</dd><small>In test SAP</small></div>
              <div><dt>WhatsApp</dt><dd className="mono">{recipient ?? '—'}</dd><small>{item.recipientProblem ?? 'Number saved in test SAP'}</small></div>
              <div><dt>Payment in SAP</dt><dd><PaymentPill state={item.payment} /></dd></div>
              <div><dt>Payment terms</dt><dd>{termLabel(item)}</dd><small>{termDetail(item)}</small></div>
              <div><dt>Issued</dt><dd>{formatDate(item.invoiceDate)}</dd></div>
              <div><dt>Due date</dt><dd>{formatDate(item.dueDate)}</dd><small>Read from test SAP</small></div>
              {item.unlinkedCredit > 0 && (
                <div className="dd-facts__wide"><dt>Received but not linked to an invoice</dt><dd>{formatCurrency(item.unlinkedCredit)}</dd><small>Money received from this customer, not yet matched to a bill. Reminders pause if it covers what is owed, or if more of it arrives.</small></div>
              )}
            </dl>
            {history.length > 0 && (
              <details className="ds-tech pf-tech">
                <summary>Activity ({history.length})</summary>
                <ul className="demo-log">
                  {[...history].reverse().map((entry, index) => (
                    <li key={`${entry.at}-${index}`} data-kind={entry.kind}>
                      <time>{formatDateTime(entry.at)}</time>
                      <span><strong>{LOG_LABEL[entry.kind]}</strong>{entry.amount ? ` ${formatCurrency(entry.amount)}` : ''} · {entry.detail}</span>
                    </li>
                  ))}
                </ul>
              </details>
            )}
          </section>
        </div>

        <PhoneFrame
          name={item.customerName ?? 'Customer'}
          subtitle={recipient ?? 'WhatsApp'}
          badge={`${run?.sentCount ?? 0} ${run?.sentCount === 1 ? 'reminder' : 'reminders'}`}
          bodyRef={thread}
          style={rise(2)}
        >
          {days.length === 0 && !on && (
            <div className="pf-phone__empty">
              <BadgeIndianRupee size={22} aria-hidden="true" />
              <strong>No reminders sent</strong>
              <p>{paid || cancelled ? 'No reminder is needed for this invoice.' : item.action === 'send' ? 'Switch on reminders to send the first one.' : 'Nothing has been sent for this invoice.'}</p>
            </div>
          )}
          {days.map((day) => (
            <section className="pf-day" key={day.key} aria-label={dayName(day.key)}>
              <h4>{dayName(day.key)}</h4>
              {day.items.map((entry, index) => (
                <div className="pf-turn" key={`${entry.at}-${index}`}>
                  <Bubble tag={tagFor(entry)} tone={entry.kind === 'sent' ? 'sent' : entry.kind === 'failed' ? 'failed' : 'queued'} time={formatTime(entry.at)}>
                    <ReminderText customerName={item.customerName ?? undefined} amount={entry.amount ?? item.owed ?? 0} invoiceNumber={item.invoiceNumber} invoiceDate={item.invoiceDate} />
                  </Bubble>
                  {entry.kind !== 'sent' && <p className="pf-notice"><AlertCircle size={12} aria-hidden="true" /> {entry.detail}</p>}
                </div>
              ))}
            </section>
          ))}
          {on && run?.nextAt && (
            <section className="pf-day" aria-label="Scheduled">
              <h4>Coming up</h4>
              <Bubble tag={`Reminder ${run.sentCount + 1} · scheduled`} scheduled>
                <p><Clock3 size={13} aria-hidden="true" /> Goes out {formatDateTime(run.nextAt)}</p>
              </Bubble>
            </section>
          )}
        </PhoneFrame>
      </div>
    </div>
  );
}
