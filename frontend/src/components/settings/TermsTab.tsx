import { useCallback, useEffect, useMemo, useState } from 'react';
import { apiRequest } from '../../lib/api';
import { toMessage } from '../../lib/format';
import type { TermsCustomer } from '../../types';
import { FilterBar, FilterSelect, matchesSearch } from '../FilterBar';
import { PaginationControls, usePagination } from '../PaginationControls';
import { Card, LiveNote, Pill, Skeleton } from './ui';

type Data = { customers: TermsCustomer[] };
type Section = 'discount' | 'interest';
const SET_OPTIONS = [{ value: 'set', label: 'Set' }, { value: 'missing', label: 'Not set yet' }];
const hasDiscount = (item: TermsCustomer) => item.rule?.discountPercent != null;
const hasInterest = (item: TermsCustomer) => item.rule?.interestPercent != null;

/** Cash discount and late-payment interest for each customer. They are set separately, with a bulk way to set many at once. */
export function TermsTab() {
  const [data, setData] = useState<Data | null>(null);
  const [error, setError] = useState('');
  const [search, setSearch] = useState('');
  const [discountFilter, setDiscountFilter] = useState('');
  const [interestFilter, setInterestFilter] = useState('');
  const [picked, setPicked] = useState<Set<string>>(() => {
    const first = window.sessionStorage.getItem('terms-preselect');
    window.sessionStorage.removeItem('terms-preselect');
    return new Set(first ? [first] : []);
  });
  const [discount, setDiscount] = useState('');
  const [interest, setInterest] = useState('');
  const [grace, setGrace] = useState('0');
  const [pasted, setPasted] = useState('');
  const [busy, setBusy] = useState<Section | null>(null);
  const [confirmRemove, setConfirmRemove] = useState<Section | null>(null);
  const [saved, setSaved] = useState('');
  const [failure, setFailure] = useState('');

  const load = useCallback(async () => {
    try { setData(await apiRequest<Data>('/payment-terms/customers')); setError(''); } catch (problem) { setError(toMessage(problem)); }
  }, []);
  useEffect(() => { void load(); }, [load]);

  const customers = data?.customers ?? [];
  const byNumber = useMemo(() => new Map(customers.map((item) => [item.customerNumber, item])), [customers]);
  const rows = useMemo(() => customers.filter((item) => matchesSearch(search, item.name, item.customerNumber)
    && (!discountFilter || (discountFilter === 'set') === hasDiscount(item))
    && (!interestFilter || (interestFilter === 'set') === hasInterest(item))), [customers, search, discountFilter, interestFilter]);
  const pagination = usePagination(rows, 'terms-customers', `${search}|${discountFilter}|${interestFilter}`);
  const discountCount = customers.filter(hasDiscount).length;
  const interestCount = customers.filter(hasInterest).length;

  // Choosing a single customer shows the rates they already have, ready to change.
  useEffect(() => {
    if (picked.size !== 1) return;
    const rule = byNumber.get([...picked][0]!)?.rule;
    if (rule?.discountPercent != null) setDiscount(String(rule.discountPercent));
    if (rule?.interestPercent != null) { setInterest(String(rule.interestPercent)); setGrace(String(rule.graceDays ?? 0)); }
  }, [picked, byNumber]);

  const discountValue = Number(discount), interestValue = Number(interest), graceValue = Number(grace);
  const discountProblem = discount.trim() === '' || !(discountValue >= 0 && discountValue <= 100) ? 'Enter a discount from 0 to 100.' : '';
  const interestProblem = interest.trim() === '' || !(interestValue >= 0 && interestValue <= 100) ? 'Enter a yearly interest from 0 to 100.'
    : !Number.isInteger(graceValue) || graceValue < 0 || graceValue > 365 ? 'Grace days must be a whole number from 0 to 365.' : '';
  const chosen = [...picked].map((number) => byNumber.get(number)).filter((item): item is TermsCustomer => Boolean(item));
  const chosenWith = { discount: chosen.filter(hasDiscount).length, interest: chosen.filter(hasInterest).length };

  function reset() { setSaved(''); setFailure(''); setConfirmRemove(null); }
  function toggle(number: string) {
    reset();
    setPicked((current) => { const next = new Set(current); if (next.has(number)) next.delete(number); else next.add(number); return next; });
  }
  const allShown = rows.length > 0 && rows.every((item) => picked.has(item.customerNumber));
  function toggleAll() {
    reset();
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

  const who = (count: number) => `${count} ${count === 1 ? 'customer' : 'customers'}`;
  async function apply(section: Section) {
    setBusy(section); reset();
    try {
      const body = section === 'discount' ? { discount: { percent: discountValue } } : { interest: { percent: interestValue, graceDays: graceValue } };
      const result = await apiRequest<{ assigned: number }>('/payment-terms/rules/customers', { method: 'PUT', body: JSON.stringify({ customers: [...picked], ...body }) });
      await load();
      setSaved(`${section === 'discount' ? 'Discount' : 'Interest'} saved for ${who(result.assigned)}. ${section === 'discount' ? 'They now show amounts on the Early-payment discounts page.' : 'They now show amounts on the Late-payment interest page.'}`);
      setPicked(new Set());
    } catch (problemFound) { setFailure(toMessage(problemFound)); } finally { setBusy(null); }
  }
  async function remove(section: Section) {
    setBusy(section); reset();
    try {
      await apiRequest('/payment-terms/rules/remove', { method: 'POST', body: JSON.stringify({ customers: [...picked], sections: [section] }) });
      await load();
      setSaved(`${section === 'discount' ? 'Discount' : 'Interest'} removed for ${who(chosenWith[section])}. They show "Add settings" again on that page.`);
      setPicked(new Set());
    } catch (problemFound) { setFailure(toMessage(problemFound)); } finally { setBusy(null); }
  }

  if (error) return <LiveNote tone="bad">{error}</LiveNote>;
  if (!data) return <Skeleton rows={4} />;

  function sectionActions(section: Section, problem: string) {
    const name = section === 'discount' ? 'discount' : 'interest';
    return <div className="tm-actions">
      <button className="button button--primary" type="button" disabled={busy !== null || picked.size === 0 || Boolean(problem)} onClick={() => void apply(section)}>{busy === section ? 'Saving…' : `Apply ${name} to ${picked.size}`}</button>
      {chosenWith[section] > 0 && confirmRemove !== section && <button className="button button--secondary" type="button" disabled={busy !== null} onClick={() => setConfirmRemove(section)}>Remove {name}</button>}
      {confirmRemove === section && <>
        <span className="st-muted">Remove the {name} for {who(chosenWith[section])}?</span>
        <button className="button button--secondary" type="button" disabled={busy !== null} onClick={() => setConfirmRemove(null)}>Keep</button>
        <button className="button button--primary" type="button" disabled={busy !== null} onClick={() => void remove(section)}>Remove</button>
      </>}
    </div>;
  }

  return (
    <div className="st-stack">
      <Card title="Discount and interest for each customer" description="The discount and the interest are set separately, so a customer can have one, both or neither. Only customers with a setting show amounts on the matching page.">
        <ul className="tm-rules">
          <li><strong>Discount</strong> is a percentage of the money paid on or before the due date in SAP. It shows on the Early-payment discounts page.</li>
          <li><strong>Interest</strong> is simple interest per year on money paid after the due date, counted by the day over 365. It shows on the Late-payment interest page.</li>
          <li><strong>Grace days</strong> belong to the interest: days after the due date with no interest. Interest then counts only the days beyond them.</li>
        </ul>
        <p className="st-muted">{discountCount} of {customers.length} customers have a discount set. {interestCount} have interest set.</p>
      </Card>

      <Card title={picked.size === 0 ? 'Choose customers' : `${who(picked.size)} chosen`}
        description={picked.size === 0 ? 'Tick customers in the list below, or paste customer numbers. Then set the discount, the interest, or both, each with its own button.' : 'Set the discount and the interest separately. A setting you do not apply is left as it was.'}>
        <div className="tm-sections">
          <div className="tm-section">
            <h3>Cash discount</h3>
            <label className="field"><span>Discount %</span><input type="number" min={0} max={100} step="0.01" inputMode="decimal" value={discount} disabled={busy !== null} onChange={(event) => { setDiscount(event.target.value); reset(); }} /><small>Of money paid by the due date</small></label>
            {picked.size > 0 && discountProblem && <small className="text-danger">{discountProblem}</small>}
            {sectionActions('discount', discountProblem)}
          </div>
          <div className="tm-section">
            <h3>Late-payment interest</h3>
            <div className="tm-pair">
              <label className="field"><span>Interest % a year</span><input type="number" min={0} max={100} step="0.01" inputMode="decimal" value={interest} disabled={busy !== null} onChange={(event) => { setInterest(event.target.value); reset(); }} /><small>On money paid late</small></label>
              <label className="field"><span>Grace days</span><input type="number" min={0} max={365} step={1} inputMode="numeric" value={grace} disabled={busy !== null} onChange={(event) => { setGrace(event.target.value); reset(); }} /><small>No interest for these days</small></label>
            </div>
            {picked.size > 0 && interestProblem && <small className="text-danger">{interestProblem}</small>}
            {sectionActions('interest', interestProblem)}
          </div>
        </div>
        {picked.size > 0 && <button className="text-button" type="button" disabled={busy !== null} onClick={() => { setPicked(new Set()); reset(); }}>Clear selection</button>}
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
        <FilterBar search={search} searchPlaceholder="Search customer name or number" onSearchChange={setSearch} active={Boolean(search || discountFilter || interestFilter)}
          onClear={() => { setSearch(''); setDiscountFilter(''); setInterestFilter(''); }}>
          <FilterSelect label="Discount" value={discountFilter} options={SET_OPTIONS} onChange={setDiscountFilter} />
          <FilterSelect label="Interest" value={interestFilter} options={SET_OPTIONS} onChange={setInterestFilter} />
        </FilterBar>
        <div className="table-scroll"><table>
          <thead><tr>
            <th className="select-cell"><input type="checkbox" aria-label={`Select all ${rows.length} customers shown`} checked={allShown} disabled={rows.length === 0} onChange={toggleAll} /></th>
            <th>Customer</th><th>Discount</th><th>Interest a year</th><th>Grace days</th>
          </tr></thead>
          <tbody>{pagination.pageRows.map((item) => <tr key={item.customerNumber} className="row-clickable" onClick={() => toggle(item.customerNumber)}>
            <td className="select-cell" onClick={(event) => event.stopPropagation()}><input type="checkbox" aria-label={`Select ${item.name}`} checked={picked.has(item.customerNumber)} onChange={() => toggle(item.customerNumber)} /></td>
            <td><strong>{item.name}</strong><small>{item.customerNumber}</small></td>
            <td>{hasDiscount(item) ? <><strong>{item.rule!.discountPercent}%</strong> <Pill tone="ok">Set</Pill></> : <Pill tone="off">Not set</Pill>}</td>
            <td>{hasInterest(item) ? <><strong>{item.rule!.interestPercent}%</strong> <Pill tone="ok">Set</Pill></> : <Pill tone="off">Not set</Pill>}</td>
            <td>{hasInterest(item) ? item.rule!.graceDays ?? 0 : '—'}</td>
          </tr>)}</tbody>
        </table>{rows.length === 0 && <div className="empty-table"><strong>No customers</strong><p>Nothing matches your search.</p></div>}</div>
        <PaginationControls page={pagination.page} pageCount={pagination.pageCount} pageSize={pagination.pageSize} total={pagination.total} noun="customers" onPageChange={pagination.setPage} onFit={pagination.setFit} />
        {rows.length > 0 && <p className="st-muted tm-foot">The box at the top of the table selects all {rows.length} customers that match, not only this page.</p>}
      </Card>
    </div>
  );
}
