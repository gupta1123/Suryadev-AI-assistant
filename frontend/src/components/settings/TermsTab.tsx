import { useCallback, useEffect, useMemo, useState } from 'react';
import { apiRequest } from '../../lib/api';
import { toMessage } from '../../lib/format';
import type { TermsCustomer } from '../../types';
import { FilterBar, FilterSelect, matchesSearch } from '../FilterBar';
import { PaginationControls, usePagination } from '../PaginationControls';
import { Card, LiveNote, Pill, Skeleton } from './ui';

type Data = { customers: TermsCustomer[]; updatedAt: string | null };
const FILTER_OPTIONS = [{ value: 'set', label: 'Settings added' }, { value: 'missing', label: 'Not set yet' }];

/** Discount and interest rates for each customer, with a bulk way to set many at once. */
export function TermsTab() {
  const [data, setData] = useState<Data | null>(null);
  const [error, setError] = useState('');
  const [search, setSearch] = useState('');
  const [filter, setFilter] = useState('');
  const [picked, setPicked] = useState<Set<string>>(() => {
    const first = window.sessionStorage.getItem('terms-preselect');
    window.sessionStorage.removeItem('terms-preselect');
    return new Set(first ? [first] : []);
  });
  const [discount, setDiscount] = useState('');
  const [interest, setInterest] = useState('');
  const [grace, setGrace] = useState('0');
  const [pasted, setPasted] = useState('');
  const [busy, setBusy] = useState(false);
  const [confirmRemove, setConfirmRemove] = useState(false);
  const [saved, setSaved] = useState('');
  const [failure, setFailure] = useState('');

  const load = useCallback(async () => {
    try { setData(await apiRequest<Data>('/payment-terms/customers')); setError(''); } catch (problem) { setError(toMessage(problem)); }
  }, []);
  useEffect(() => { void load(); }, [load]);

  const customers = data?.customers ?? [];
  const byNumber = useMemo(() => new Map(customers.map((item) => [item.customerNumber, item])), [customers]);
  const rows = useMemo(() => customers.filter((item) => matchesSearch(search, item.name, item.customerNumber)
    && (!filter || (filter === 'set') === Boolean(item.rule))), [customers, search, filter]);
  const pagination = usePagination(rows, 'terms-customers', `${search}|${filter}`);
  const setCount = customers.filter((item) => item.rule).length;

  // Choosing a single customer that already has a rule shows it, ready to change.
  useEffect(() => {
    if (picked.size !== 1) return;
    const rule = byNumber.get([...picked][0]!)?.rule;
    if (rule) { setDiscount(String(rule.discountPercent)); setInterest(String(rule.interestPercent)); setGrace(String(rule.graceDays)); }
  }, [picked, byNumber]);

  const discountValue = Number(discount), interestValue = Number(interest), graceValue = Number(grace);
  const problem = discount.trim() === '' || !(discountValue >= 0 && discountValue <= 100) ? 'Enter a discount from 0 to 100.'
    : interest.trim() === '' || !(interestValue >= 0 && interestValue <= 100) ? 'Enter a yearly interest from 0 to 100.'
      : !Number.isInteger(graceValue) || graceValue < 0 || graceValue > 365 ? 'Grace days must be a whole number from 0 to 365.' : '';
  const chosenWithRule = [...picked].filter((number) => byNumber.get(number)?.rule).length;

  function toggle(number: string) {
    setSaved(''); setConfirmRemove(false);
    setPicked((current) => { const next = new Set(current); if (next.has(number)) next.delete(number); else next.add(number); return next; });
  }
  const allShown = rows.length > 0 && rows.every((item) => picked.has(item.customerNumber));
  function toggleAll() {
    setSaved(''); setConfirmRemove(false);
    setPicked((current) => { const next = new Set(current); for (const item of rows) { if (allShown) next.delete(item.customerNumber); else next.add(item.customerNumber); } return next; });
  }
  function addPasted() {
    const numbers = pasted.split(/[\s,;]+/).filter(Boolean);
    const known = numbers.filter((number) => byNumber.has(number));
    const unknown = numbers.filter((number) => !byNumber.has(number));
    setPicked((current) => new Set([...current, ...known]));
    setPasted('');
    setSaved(known.length ? `Added ${known.length} ${known.length === 1 ? 'customer' : 'customers'} to the selection.${unknown.length ? ` Not found in SAP: ${unknown.slice(0, 8).join(', ')}${unknown.length > 8 ? '…' : ''}.` : ''}` : '');
    setFailure(unknown.length && !known.length ? `None of those numbers were found in SAP: ${unknown.slice(0, 8).join(', ')}.` : '');
  }

  async function apply() {
    setBusy(true); setFailure(''); setSaved('');
    try {
      const result = await apiRequest<{ assigned: number; unknown: string[] }>('/payment-terms/rules/customers', {
        method: 'PUT', body: JSON.stringify({ customers: [...picked], rule: { discountPercent: discountValue, interestPercent: interestValue, graceDays: graceValue } }),
      });
      await load();
      setSaved(`Saved for ${result.assigned} ${result.assigned === 1 ? 'customer' : 'customers'}. They now show amounts on the Early-payment discounts and Late-payment interest pages.`);
      setPicked(new Set());
    } catch (problemFound) { setFailure(toMessage(problemFound)); } finally { setBusy(false); }
  }

  async function remove() {
    setBusy(true); setFailure(''); setSaved('');
    try {
      await apiRequest('/payment-terms/rules/remove', { method: 'POST', body: JSON.stringify({ customers: [...picked] }) });
      await load();
      setSaved(`Settings removed for ${chosenWithRule} ${chosenWithRule === 1 ? 'customer' : 'customers'}. They show "Add settings" again.`);
      setPicked(new Set()); setConfirmRemove(false);
    } catch (problemFound) { setFailure(toMessage(problemFound)); } finally { setBusy(false); }
  }

  if (error) return <LiveNote tone="bad">{error}</LiveNote>;
  if (!data) return <Skeleton rows={4} />;

  return (
    <div className="st-stack">
      <Card title="Discount and interest for each customer" description="Choose customers, enter their rates and apply. Only customers with settings show amounts on the Early-payment discounts and Late-payment interest pages.">
        <ul className="tm-rules">
          <li><strong>Discount</strong> is a percentage of the money paid on or before the due date in SAP.</li>
          <li><strong>Interest</strong> is simple interest per year on money paid after the due date, counted by the day over 365.</li>
          <li><strong>Grace days</strong> are days after the due date with no interest. Interest then counts only the days beyond them.</li>
        </ul>
        <p className="st-muted">{setCount} of {customers.length} customers have settings. The same rates apply to all of a customer's invoices.</p>
      </Card>

      <Card title={picked.size === 0 ? 'Set rates' : `Set rates for ${picked.size} ${picked.size === 1 ? 'customer' : 'customers'}`}
        description={picked.size === 0 ? 'Tick customers in the list below, or paste customer numbers, then enter the rates.' : chosenWithRule > 0 ? `${chosenWithRule} of them already have settings, which will be replaced.` : undefined}>
        <div className="tm-form">
          <label className="field"><span>Discount %</span><input type="number" min={0} max={100} step="0.01" inputMode="decimal" value={discount} disabled={busy} onChange={(event) => { setDiscount(event.target.value); setSaved(''); }} /><small>On time</small></label>
          <label className="field"><span>Interest % a year</span><input type="number" min={0} max={100} step="0.01" inputMode="decimal" value={interest} disabled={busy} onChange={(event) => { setInterest(event.target.value); setSaved(''); }} /><small>Late</small></label>
          <label className="field"><span>Grace days</span><input type="number" min={0} max={365} step={1} inputMode="numeric" value={grace} disabled={busy} onChange={(event) => { setGrace(event.target.value); setSaved(''); }} /><small>No interest for these days</small></label>
        </div>
        {picked.size > 0 && problem && <small className="text-danger">{problem}</small>}
        <div className="tm-actions">
          <button className="button button--primary" type="button" disabled={busy || picked.size === 0 || Boolean(problem)} onClick={() => void apply()}>{busy ? 'Saving…' : `Apply to ${picked.size} ${picked.size === 1 ? 'customer' : 'customers'}`}</button>
          {chosenWithRule > 0 && !confirmRemove && <button className="button button--secondary" type="button" disabled={busy} onClick={() => setConfirmRemove(true)}>Remove settings</button>}
          {confirmRemove && <><span className="st-muted">Remove settings for {chosenWithRule} {chosenWithRule === 1 ? 'customer' : 'customers'}?</span>
            <button className="button button--secondary" type="button" disabled={busy} onClick={() => setConfirmRemove(false)}>Keep</button>
            <button className="button button--primary" type="button" disabled={busy} onClick={() => void remove()}>Remove</button></>}
          {picked.size > 0 && !confirmRemove && <button className="text-button" type="button" disabled={busy} onClick={() => setPicked(new Set())}>Clear selection</button>}
        </div>
        {saved && <LiveNote>{saved}</LiveNote>}
        {failure && <LiveNote tone="bad">{failure}</LiveNote>}
        <details className="st-details st-details--inline">
          <summary>Select by customer numbers</summary>
          <p className="st-muted">Paste customer numbers separated by commas, spaces or new lines.</p>
          <textarea className="tm-paste" rows={3} value={pasted} onChange={(event) => setPasted(event.target.value)} aria-label="Customer numbers to select" />
          <button className="button button--secondary" type="button" disabled={!pasted.trim()} onClick={addPasted}>Add to selection</button>
        </details>
      </Card>

      <Card flush>
        <FilterBar search={search} searchPlaceholder="Search customer name or number" onSearchChange={setSearch} active={Boolean(search || filter)} onClear={() => { setSearch(''); setFilter(''); }}>
          <FilterSelect label="Settings" value={filter} options={FILTER_OPTIONS} onChange={setFilter} />
        </FilterBar>
        <div className="table-scroll"><table>
          <thead><tr>
            <th className="select-cell"><input type="checkbox" aria-label={`Select all ${rows.length} customers shown`} checked={allShown} disabled={rows.length === 0} onChange={toggleAll} /></th>
            <th>Customer</th><th>Discount</th><th>Interest a year</th><th>Grace days</th><th>Status</th>
          </tr></thead>
          <tbody>{pagination.pageRows.map((item) => <tr key={item.customerNumber} className="row-clickable" onClick={() => toggle(item.customerNumber)}>
            <td className="select-cell" onClick={(event) => event.stopPropagation()}><input type="checkbox" aria-label={`Select ${item.name}`} checked={picked.has(item.customerNumber)} onChange={() => toggle(item.customerNumber)} /></td>
            <td><strong>{item.name}</strong><small>{item.customerNumber}</small></td>
            <td>{item.rule ? `${item.rule.discountPercent}%` : '—'}</td>
            <td>{item.rule ? `${item.rule.interestPercent}%` : '—'}</td>
            <td>{item.rule ? item.rule.graceDays : '—'}</td>
            <td>{item.rule ? <Pill tone="ok">Settings added</Pill> : <Pill tone="off">Not set</Pill>}</td>
          </tr>)}</tbody>
        </table>{rows.length === 0 && <div className="empty-table"><strong>No customers</strong><p>Nothing matches your search.</p></div>}</div>
        <PaginationControls page={pagination.page} pageCount={pagination.pageCount} pageSize={pagination.pageSize} total={pagination.total} noun="customers" onPageChange={pagination.setPage} onFit={pagination.setFit} />
        {rows.length > 0 && <p className="st-muted tm-foot">The box at the top of the table selects all {rows.length} customers that match, not only this page.</p>}
      </Card>
    </div>
  );
}
