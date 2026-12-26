import { AlertTriangle, ChevronRight } from 'lucide-react';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { apiRequest } from '../lib/api';
import { formatDate, formatRupees, toMessage } from '../lib/format';
import type { TermsCustomer, TermsInvoice, TermsList, TermsStatus } from '../types';
import { FilterBar, FilterSelect, matchesSearch } from './FilterBar';
import { PaginationControls, usePagination } from './PaginationControls';
import { RatesPanel, type RateSection } from './RatesPanel';
import { TermsInvoicePanel } from './TermsInvoicePanel';

const PERIODS = ['30', '60', '90', '180'];
const STATUS: Record<TermsStatus, { label: string; tone: 'good' | 'late' | 'bad' | 'quiet' }> = {
  paid_on_time: { label: 'Paid on time', tone: 'good' }, paid_late: { label: 'Paid late', tone: 'late' }, part_paid: { label: 'Part paid', tone: 'late' },
  not_due: { label: 'Not due yet', tone: 'quiet' }, overdue: { label: 'Overdue', tone: 'bad' },
  settled_other: { label: 'Settled without payment', tone: 'quiet' }, no_due_date: { label: 'No due date', tone: 'quiet' },
};
const STATUS_OPTIONS = (Object.keys(STATUS) as TermsStatus[]).map((value) => ({ value, label: STATUS[value].label }));
const days = (count: number) => `${count} ${count === 1 ? 'day' : 'days'}`;
const count = (value: number, noun: string) => `${value.toLocaleString('en-IN')} ${noun}${value === 1 ? '' : 's'}`;

type View = 'final' | 'pending' | 'missing' | 'all';
const finalOf = (row: TermsInvoice, mode: RateSection) => (mode === 'discount' ? row.discount?.amount : row.interest?.charged) ?? 0;
const pendingOf = (row: TermsInvoice, mode: RateSection) => (mode === 'discount' ? row.discount?.stillPossible : row.interest?.estimate) ?? 0;
const countable = (row: TermsInvoice) => row.status !== 'settled_other' && row.status !== 'no_due_date';
const isMissing = (row: TermsInvoice, mode: RateSection) => countable(row) && !(mode === 'discount' ? row.discountSet : row.interestSet);
const inView = (row: TermsInvoice, view: View, mode: RateSection) => view === 'all' || (view === 'final' ? finalOf(row, mode) > 0 : view === 'pending' ? pendingOf(row, mode) > 0 : isMissing(row, mode));
const asCustomer = (row: TermsInvoice): TermsCustomer => ({ customerNumber: row.customerNumber, name: row.customerName, rule: row.rule });

/** Loads the invoice list; SAP can take a while the first time, so it asks again until the list is ready. */
export function useTermsList(period: string) {
  const [data, setData] = useState<TermsList | null>(null);
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(true);
  const timer = useRef<number | undefined>(undefined);
  const latest = useRef(0);

  const load = useCallback(async () => {
    // Only the newest request may fill the page, so a slow answer for another period cannot replace it.
    const mine = ++latest.current;
    window.clearTimeout(timer.current);
    setLoading(true); setError('');
    try {
      const result = await apiRequest<TermsList>(`/payment-terms/invoices?days=${period}`);
      if (mine !== latest.current) return;
      if (result.ready) { setData(result); setLoading(false); }
      else timer.current = window.setTimeout(() => void load(), 4000);
    } catch (failure) {
      if (mine === latest.current) { setError(toMessage(failure)); setLoading(false); }
    }
  }, [period]);

  useEffect(() => { setData(null); void load(); return () => { latest.current += 1; window.clearTimeout(timer.current); }; }, [load]);
  return { data, error, loading, reload: load };
}

/** The list on both pages: four totals that also choose what is listed, then the invoices. */
export function TermsInvoices({ mode, period, onPeriod, list }: { mode: RateSection; period: string; onPeriod: (period: string) => void; list: ReturnType<typeof useTermsList> }) {
  const { data, error, reload } = list;
  const isDiscount = mode === 'discount';
  const [picked, setPicked] = useState<View | null>(null);
  const [search, setSearch] = useState('');
  const [status, setStatus] = useState('');
  const [opened, setOpened] = useState<string | null>(null);
  const [rating, setRating] = useState<TermsCustomer[] | null>(null);
  const [saved, setSaved] = useState('');

  const matching = useMemo(() => (data?.rows ?? []).filter((row) => matchesSearch(search, row.customerName, row.customerNumber, row.invoiceNumber) && (!status || row.status === status)), [data, search, status]);
  const totals = useMemo(() => {
    const final = matching.filter((row) => finalOf(row, mode) > 0), pending = matching.filter((row) => pendingOf(row, mode) > 0), missing = matching.filter((row) => isMissing(row, mode));
    return {
      final: final.length, finalSum: final.reduce((sum, row) => sum + finalOf(row, mode), 0),
      pending: pending.length, pendingSum: pending.reduce((sum, row) => sum + pendingOf(row, mode), 0),
      missing: missing.length, missingCustomers: [...new Map(missing.map((row) => [row.customerNumber, asCustomer(row)])).values()],
    };
  }, [matching, mode]);
  // Opens on the money when there is any, otherwise on everything.
  const anyFinal = useMemo(() => (data?.rows ?? []).some((row) => finalOf(row, mode) > 0), [data, mode]);
  const view: View = picked ?? (anyFinal ? 'final' : 'all');
  const rows = useMemo(() => matching.filter((row) => inView(row, view, mode)).sort((a, b) => {
    const byMoney = view === 'final' ? finalOf(b, mode) - finalOf(a, mode) : view === 'pending' ? pendingOf(b, mode) - pendingOf(a, mode) : 0;
    return byMoney || (b.dueDate ?? '').localeCompare(a.dueDate ?? '') || a.invoiceNumber.localeCompare(b.invoiceNumber);
  }), [matching, view, mode]);
  const pagination = usePagination(rows, `terms-${mode}`, `${mode}|${period}|${view}|${search}|${status}`);
  const openRow = opened ? data?.rows.find((row) => row.invoiceNumber === opened) : undefined;

  if (error && !data) return <div className="alert alert--error" role="alert">{error}</div>;
  if (!data) return <div className="tm" aria-busy="true"><div className="tm-tiles tm-tiles--wait"><span /><span /><span /><span /></div><p className="tm-wait" role="status">Reading payments from SAP. The first time can take a minute.</p><div className="table-skeleton"><span /><span /><span /></div></div>;

  const tiles: Array<{ view: View; label: string; value: string; note: string }> = [
    { view: 'final', label: isDiscount ? 'Discount earned' : 'Interest to charge', value: formatRupees(totals.finalSum), note: count(totals.final, 'invoice') },
    { view: 'pending', label: isDiscount ? 'Can still be earned' : 'Building up, unpaid', value: formatRupees(totals.pendingSum), note: count(totals.pending, 'invoice') },
    { view: 'missing', label: 'No rate set', value: count(totals.missingCustomers.length, 'customer'), note: count(totals.missing, 'invoice') },
    { view: 'all', label: 'All invoices', value: matching.length.toLocaleString('en-IN'), note: `Last ${period} days` },
  ];
  const filtered = Boolean(search || status);

  return (
    <section className="list-section tm">
      <div className="tm-tiles" role="group" aria-label="Choose what to list">
        {tiles.map((tile) => <button key={tile.view} type="button" className={`tm-tile tm-tile--${tile.view}`} aria-pressed={view === tile.view} onClick={() => setPicked(tile.view)}>
          <span>{tile.label}</span><strong>{tile.value}</strong><small>{tile.note}</small>
        </button>)}
      </div>

      <FilterBar search={search} searchPlaceholder="Search customer or invoice" onSearchChange={setSearch} active={filtered} onClear={() => { setSearch(''); setStatus(''); }}
        trailing={view === 'missing' && totals.missingCustomers.length > 1 ? <button className="button button--primary tm-small" type="button" onClick={() => setRating(totals.missingCustomers)}>Set rate for all {totals.missingCustomers.length.toLocaleString('en-IN')}</button> : undefined}>
        <label className="filter-select"><span className="sr-only">Period</span><select value={period} onChange={(event) => onPeriod(event.target.value)}>{PERIODS.map((value) => <option key={value} value={value}>Last {value} days</option>)}</select></label>
        <FilterSelect label="Payment" value={status} options={STATUS_OPTIONS} onChange={setStatus} />
      </FilterBar>
      {error && <div className="alert alert--error" role="alert">{error}</div>}
      {saved && <p className="tm-saved" role="status">{saved}</p>}

      <div className="table-scroll"><table className="tm-table">
        <thead><tr><th>Customer</th><th>Invoice</th><th className="tm-right">Amount</th><th>Due date</th><th>Payment</th><th className="tm-right">{isDiscount ? 'Discount' : 'Interest'}</th><th><span className="sr-only">Action</span></th></tr></thead>
        <tbody>{pagination.pageRows.map((row) => <tr key={row.invoiceNumber} className="row-clickable" onClick={() => setOpened(row.invoiceNumber)}>
          <td className="tm-customer"><strong title={row.customerName}>{row.customerName}</strong><small>{row.customerNumber}</small></td>
          <td><button className="row-link" type="button" aria-label={`Show details for invoice ${row.invoiceNumber}`} onClick={(event) => { event.stopPropagation(); setOpened(row.invoiceNumber); }}>{row.invoiceNumber}</button><small>{formatDate(row.invoiceDate)}</small></td>
          <td className="tm-right">{formatRupees(row.invoiceAmount)}</td>
          <td>{formatDate(row.dueDate)}</td>
          <td><Payment row={row} today={data.today} /></td>
          <td className="tm-right"><Amount row={row} mode={mode} /></td>
          <td className="tm-act" onClick={(event) => event.stopPropagation()}>
            {isMissing(row, mode) ? <button className="button button--secondary tm-small" type="button" onClick={() => setRating([asCustomer(row)])}>Set rate</button>
              : finalOf(row, mode) > 0 ? <button className="button button--secondary tm-small" type="button" disabled title="Creating notes in SAP is not available yet">{isDiscount ? 'Create credit note' : 'Create debit note'}</button>
                : <ChevronRight size={16} aria-hidden="true" />}
          </td>
        </tr>)}</tbody>
      </table>{rows.length === 0 && <div className="empty-table"><strong>{filtered ? 'Nothing matches your search' : view === 'final' ? (isDiscount ? 'No discount earned in this period' : 'No interest to charge in this period') : view === 'missing' ? 'Every customer here has a rate' : 'No invoices here'}</strong><p>{filtered ? 'Clear the filters to see everything.' : 'Try a longer period or another total above.'}</p></div>}</div>
      <PaginationControls page={pagination.page} pageCount={pagination.pageCount} pageSize={pagination.pageSize} total={pagination.total} noun="invoices" onPageChange={pagination.setPage} onFit={pagination.setFit} />

      {openRow && !rating && <TermsInvoicePanel row={openRow} mode={mode} onClose={() => setOpened(null)} onSetRate={() => setRating([asCustomer(openRow)])} />}
      {rating && <RatesPanel customers={rating} start={mode} onClose={() => setRating(null)} onSaved={(message) => { setRating(null); setSaved(message); void reload(); }} />}
    </section>
  );
}

function Payment({ row, today }: { row: TermsInvoice; today: string }) {
  const { label, tone } = STATUS[row.status];
  const left = row.dueDate ? Math.round((Date.parse(row.dueDate) - Date.parse(today)) / 86_400_000) : 0;
  const note = row.status === 'paid_on_time' ? formatDate(row.lastPaymentDate)
    : row.status === 'paid_late' ? `${formatDate(row.lastPaymentDate)} · ${days(row.lateDays)} late`
      : row.status === 'part_paid' ? `${formatRupees(row.outstanding)} left${row.daysOverdue ? ` · ${days(row.daysOverdue)} overdue` : ''}`
        : row.status === 'overdue' ? days(row.daysOverdue)
          : row.status === 'not_due' ? (left === 0 ? 'Due today' : `${days(left)} left`) : '';
  return <>
    <span className={`tm-status tm-status--${tone}`}>{label}</span>
    {row.review && countable(row) && <span className="tm-check" title={row.review}><AlertTriangle size={13} aria-hidden="true" /> Check</span>}
    {note && <small>{note}</small>}
  </>;
}

function Amount({ row, mode }: { row: TermsInvoice; mode: RateSection }) {
  const final = finalOf(row, mode), pending = pendingOf(row, mode);
  if (!countable(row)) return <span className="tm-none">–</span>;
  if (isMissing(row, mode)) return <span className="tm-none">No rate</span>;
  const rate = mode === 'discount' ? `${row.rule?.discountPercent}%` : `${row.rule?.interestPercent}% a year`;
  if (final > 0) return <><strong className="tm-amount">{formatRupees(final)}</strong><small>{pending > 0 ? `+ ${formatRupees(pending)} ${mode === 'discount' ? 'possible' : 'building up'}` : rate}</small></>;
  if (pending > 0) return <><strong className="tm-amount tm-amount--soft">{formatRupees(pending)}</strong><small>{mode === 'discount' ? 'if paid on time' : 'so far'}</small></>;
  return <><span className="tm-none">None</span><small>{rate}</small></>;
}
