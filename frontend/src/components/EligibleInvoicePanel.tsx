import { useEffect, useMemo, useState } from 'react';
import { apiRequest } from '../lib/api';
import { formatCurrency, formatDate, formatDateTime, formatPhone, toMessage } from '../lib/format';
import type { EligibleInvoiceDetails, EligibleManagers, EligiblePaymentInvoice, PaymentState } from '../types';
import { ReminderText } from './ReminderText';
import { SidePanel } from './SidePanel';
import { formatDuration } from './settings/duration';

const PAYMENT_TONE: Record<PaymentState, 'ok' | 'warn' | 'bad' | 'muted'> = {
  not_paid: 'ok', partly_paid: 'warn', paid: 'bad', cancelled: 'bad', unknown: 'muted', unavailable: 'muted',
};
export const PAYMENT_SHORT: Record<PaymentState, string> = {
  not_paid: 'Not paid', partly_paid: 'Partly paid', paid: 'Fully paid', cancelled: 'Cancelled', unknown: 'Not reported', unavailable: 'Unavailable',
};

/** SAP's payment status as a small coloured label, used in the list rows. */
export function PaymentPill({ state }: { state: PaymentState }) {
  return <span className={`ep-pill ep-pill--${PAYMENT_TONE[state]} ep-pill--small`}>{PAYMENT_SHORT[state]}</span>;
}

/** Everything known about one eligible invoice, read live. Nothing here sends or changes anything. */
export function EligibleInvoicePanel({ invoice, canStart, onClose, onStart }: {
  invoice: EligiblePaymentInvoice;
  canStart: boolean;
  onClose: () => void;
  onStart: () => void;
}) {
  const [details, setDetails] = useState<EligibleInvoiceDetails | null>(null);
  const [error, setError] = useState('');
  const [managers, setManagers] = useState<EligibleManagers | null>(null);
  const [managersError, setManagersError] = useState(false);
  const openedAt = useMemo(() => Date.now(), []);

  useEffect(() => {
    let current = true;
    setDetails(null); setError(''); setManagers(null); setManagersError(false);
    const base = `/payment-follow-up/eligible/${encodeURIComponent(invoice.invoiceNumber)}`;
    apiRequest<EligibleInvoiceDetails>(`${base}/details`)
      .then((data) => { if (current) setDetails(data); })
      .catch((cause) => { if (current) setError(toMessage(cause)); });
    // The managers come from a slower live SAP lookup, so they fill in after the rest has appeared.
    apiRequest<EligibleManagers>(`${base}/managers`)
      .then((data) => { if (current) setManagers(data); })
      .catch(() => { if (current) setManagersError(true); });
    return () => { current = false; };
  }, [invoice.invoiceNumber]);

  const creditDays = details?.dueDate && details.invoiceDate
    ? Math.round((Date.parse(`${details.dueDate}T00:00:00Z`) - Date.parse(`${details.invoiceDate.slice(0, 10)}T00:00:00Z`)) / 86_400_000) : null;
  const days = details?.daysPastDue;
  const pastDue = days === null || days === undefined ? '—' : days > 0 ? `${days} ${days === 1 ? 'day' : 'days'} past` : days === 0 ? 'Due today' : `Due in ${-days} days`;

  return <SidePanel
    title={invoice.invoiceNumber}
    subtitle={`${invoice.customerName} · ${formatCurrency(invoice.amount, invoice.currency)}`}
    onClose={onClose}
    footer={<><button className="button button--secondary" type="button" onClick={onClose}>Close</button>
      <button className="button button--primary" type="button" disabled={!canStart || !invoice.remindersOn || Boolean(invoice.hold)} onClick={onStart}>Start journey</button></>}
  >
    {invoice.hold && <div className="alert alert--error" role="alert">On hold: {invoice.hold}.</div>}
    {error && <div className="alert alert--error" role="alert">Details could not be loaded: {error}</div>}
    {!details && !error && <div className="table-skeleton"><span /><span /><span /></div>}
    {details && <>
      <section className="ep-section">
        <h3>Payment</h3>
        <div className="ep-card">
          <div className="ep-hero">
            <div>
              <span className="ep-label-sm">Still owed</span>
              <strong className="ep-amount">{details.owed === null ? '—' : formatCurrency(details.owed, details.currency)}</strong>
              {details.owed !== null && details.owed < details.amount && <small className="ep-sub">of {formatCurrency(details.amount, details.currency)} invoice total</small>}
            </div>
            <span className={`ep-pill ep-pill--${PAYMENT_TONE[details.payment.state]}`}>{details.payment.label}</span>
          </div>
          <div className="ep-stats">
            <div className="ep-stat"><span className="ep-label-sm">Due date</span><strong>{details.dueDate ? formatDate(details.dueDate) : '—'}</strong><small>From SAP</small></div>
            <div className={`ep-stat${days !== null && days !== undefined && days > 0 ? ' ep-stat--late' : ''}`}><span className="ep-label-sm">Past due</span><strong>{pastDue}</strong></div>
            <div className="ep-stat"><span className="ep-label-sm">Credit period</span><strong>{creditDays === null ? '—' : creditDays === 0 ? 'Same day' : `${creditDays} ${creditDays === 1 ? 'day' : 'days'}`}</strong><small>From invoice date</small></div>
          </div>
        </div>
        {details.payment.state === 'paid' && <p className="sp-note">SAP shows this invoice as fully paid. Starting reminders would be wrong unless SAP is behind.</p>}
      </section>

      <section className="ep-section">
        <h3>Invoice delivery</h3>
        {details.delivery.delivered ? <div className="ep-card">
          <div className="ep-steps">
            {([['Sent', details.delivery.sentAt ?? null], ['Delivered', details.delivery.deliveredAt ?? null], ['Read', details.delivery.readAt ?? null]] as const).map(([label, at]) => {
              const [day, time] = at ? formatDateTime(at).split(', ') : [];
              return <div key={label} className={at ? 'ep-step ep-step--done' : 'ep-step'}>
                <span className="ep-label-sm">{label}</span>
                <strong>{at ? day : '—'}</strong>
                {at && <small>{time}</small>}
              </div>;
            })}
          </div>
          <div className="ep-row"><span>Sent to</span><strong className="mono">{formatPhone(details.delivery.to)}</strong></div>
        </div> : <p className="sp-note">This invoice was not delivered to the customer by this app.</p>}
      </section>

      <section className="ep-section">
        <h3>On the invoice</h3>
        <div className="ep-card">
          <div className="ep-stats ep-stats--two">
            <div className="ep-stat"><span className="ep-label-sm">Invoice date</span><strong>{formatDate(details.invoiceDate)}</strong></div>
            <div className="ep-stat"><span className="ep-label-sm">Created in SAP</span><strong>{details.createdAt ? formatDateTime(details.createdAt) : '—'}</strong></div>
          </div>
        </div>
        {details.items.length === 0 ? <p className="sp-note">No product lines are stored for this invoice.</p> : <div className="ep-lines" role="table" aria-label="Products on this invoice">
          <div className="ep-line ep-line--head" role="row"><span role="columnheader">Product</span><span role="columnheader">Quantity</span><span role="columnheader">Amount</span></div>
          {details.items.map((item) => <div key={item.number} className="ep-line" role="row">
            <span role="cell" className="ep-line__name"><strong>{item.description ?? item.productId}</strong>
              <small>{item.productId}<em className={item.enabled ? 'ep-tag ep-tag--on' : 'ep-tag ep-tag--off'}>{item.enabled ? 'On' : 'Off'}</em></small>
              {item.batches.length > 0 && <small>{item.batches.length === 1 ? 'Batch' : 'Batches'}: {item.batches.join(', ')}</small>}</span>
            <span role="cell" className="ep-line__num">{item.quantity !== null ? `${item.quantity} ${item.unit ?? ''}` : '—'}</span>
            <span role="cell" className="ep-line__num">{item.amount !== null ? formatCurrency(item.amount, details.currency) : '—'}</span>
          </div>)}
          <div className="ep-line ep-line--total" role="row"><span role="cell">Invoice total</span><span role="cell" /><span role="cell" className="ep-line__num">{formatCurrency(details.amount, details.currency)}</span></div>
        </div>}
      </section>

      <section className="ep-section">
        <h3>If you start the journey</h3>
        <p className="ep-label">The customer receives</p>
        <div className="ep-message"><ReminderText customerName={details.customerName} amount={details.owed ?? details.amount} invoiceNumber={details.invoiceNumber} invoiceDate={details.invoiceDate} /></div>
        <p className="ep-hint">The amount is the balance SAP shows as still owed.</p>
        <p className="ep-label">When the reminders go out, if you start now</p>
        <ul className="sp-list">
          {Array.from({ length: details.reminders.maximum }, (_, index) => {
            const at = openedAt + (details.reminders.firstDelaySeconds + index * details.reminders.repeatDelaySeconds) * 1000;
            return <li key={index}><span>Reminder {index + 1}</span><span className="sp-state">{formatDateTime(new Date(at).toISOString())}</span></li>;
          })}
        </ul>
        <p className="ep-hint">First {formatDuration(details.reminders.firstDelaySeconds)} after you start, then every {formatDuration(details.reminders.repeatDelaySeconds)}, up to {details.reminders.maximum}. Marking paid stops them.</p>
        <dl className="sp-facts">
          <div><dt>Reminders go to</dt><dd className="mono">{formatPhone(details.reminders.to)}</dd></div>
          <div><dt>Marketing manager copy</dt><dd>{managersError ? 'Could not check right now'
            : !managers ? 'Checking SAP…'
            : !managers.enabled ? 'Switched off'
            : managers.numbers.length ? `${managers.numbers.length} ${managers.numbers.length === 1 ? 'manager' : 'managers'}: ${managers.numbers.map(formatPhone).join(', ')}`
            : 'No copy will be sent'}
            {managers && managers.numbers.length === 0 && managers.reason && <small>{managers.reason}</small>}</dd></div>
        </dl>
        {managers && managers.numbers.length > 0 && <p className="ep-hint">Each manager gets a copy of every reminder.</p>}
      </section>
    </>}
  </SidePanel>;
}
