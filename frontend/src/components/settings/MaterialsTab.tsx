import { useCallback, useEffect, useMemo, useState } from 'react';
import { RefreshCw } from 'lucide-react';
import { apiRequest } from '../../lib/api';
import { toMessage, formatDateTime, formatRelative } from '../../lib/format';
import { FilterBar, FilterSelect, matchesSearch } from '../FilterBar';
import { PaginationControls, usePagination } from '../PaginationControls';
import { SidePanel } from '../SidePanel';
import { LiveNote, Pill, Skeleton } from './ui';

type Material = { code: string; description: string; group: string; type: string; unit: string; enabled: boolean; source: string; updatedAt: string | null };
const TYPE_LABELS: Record<string, string> = { ZFG: 'Finished goods', ZSFG: 'Semi-finished', ZBYP: 'By-product', ZRM: 'Raw material' };
const typeLabel = (type: string) => TYPE_LABELS[type] ?? type;
type Directory = { items: Material[]; directoryError: string | null; checkedAt: string | null; mode: string; note: string };

export function MaterialsTab() {
  const [data, setData] = useState<Directory | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [search, setSearch] = useState('');
  const [status, setStatus] = useState('');
  const [type, setType] = useState('');
  const [selected, setSelected] = useState<Material | null>(null);
  const [confirmed, setConfirmed] = useState(false);
  const [busy, setBusy] = useState(false);
  const load = useCallback(async (refresh = false, exactCode?: string) => {
    setLoading(true); setError('');
    try {
      const params = new URLSearchParams();
      if (refresh) params.set('refresh', 'true');
      if (exactCode) params.set('code', exactCode);
      setData(await apiRequest<Directory>(`/messaging/tmt-materials?${params}`));
      if (exactCode) { setSearch(exactCode); setStatus(''); }
    } catch (failure) { setError(toMessage(failure)); }
    finally { setLoading(false); }
  }, []);
  useEffect(() => { void load(); }, [load]);
  const filtered = useMemo(() => (data?.items ?? []).filter(row =>
    (!status || (status === 'on') === row.enabled) && (!type || row.type === type) && matchesSearch(search, row.code, row.description, row.group, typeLabel(row.type))), [data, status, type, search]);
  const typeOptions = useMemo(() => [...new Set((data?.items ?? []).map(row => row.type).filter(Boolean))].sort().map(value => ({ value, label: typeLabel(value) })), [data]);
  const paging = usePagination(filtered, 'tmt-materials', `${status}|${type}|${search}`, 25);
  async function save() {
    if (!selected || !confirmed) return;
    setBusy(true); setError('');
    try {
      await apiRequest(`/messaging/tmt-materials/${encodeURIComponent(selected.code)}`, { method: 'PUT', body: JSON.stringify({
        enabled: !selected.enabled, expectedEnabled: selected.enabled, confirmMaterial: selected.code, acknowledgePending: confirmed,
      }) });
      setNotice(`${selected.code} is now ${selected.enabled ? 'Off' : 'On'}.`);
      setSelected(null); await load();
    } catch (failure) { setError(toMessage(failure)); }
    finally { setBusy(false); }
  }
  return <div className="st-section">
    {notice && <LiveNote>{notice}</LiveNote>}{error && <LiveNote tone="bad">{error}</LiveNote>}
    {data?.directoryError && <div className="alert alert--error">{data.directoryError}</div>}
    {data && data.mode !== 'dashboard' && <LiveNote tone="bad">Dashboard product controls are not active. Changes are locked.</LiveNote>}
    <section className="st-card st-card--list">
      <FilterBar search={search} searchPlaceholder="Search by code, description or group" onSearchChange={setSearch} active={Boolean(search || status || type)} onClear={() => { setSearch(''); setStatus(''); setType(''); }} trailing={(
        <>
          {data?.checkedAt && <span className="st-muted st-asof">Read from SAP {formatRelative(data.checkedAt)}</span>}
          <button type="button" className="button button--secondary st-sm" disabled={loading || busy} onClick={() => void load(true)}><RefreshCw size={13} className={loading ? 'spin' : ''} aria-hidden="true" /> Refresh</button>
        </>
      )}>
        <FilterSelect label="Status" value={status} onChange={setStatus} options={[{ value: 'on', label: 'On' }, { value: 'off', label: 'Off' }]} />
        <FilterSelect label="Type" value={type} onChange={setType} options={typeOptions} />
      </FilterBar>
      {loading ? <Skeleton rows={5} /> : !paging.total ? (
        <div className="empty-table">
          <strong>No matching products</strong>
          {/^[A-Za-z0-9-]{3,40}$/.test(search.trim())
            ? <button type="button" className="st-link" disabled={loading} onClick={() => void load(false, search.trim().toUpperCase())}>Look up “{search.trim().toUpperCase()}” in SAP →</button>
            : <p>Try a different search.</p>}
        </div>
      ) : (
        <>
          <div className="st-cust-head st-prod-head" aria-hidden="true">
            <span>Product</span><span>Type</span><span>Group</span><span>Status</span><span>Last changed</span><span />
          </div>
          <ul className="st-cust-list">
            {paging.pageRows.map(row => (
              <li key={row.code} className="st-cust st-prod">
                <div className="st-cust__who">
                  <span className="st-avatar" aria-hidden="true">{(row.group || row.code).slice(0, 2).toUpperCase()}</span>
                  <div><strong>{row.description || row.code}</strong><small>SAP {row.code}</small></div>
                </div>
                <div className="st-cust__cell" data-label="Type">{row.type ? typeLabel(row.type) : '—'}</div>
                <div className="st-cust__cell" data-label="Group">{row.group || '—'}</div>
                <div className="st-cust__cell" data-label="Status">
                  <Pill tone={row.enabled ? 'ok' : 'off'}>{row.enabled ? 'On' : 'Off'}</Pill>
                  {row.source === 'server_default' && <small>Existing server approval</small>}
                </div>
                <div className="st-cust__cell" data-label="Last changed">{row.updatedAt ? formatDateTime(row.updatedAt) : '—'}</div>
                <div className="st-cust__actions">
                  <button type="button" className={row.enabled ? 'button button--secondary st-sm' : 'button button--primary st-sm'} disabled={data?.mode !== 'dashboard' || busy} onClick={() => { setSelected(row); setConfirmed(false); setError(''); }}>{row.enabled ? 'Turn off' : 'Turn on'}</button>
                </div>
              </li>
            ))}
          </ul>
          <PaginationControls {...paging} noun="products" onPageChange={paging.setPage} onPageSizeChange={paging.setPageSize} />
        </>
      )}
    </section>
    {selected && (
      <SidePanel
        title={`${selected.enabled ? 'Turn off' : 'Turn on'} this product?`}
        subtitle={`SAP ${selected.code}`}
        busy={busy}
        onClose={() => setSelected(null)}
        footer={(
          <>
            <button className="button button--secondary" type="button" disabled={busy} onClick={() => setSelected(null)}>Cancel</button>
            <button className={selected.enabled ? 'button button--danger' : 'button button--primary'} type="button" disabled={busy || !confirmed} onClick={() => void save()}>
              {busy ? 'Saving…' : selected.enabled ? 'Turn off' : 'Turn on'}
            </button>
          </>
        )}
      >
        <dl className="pm-facts">
          <div><dt>Product</dt><dd>{selected.description || 'No description'}</dd></div>
          <div><dt>Code</dt><dd className="mono">{selected.code}</dd></div>
          <div><dt>Group</dt><dd>{selected.group || '—'}{selected.type ? ` · ${typeLabel(selected.type)}` : ''}</dd></div>
          <div><dt>Now</dt><dd><Pill tone={selected.enabled ? 'ok' : 'off'}>{selected.enabled ? 'On' : 'Off'}</Pill></dd></div>
        </dl>
        <p className="pm-effect">
          {selected.enabled
            ? 'Unsent messages with this product are blocked at the next check, including reminders and manager copies.'
            : 'Messages with this product can be sent, and skipped or queued documents may go out on the next check. Customer approval and the 20 October 2026 cut-off still apply.'}
        </p>
        <label className="st-approval-check"><input type="checkbox" checked={confirmed} disabled={busy} onChange={event => setConfirmed(event.target.checked)} /> I’ve checked this product and understand the effect on pending documents.</label>
        {error && <LiveNote tone="bad">{error}</LiveNote>}
      </SidePanel>
    )}
  </div>;
}
