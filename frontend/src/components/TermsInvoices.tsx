import { RefreshCw } from 'lucide-react';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { apiRequest } from '../lib/api';
import { formatCurrency, formatDate, formatDateTime, toMessage } from '../lib/format';
import type { TermsInvoice, TermsList, TermsStatus } from '../types';
import { FilterBar, FilterSelect, matchesSearch } from './FilterBar';
import { PaginationControls, usePagination } from './PaginationControls';

export type TermsMode = 'discount' | 'interest';

const DAYS_OPTIONS = [
  { value: '30', label: 'Last 30 days' }, { value: '60', label: 'Last 60 days' },
  { value: '90', label: 'Last 90 days' }, { value: '180', label: 'Last 180 days' },
];
const STATUS_LABEL: Record<TermsStatus, string> = {
  paid_on_time: 'Paid on time', paid_late: 'Paid late', part_paid: 'Part paid', not_due: 'Not paid · not due yet',
  overdue: 'Not paid · overdue', settled_other: 'Settled another way', no_due_date: 'No due date in SAP',
};
const STATUS_TONE: Record<TermsStatus, 'ok' | 'warn' | 'bad' | 'muted'> = {
  paid_on_time: 'ok', paid_late: 'bad', part_paid: 'warn', not_due: 'muted', overdue: 'bad', settled_other: 'muted', no_due_date: 'muted',
};
const STATUS_OPTIONS = (Object.keys(STATUS_LABEL) as TermsStatus[]).map((value) => ({ value, label: STATUS_LABEL[value] }));
const SETTING_OPTIONS = [{ value: 'set', label: 'Settings added' }, { value: 'missing', label: 'Add settings' }];
const money = (value: number) => formatCurrency(value, 'INR');

/** Loads the invoice list; SAP can take a while the first time, so it asks again until the list is ready. */
function useTermsList(days: string) {
  const [data, setData] = useState<TermsList | null>(null);
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(true);
  const timer = useRef<number | undefined>(undefined);

  const load = useCallback(async () => {
    window.clearTimeout(timer.current);
    setLoading(true); setError('');
    try {
      const result = await apiRequest<TermsList>(`/payment-terms/invoices?days=${days}`);
      if (result.ready) { setData(result); setLoading(false); }
      else timer.current = window.setTimeout(() => void load(), 4000);
    } catch (failure) {
      setError(toMessage(failure)); setLoading(false);
    }
  }, [days]);

  useEffect(() => { setData(null); void load(); return () => window.clearTimeout(timer.current); }, [load]);
  return { data, error, loading, reload: load };
}

function openSettings(onNavigate: (path: string) => void, customerNumber?: string) {
  if (customerNumber) window.sessionStorage.setItem('terms-preselect', customerNumber);
  onNavigate('/settings');
  window.history.replaceState(window.history.state, '', '/settings#terms');
}

function StatusCell({ row }: { row: TermsInvoice }) {
  const detail = row.status === 'paid_on_time' ? `Paid ${formatDate(row.lastPaymentDate)}`
    : row.status === 'paid_late' ? `Paid ${formatDate(row.lastPaymentDate)} · ${row.lateDays} ${row.lateDays === 1 ? 'day' : 'days'} late`
      : row.status === 'part_paid' ? `${money(row.paidAmount)} paid · ${money(row.outstanding)} left${row.daysOverdue ? ` · ${row.daysOverdue} days overdue` : ''}`
        : row.status === 'overdue' ? `${row.daysOverdue} ${row.daysOverdue === 1 ? 'day' : 'days'} overdue`
          : row.status === 'not_due' ? `Due in ${Math.max(0, Math.round((Date.parse(`${row.dueDate}T00:00:00Z`) - Date.parse(`${new Date().toISOString().slice(0, 10)}T00:00:00Z`)) / 86_400_000))} days` : '';
  return <><span className={`ep-pill ep-pill--${STATUS_TONE[row.status]} ep-pill--small`}>{STATUS_LABEL[row.status]}</span>{detail && <small>{detail}</small>}{row.review && <small className="tm-review">{row.review}</small>}</>;
}

function AddSettings({ row, onNavigate }: { row: TermsInvoice; onNavigate: (path: string) => void }) {
  return <><button className="tm-add" type="button" onClick={() => openSettings(onNavigate, row.customerNumber)}>Add settings</button><small>Set this customer's rates to see the amount</small></>;
}

function DiscountCell({ row, onNavigate }: { row: TermsInvoice; onNavigate: (path: string) => void }) {
  if (row.status === 'settled_other' || row.status === 'no_due_date') return <span className="tm-none">—</span>;
  if (!row.discount) return <AddSettings row={row} onNavigate={onNavigate} />;
  if (row.discount.amount > 0) return <><strong className="tm-amount">{money(row.discount.amount)}</strong><small>{row.discount.working}</small></>;
  if (row.discount.stillPossible > 0) return <><strong className="tm-amount tm-amount--soft">Up to {money(row.discount.stillPossible)}</strong><small>If the balance is paid by {formatDate(row.dueDate)}</small></>;
  return <><span className="tm-none">No discount</span><small>{row.rule?.discountPercent === 0 ? 'The rate for this customer is 0%' : row.paidOnTime === 0 && row.paidAmount > 0 ? 'Paid after the due date' : row.status === 'overdue' ? 'Past the due date' : ''}</small></>;
}

function InterestCell({ row, onNavigate }: { row: TermsInvoice; onNavigate: (path: string) => void }) {
  if (row.status === 'settled_other' || row.status === 'no_due_date') return <span className="tm-none">—</span>;
  if (!row.interest) return <AddSettings row={row} onNavigate={onNavigate} />;
  return <>
    {row.interest.charged > 0 && <><strong className="tm-amount">{money(row.interest.charged)}</strong><small>{row.interest.chargedWorking}</small></>}
    {row.interest.estimate > 0 && <><strong className={row.interest.charged > 0 ? 'tm-amount tm-amount--soft tm-gap' : 'tm-amount tm-amount--soft'}>About {money(row.interest.estimate)} so far</strong><small>Estimate, not charged: {row.interest.estimateWorking}</small></>}
    {row.interest.charged === 0 && row.interest.estimate === 0 && <><span className="tm-none">No interest</span><small>{row.rule?.interestPercent === 0 ? 'The rate for this customer is 0%' : row.status === 'not_due' ? 'Not due yet' : row.lateDays > 0 ? 'Paid within the grace days' : ''}</small></>}
  </>;
}

/** Shared by the two pages. Nothing here changes anything in SAP or sends a message; the note buttons are switched off. */
export function TermsInvoices({ mode, onNavigate }: { mode: TermsMode; onNavigate: (path: string) => void }) {
  const [days, setDays] = useState('90');
  const [search, setSearch] = useState('');
  const [status, setStatus] = useState('');
  const [setting, setSetting] = useState('');
  const { data, error, loading, reload } = useTermsList(days);

  const rows = useMemo(() => [...(data?.rows ?? [])]
    .filter((row) => matchesSearch(search, row.customerName, row.customerNumber, row.invoiceNumber)
      && (!status || row.status === status)
      && (!setting || (setting === 'set') === row.assigned))
    .sort((a, b) => (b.dueDate ?? '').localeCompare(a.dueDate ?? '') || a.invoiceNumber.localeCompare(b.invoiceNumber)), [data, search, status, setting]);
  const pagination = usePagination(rows, `terms-${mode}`, `${mode}|${days}|${search}|${status}|${setting}`);

  const assigned = rows.filter((row) => row.assigned);
  const total = assigned.reduce((sum, row) => sum + (mode === 'discount' ? row.discount?.amount ?? 0 : row.interest?.charged ?? 0), 0);
  const estimate = mode === 'interest' ? assigned.reduce((sum, row) => sum + (row.interest?.estimate ?? 0), 0) : 0;
  const missing = new Set(rows.filter((row) => !row.assigned).map((row) => row.customerNumber)).size;
  const noun = mode === 'discount' ? 'discount' : 'interest';
  const noteButton = mode === 'discount' ? 'Create credit note' : 'Create debit note';
  const filtersActive = Boolean(search || status || setting);

  return (
    <section className="list-section">
      <p className="list-summary">
        {mode === 'discount'
          ? 'Customers who pay by the SAP due date earn the discount set for them. The suggestion is a credit note.'
          : 'Customers who pay after the SAP due date are charged simple interest per year. The suggestion is a debit note.'}
        {' '}Nothing is created in SAP from here.
      </p>
      {data && <p className="list-summary">
        <strong>{money(total)}</strong> {noun} {mode === 'discount' ? 'earned' : 'to charge'} across {assigned.filter((row) => (mode === 'discount' ? (row.discount?.amount ?? 0) : (row.interest?.charged ?? 0)) > 0).length} invoices
        {estimate > 0 && <> · about <strong>{money(estimate)}</strong> more building up on unpaid invoices</>}
        {missing > 0 && <> · <button className="text-button" type="button" onClick={() => openSettings(onNavigate)}>{missing} {missing === 1 ? 'customer needs' : 'customers need'} settings</button></>}
      </p>}
      <FilterBar
        search={search} searchPlaceholder="Search customer or invoice" onSearchChange={setSearch} active={filtersActive}
        onClear={() => { setSearch(''); setStatus(''); setSetting(''); }}
        trailing={<button className="button button--secondary" type="button" disabled={loading} onClick={() => void reload()}><RefreshCw size={15} className={loading ? 'spin' : ''} aria-hidden="true" /> Refresh</button>}
      >
        <FilterSelect label="Invoices from" value={days} options={DAYS_OPTIONS} onChange={(value) => setDays(value || '90')} />
        <FilterSelect label="Status" value={status} options={STATUS_OPTIONS} onChange={setStatus} />
        <FilterSelect label="Settings" value={setting} options={SETTING_OPTIONS} onChange={setSetting} />
      </FilterBar>
      {error && <div className="alert alert--error" role="alert">{error}</div>}
      {!data && !error ? <div className="table-skeleton" aria-busy="true"><span /><span /><span /><p className="tm-wait">Reading payments from SAP. This can take a minute the first time.</p></div> : data && <>
        <div className="table-scroll"><table>
          <thead><tr><th>Customer</th><th>Invoice</th><th>Amount</th><th>Due date</th><th>Payment</th><th>{mode === 'discount' ? 'Discount' : 'Interest'}</th><th>Action</th></tr></thead>
          <tbody>{pagination.pageRows.map((row) => <tr key={row.invoiceNumber}>
            <td><strong>{row.customerName}</strong><small>{row.customerNumber}</small></td>
            <td><strong>{row.invoiceNumber}</strong><small>{formatDate(row.invoiceDate)}</small></td>
            <td>{money(row.invoiceAmount)}{row.rule && <small>{mode === 'discount' ? `${row.rule.discountPercent}% discount` : `${row.rule.interestPercent}% a year${row.rule.graceDays ? ` · ${row.rule.graceDays} grace days` : ''}`}</small>}</td>
            <td>{formatDate(row.dueDate)}{row.paymentTerms && <small>Terms {row.paymentTerms}</small>}</td>
            <td><StatusCell row={row} /></td>
            <td>{mode === 'discount' ? <DiscountCell row={row} onNavigate={onNavigate} /> : <InterestCell row={row} onNavigate={onNavigate} />}</td>
            <td>{row.assigned && (mode === 'discount' ? (row.discount?.amount ?? 0) > 0 : (row.interest?.charged ?? 0) > 0)
              ? <button className="button button--secondary" type="button" disabled title="Creating notes in SAP is not switched on yet">{noteButton}</button>
              : <span className="tm-none">—</span>}</td>
          </tr>)}</tbody>
        </table>{rows.length === 0 && <div className="empty-table"><strong>{filtersActive ? 'Nothing matches your filters' : 'No invoices in this period'}</strong><p>{filtersActive ? 'Try different filters.' : 'Try a longer period.'}</p></div>}</div>
        <PaginationControls page={pagination.page} pageCount={pagination.pageCount} pageSize={pagination.pageSize} total={pagination.total} noun="invoices" onPageChange={pagination.setPage} onFit={pagination.setFit} />
        <p className="st-muted tm-foot">Read from SAP {data.checkedAt ? formatDateTime(data.checkedAt) : ''}. The payment date is the date SAP posted the payment. Credit and debit notes already issued are not checked yet, so check before creating one.</p>
      </>}
    </section>
  );
}
