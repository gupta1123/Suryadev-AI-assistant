import { formatCurrency, formatDate, formatPhone } from '../lib/format';
import type { EligiblePaymentInvoice } from '../types';
import { PaymentPill } from './EligibleInvoicePanel';
import { SidePanel } from './SidePanel';

const DAY_MS = 86_400_000;

/** One customer's eligible invoices added up. Built in the browser from the list already loaded. */
export type CustomerGroup = {
  customerNumber: string;
  customerName: string;
  currency: string;
  invoices: EligiblePaymentInvoice[];
  total: number;
  partlyPaid: number;
  oldestDue: string | null;
  daysLate: number | null;
  ready: EligiblePaymentInvoice[];
  held: number;
  remindersOn: boolean;
  messagingOn: boolean;
  recipient: string;
};

export function daysUntilToday(due?: string | null): number | null {
  if (!due) return null;
  const date = new Date(`${due.slice(0, 10)}T00:00:00`);
  if (Number.isNaN(date.getTime())) return null;
  const today = new Date();
  today.setHours(0, 0, 0, 0);
  return Math.round((today.getTime() - date.getTime()) / DAY_MS);
}

export function groupByCustomer(rows: EligiblePaymentInvoice[]): CustomerGroup[] {
  const groups = new Map<string, CustomerGroup>();
  for (const item of rows) {
    let group = groups.get(item.customerNumber);
    if (!group) {
      group = { customerNumber: item.customerNumber, customerName: item.customerName, currency: item.currency, invoices: [], total: 0, partlyPaid: 0, oldestDue: null, daysLate: null,
        ready: [], held: 0, remindersOn: item.remindersOn, messagingOn: item.messagingOn !== false, recipient: item.recipient };
      groups.set(item.customerNumber, group);
    }
    group.invoices.push(item);
    group.total += item.amount;
    if (item.payment === 'partly_paid') group.partlyPaid += 1;
    if (item.remindersOn && !item.hold) group.ready.push(item);
    if (item.hold) group.held += 1;
    if (item.dueDate && (!group.oldestDue || item.dueDate < group.oldestDue)) group.oldestDue = item.dueDate;
  }
  for (const group of groups.values()) {
    group.daysLate = daysUntilToday(group.oldestDue);
    group.invoices.sort((a, b) => a.dueDate.localeCompare(b.dueDate) || a.invoiceNumber.localeCompare(b.invoiceNumber));
  }
  return [...groups.values()];
}

/** The one-line state shown for a customer in the list. */
export function customerAction(group: CustomerGroup): { label: string; note: string } {
  if (group.ready.length > 0) return { label: `${group.ready.length} can start`, note: group.held > 0 ? `${group.held} on hold` : '' };
  if (!group.messagingOn) return { label: 'Messaging off', note: 'Turn on from Customers' };
  if (!group.remindersOn) return { label: 'Reminders off', note: 'Turn on from Customers' };
  return { label: 'All on hold', note: '' };
}

/** Amounts in a reason vary per invoice, so they are removed to count the same reason together. */
const reasonKey = (reason: string) => reason.replace(/₹[\d,.]+/g, 'an amount');

/** Everything about one customer's eligible invoices. Read-only; starting goes through the usual confirmation. */
export function EligibleCustomerPanel({ group, canStart, onClose, onOpenInvoice, onStart }: {
  group: CustomerGroup;
  canStart: boolean;
  onClose: () => void;
  onOpenInvoice: (invoice: EligiblePaymentInvoice) => void;
  onStart: (invoices: EligiblePaymentInvoice[]) => void;
}) {
  const reasons = new Map<string, number>();
  for (const item of group.invoices) if (item.hold) reasons.set(reasonKey(item.hold), (reasons.get(reasonKey(item.hold)) ?? 0) + 1);
  const late = group.daysLate;
  const ready = group.ready;

  return <SidePanel
    title={group.customerName}
    subtitle={`${group.customerNumber} · ${group.invoices.length} ${group.invoices.length === 1 ? 'invoice' : 'invoices'}`}
    onClose={onClose}
    footer={<><button className="button button--secondary" type="button" onClick={onClose}>Close</button>
      <button className="button button--primary" type="button" disabled={!canStart || ready.length === 0} onClick={() => onStart(ready)}>
        {ready.length === 0 ? 'Nothing to start' : `Start ${ready.length} ${ready.length === 1 ? 'journey' : 'journeys'}`}</button></>}
  >
    <section className="ep-section">
      <h3>Money owed</h3>
      <div className="ep-card">
        <div className="ep-hero">
          <div>
            <span className="ep-label-sm">Still owed across these invoices</span>
            <strong className="ep-amount">{formatCurrency(group.total, group.currency)}</strong>
          </div>
        </div>
        <div className="ep-stats">
          <div className="ep-stat"><span className="ep-label-sm">Invoices</span><strong>{group.invoices.length}</strong>{group.partlyPaid > 0 && <small>{group.partlyPaid} partly paid</small>}</div>
          <div className="ep-stat"><span className="ep-label-sm">Oldest due</span><strong>{group.oldestDue ? formatDate(group.oldestDue) : '—'}</strong></div>
          <div className={`ep-stat${late !== null && late > 0 ? ' ep-stat--late' : ''}`}><span className="ep-label-sm">Most overdue</span>
            <strong>{late === null ? '—' : late > 0 ? `${late} ${late === 1 ? 'day' : 'days'}` : late === 0 ? 'Due today' : `In ${-late} days`}</strong></div>
        </div>
      </div>
    </section>

    <section className="ep-section">
      <h3>Reminders</h3>
      <dl className="sp-facts">
        <div><dt>Messaging</dt><dd>{group.messagingOn ? 'On' : 'Off'}</dd></div>
        <div><dt>Payment reminders</dt><dd>{group.remindersOn ? 'On' : 'Off'}</dd></div>
        <div><dt>Reminders go to</dt><dd className="mono">{group.recipient ? formatPhone(group.recipient) : '—'}</dd></div>
        <div><dt>Can start now</dt><dd>{ready.length} of {group.invoices.length}</dd></div>
      </dl>
      {reasons.size > 0 && <>
        <p className="ep-label">Why the others can't start</p>
        <ul className="sp-list">{[...reasons].sort((a, b) => b[1] - a[1]).map(([reason, count]) => <li key={reason}><span>{reason}</span><span className="sp-state">{count}</span></li>)}</ul>
      </>}
      {!group.messagingOn && <p className="sp-note">Messaging is off for this customer. These invoices are shown for information only.</p>}
    </section>

    <section className="ep-section">
      <h3>Invoices</h3>
      <div className="ec-list" role="list">
        {group.invoices.map((item) => {
          const late = daysUntilToday(item.dueDate);
          const startNow = item.remindersOn && !item.hold;
          return <button key={item.invoiceNumber} type="button" role="listitem" className="ec-row" onClick={() => onOpenInvoice(item)}>
            <span className="ec-row__main"><strong>{item.invoiceNumber}</strong>
              <small>Due {formatDate(item.dueDate)}{late !== null && late > 0 ? ` · ${late} ${late === 1 ? 'day' : 'days'} late` : ''}</small>
              <small>{startNow ? 'Can start' : item.hold ?? 'Reminders off'}</small></span>
            <span className="ec-row__side"><strong>{formatCurrency(item.amount, item.currency)}</strong><PaymentPill state={item.payment} /></span>
          </button>;
        })}
      </div>
    </section>
  </SidePanel>;
}
