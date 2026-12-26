import { useCallback, useEffect, useMemo, useState } from 'react';
import { apiRequest } from '../../lib/api';
import { toMessage } from '../../lib/format';
import type { TermsCustomer } from '../../types';
import { FilterBar, FilterSelect, matchesSearch } from '../FilterBar';
import { PaginationControls, usePagination } from '../PaginationControls';
import { RatesPanel } from '../RatesPanel';
import { SidePanel } from '../SidePanel';
import { Card, LiveNote, Skeleton } from './ui';

const SET_OPTIONS = [{ value: 'set', label: 'Set' }, { value: 'missing', label: 'Not set' }];
const hasDiscount = (item: TermsCustomer) => item.rule?.discountPercent != null;
const hasInterest = (item: TermsCustomer) => item.rule?.interestPercent != null;
const people = (count: number) => `${count.toLocaleString('en-IN')} ${count === 1 ? 'customer' : 'customers'}`;

/** Every customer with their discount and interest. Edit one, or tick many and set them together. */
export function TermsTab() {
  const [customers, setCustomers] = useState<TermsCustomer[] | null>(null);
  const [error, setError] = useState('');
  const [search, setSearch] = useState('');
  const [discountFilter, setDiscountFilter] = useState('');
  const [interestFilter, setInterestFilter] = useState('');
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const [editing, setEditing] = useState<TermsCustomer[] | null>(null);
  const [pasting, setPasting] = useState(false);
  const [saved, setSaved] = useState('');

  const load = useCallback(async () => {
    try { setCustomers((await apiRequest<{ customers: TermsCustomer[] }>('/payment-terms/customers')).customers); setError(''); } catch (problem) { setError(toMessage(problem)); }
  }, []);
  useEffect(() => { void load(); }, [load]);

  const rows = useMemo(() => (customers ?? []).filter((item) => matchesSearch(search, item.name, item.customerNumber)
    && (!discountFilter || (discountFilter === 'set') === hasDiscount(item))
    && (!interestFilter || (interestFilter === 'set') === hasInterest(item))), [customers, search, discountFilter, interestFilter]);
  const pagination = usePagination(rows, 'terms-customers', `${search}|${discountFilter}|${interestFilter}`);

  if (error && !customers) return <LiveNote tone="bad">{error}</LiveNote>;
  if (!customers) return <Skeleton rows={4} />;

  const chosen = customers.filter((item) => picked.has(item.customerNumber));
  const pageChosen = pagination.pageRows.length > 0 && pagination.pageRows.every((item) => picked.has(item.customerNumber));
  const allChosen = rows.length > 0 && rows.every((item) => picked.has(item.customerNumber));
  function change(items: TermsCustomer[], add: boolean) {
    setSaved('');
    setPicked((current) => { const next = new Set(current); for (const item of items) { if (add) next.add(item.customerNumber); else next.delete(item.customerNumber); } return next; });
  }

  return (
    <div className="tm">
      <Card title="Customer rates" action={<button className="button button--secondary tm-small" type="button" onClick={() => setPasting(true)}>Paste customer numbers</button>} flush>
        <FilterBar search={search} searchPlaceholder="Search customer name or number" onSearchChange={setSearch} active={Boolean(search || discountFilter || interestFilter)}
          onClear={() => { setSearch(''); setDiscountFilter(''); setInterestFilter(''); }}>
          <FilterSelect label="Discount" value={discountFilter} options={SET_OPTIONS} onChange={setDiscountFilter} />
          <FilterSelect label="Interest" value={interestFilter} options={SET_OPTIONS} onChange={setInterestFilter} />
        </FilterBar>
        {error && <LiveNote tone="bad">{error}</LiveNote>}
        {/* Always takes its place, so ticking a box does not move the list. */}
        <div className={chosen.length ? 'tm-pickbar tm-pickbar--on' : 'tm-pickbar'}>
          {chosen.length === 0 ? <span role="status">{saved || 'Tick customers to set their rates together'}</span> : <>
            <strong>{people(chosen.length)} selected</strong>
            {!allChosen && rows.length > pagination.pageRows.length && <button className="text-button" type="button" onClick={() => change(rows, true)}>Select all {rows.length.toLocaleString('en-IN')}</button>}
            <button className="text-button" type="button" onClick={() => setPicked(new Set())}>Clear</button>
            <button className="button button--primary tm-small" type="button" onClick={() => setEditing(chosen)}>Set rates</button>
          </>}
        </div>
        <div className="table-scroll"><table className="tm-table tm-table--rates">
          <thead><tr>
            <th className="select-cell"><input type="checkbox" aria-label="Select everyone on this page" checked={pageChosen} disabled={rows.length === 0} onChange={() => change(pagination.pageRows, !pageChosen)} /></th>
            <th>Customer</th><th>Early-payment discount</th><th>Late-payment interest</th><th><span className="sr-only">Edit</span></th>
          </tr></thead>
          <tbody>{pagination.pageRows.map((item) => <tr key={item.customerNumber} className={picked.has(item.customerNumber) ? 'row-clickable tm-picked' : 'row-clickable'} onClick={() => change([item], !picked.has(item.customerNumber))}>
            <td className="select-cell" onClick={(event) => event.stopPropagation()}><input type="checkbox" aria-label={`Select ${item.name}`} checked={picked.has(item.customerNumber)} onChange={(event) => change([item], event.target.checked)} /></td>
            <td className="tm-customer"><strong title={item.name}>{item.name}</strong><small>{item.customerNumber}</small></td>
            <td>{hasDiscount(item) ? <strong className="tm-amount">{item.rule!.discountPercent}%</strong> : <span className="tm-none">Not set</span>}</td>
            <td>{hasInterest(item) ? <><strong className="tm-amount">{item.rule!.interestPercent}% a year</strong>{Boolean(item.rule!.graceDays) && <small>{item.rule!.graceDays} grace {item.rule!.graceDays === 1 ? 'day' : 'days'}</small>}</> : <span className="tm-none">Not set</span>}</td>
            <td className="tm-act" onClick={(event) => event.stopPropagation()}><button className="button button--secondary tm-small" type="button" aria-label={`Edit rates for ${item.name}`} onClick={() => setEditing([item])}>{item.rule ? 'Edit' : 'Set rates'}</button></td>
          </tr>)}</tbody>
        </table>{rows.length === 0 && <div className="empty-table"><strong>No customers found</strong><p>Try another name or number.</p></div>}</div>
        <PaginationControls page={pagination.page} pageCount={pagination.pageCount} pageSize={pagination.pageSize} total={pagination.total} noun="customers" onPageChange={pagination.setPage} onFit={pagination.setFit} />
      </Card>
      {pasting && <PastePanel customers={customers} onClose={() => setPasting(false)} onFound={(items) => { setPasting(false); setEditing(items); setPicked(new Set(items.map((item) => item.customerNumber))); }} />}
      {editing && <RatesPanel customers={editing} onClose={() => setEditing(null)} onSaved={(message) => { setEditing(null); setPicked(new Set()); setSaved(message); void load(); }} />}
    </div>
  );
}

/** Finds customers from a pasted list and says straight away which numbers SAP does not have. */
function PastePanel({ customers, onClose, onFound }: { customers: TermsCustomer[]; onClose: () => void; onFound: (items: TermsCustomer[]) => void }) {
  const [text, setText] = useState('');
  const byNumber = useMemo(() => new Map(customers.map((item) => [item.customerNumber, item])), [customers]);
  const numbers = [...new Set(text.split(/[\s,;]+/).filter(Boolean))];
  const found = numbers.map((number) => byNumber.get(number)).filter((item): item is TermsCustomer => Boolean(item));
  const unknown = numbers.filter((number) => !byNumber.has(number));
  return (
    <SidePanel title="Paste customer numbers" subtitle="From Excel, or separated by commas or spaces" onClose={onClose} footer={<>
      <button className="button button--secondary" type="button" onClick={onClose}>Cancel</button>
      <button className="button button--primary" type="button" disabled={found.length === 0} onClick={() => onFound(found)}>{found.length ? `Continue with ${people(found.length)}` : 'Continue'}</button>
    </>}>
      <div className="tm-rates">
        <textarea className="tm-paste" rows={10} value={text} onChange={(event) => setText(event.target.value)} aria-label="Customer numbers" />
        {numbers.length > 0 && <p className="tm-note" role="status">{people(found.length)} found</p>}
        {unknown.length > 0 && <p className="tm-warning"><span>Not in SAP: {unknown.slice(0, 12).join(', ')}{unknown.length > 12 ? ` and ${unknown.length - 12} more` : ''}</span></p>}
      </div>
    </SidePanel>
  );
}
