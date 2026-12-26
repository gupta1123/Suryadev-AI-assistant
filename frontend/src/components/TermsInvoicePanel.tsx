import { AlertTriangle } from 'lucide-react';
import { formatDate, formatRupees } from '../lib/format';
import type { TermsInvoice } from '../types';
import type { RateSection } from './RatesPanel';
import { SidePanel } from './SidePanel';

const days = (count: number) => `${count} ${count === 1 ? 'day' : 'days'}`;

/** One invoice: the amount, how it was worked out, and what happened when. Nothing here changes anything. */
export function TermsInvoicePanel({ row, mode, onClose, onSetRate }: { row: TermsInvoice; mode: RateSection; onClose: () => void; onSetRate: () => void }) {
  const isDiscount = mode === 'discount';
  const isSet = isDiscount ? row.discountSet : row.interestSet;
  const final = isDiscount ? row.discount?.amount ?? 0 : row.interest?.charged ?? 0;
  const pending = isDiscount ? row.discount?.stillPossible ?? 0 : row.interest?.estimate ?? 0;
  const lines = (final > 0 ? (isDiscount ? row.discount!.working : row.interest!.chargedWorking) : '').split(' + ').filter(Boolean);

  const events = [
    { date: row.invoiceDate, title: 'Invoice made', note: formatRupees(row.invoiceAmount), tone: '' },
    { date: row.dueDate, title: 'Payment due', note: '', tone: '' },
    ...(row.lastPaymentDate ? [{
      date: row.lastPaymentDate, title: row.outstanding > 0 ? 'Last payment' : 'Fully paid',
      note: `${formatRupees(row.paidAmount)} paid in total${row.lateDays > 0 ? ` · ${days(row.lateDays)} late` : ''}`, tone: row.lateDays > 0 ? 'late' : 'good',
    }] : []),
  ].filter((event) => event.date).sort((a, b) => a.date!.localeCompare(b.date!));

  return (
    <SidePanel title={row.customerName} subtitle={`Invoice ${row.invoiceNumber} · Customer ${row.customerNumber}`} onClose={onClose}
      footer={<>
        <button className="button button--secondary" type="button" onClick={onSetRate}>{isSet ? 'Change rate' : 'Set rate'}</button>
        {final > 0 && <button className="button button--primary" type="button" disabled title="Creating notes in SAP is not available yet">{isDiscount ? 'Create credit note' : 'Create debit note'}</button>}
      </>}>
      <div className="tm-detail">
        {row.review && <p className="tm-warning"><AlertTriangle size={16} aria-hidden="true" /><span>{row.review}.</span></p>}
        {isSet && final > 0 && <section className="tm-result">
          <span>{isDiscount ? 'Discount earned' : 'Interest to charge'}</span><strong>{formatRupees(final)}</strong>
          {lines.map((line) => <small key={line}>{line}</small>)}
        </section>}
        {isSet && pending > 0 && <section className="tm-result tm-result--soft">
          <span>{isDiscount ? `Can still earn, if paid by ${formatDate(row.dueDate)}` : 'Interest so far on the unpaid amount'}</span><strong>{formatRupees(pending)}</strong>
          {!isDiscount && <small>{row.interest!.estimateWorking}</small>}
        </section>}
        {isSet && final === 0 && pending === 0 && <section className="tm-result tm-result--soft"><span>{isDiscount ? 'No discount on this invoice' : 'No interest on this invoice'}</span></section>}
        {!isSet && <section className="tm-result tm-result--soft"><span>{isDiscount ? 'This customer has no discount rate yet' : 'This customer has no interest rate yet'}</span></section>}

        <section>
          <h3>What happened</h3>
          <ol className="tm-timeline">
            {events.map((event) => <li key={event.title} className={event.tone ? `tm-timeline--${event.tone}` : ''}><time>{formatDate(event.date)}</time><div><strong>{event.title}</strong>{event.note && <small>{event.note}</small>}</div></li>)}
            {row.outstanding > 0 && <li className={row.daysOverdue > 0 ? 'tm-timeline--late' : ''}><time>Today</time><div><strong>{formatRupees(row.outstanding)} still unpaid</strong>{row.daysOverdue > 0 && <small>{days(row.daysOverdue)} overdue</small>}</div></li>}
          </ol>
        </section>
        {isSet && row.rule && <section>
          <h3>Rate used</h3>
          <p className="tm-rateline">{isDiscount ? `${row.rule.discountPercent}% of money paid by the due date` : `${row.rule.interestPercent}% a year${row.rule.graceDays ? `, after ${days(row.rule.graceDays)} of grace` : ''}`}</p>
        </section>}
      </div>
    </SidePanel>
  );
}
