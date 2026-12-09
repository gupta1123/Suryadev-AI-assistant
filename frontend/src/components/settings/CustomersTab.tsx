import { Info, RefreshCw, Users } from 'lucide-react';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { apiRequest } from '../../lib/api';
import { formatPhone, formatRelative, toMessage } from '../../lib/format';
import type { AutoReminderState, MessagingOverview, SapMasterDirectory } from '../../types';
import { FilterBar, FilterSelect, matchesSearch } from '../FilterBar';
import { PaginationControls, usePagination } from '../PaginationControls';
import { buildCustomerRows, managerSummary, STATUS_PILL, type CustomerRow, type CustomerStatus } from './customer-rows';
import { CustomerPanel, type PanelView } from './CustomerPanel';
import { Pill, Skeleton } from './ui';

type Chip = 'available' | 'enabled' | 'review' | 'off' | 'locked';

const CHIP_LABEL: Record<Chip, string> = {
  available: 'Can be messaged',
  enabled: 'On',
  review: 'Needs review',
  off: 'Off',
  locked: 'Not available',
};

function inChip(chip: Chip, status: CustomerStatus): boolean {
  if (chip === 'available') return status !== 'locked' && status !== 'nophone';
  if (chip === 'locked') return status === 'locked' || status === 'nophone';
  return status === chip;
}

export function CustomersTab({
  messaging,
  messagingError,
  onReload,
}: {
  messaging: MessagingOverview | null;
  messagingError: string;
  onReload: () => Promise<void>;
}) {
  const [directory, setDirectory] = useState<SapMasterDirectory | null>(null);
  const [directoryError, setDirectoryError] = useState('');
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [chip, setChip] = useState<Chip>('available');
  const [search, setSearch] = useState('');
  const [messagingFilter, setMessagingFilter] = useState('');
  const [reminderFilter, setReminderFilter] = useState('');
  const [reminderCustomers, setReminderCustomers] = useState<Set<string>>(new Set());
  const [panel, setPanel] = useState<{ number: string; view: PanelView } | null>(null);

  const load = useCallback(async (refresh = false) => {
    setRefreshing(true);
    try {
      setDirectory(await apiRequest<SapMasterDirectory>(`/customers/sap-masters${refresh ? '?refresh=true' : ''}`));
      setDirectoryError('');
    } catch (failure) {
      setDirectoryError(toMessage(failure));
    } finally {
      setLoading(false);
      setRefreshing(false);
    }
  }, []);
  const loadReminders = useCallback(async () => {
    try {
      const state = await apiRequest<AutoReminderState>('/payment-follow-up/auto');
      setReminderCustomers(new Set(state.customers));
    } catch {
      // The column just shows a dash if this can't be read.
    }
  }, []);
  useEffect(() => { void load(); void loadReminders(); }, [load, loadReminders]);

  const rows = useMemo(() => buildCustomerRows(directory?.items ?? [], messaging), [directory, messaging]);
  const counts = useMemo(() => {
    const result: Record<Chip, number> = { available: 0, enabled: 0, review: 0, off: 0, locked: 0 };
    for (const row of rows) {
      for (const key of Object.keys(result) as Chip[]) if (inChip(key, row.status)) result[key] += 1;
    }
    return result;
  }, [rows]);

  const visible = useMemo(() => rows.filter((row) =>
    inChip(chip, row.status)
    && matchesSearch(search, row.name, row.number, row.phone, row.messaging?.setting?.managerName,
      row.messaging?.managerCopy?.recipient,
      ...(row.sap?.salesAssignments.flatMap((area) => [area.salesGroup, area.salesOffice, area.marketingManagerPhone]) ?? []))
    && (!messagingFilter || (messagingFilter === 'on') === (row.status === 'enabled'))
    && (!reminderFilter || (reminderFilter === 'on') === (row.status === 'enabled' && reminderCustomers.has(row.number))),
  ), [rows, chip, search, messagingFilter, reminderFilter, reminderCustomers]);

  const pagination = usePagination(visible, 'settings-customers', `${chip}|${search}|${messagingFilter}|${reminderFilter}`);
  const panelRow = panel ? rows.find((row) => row.number === panel.number) : undefined;
  const reloadAll = useCallback(async () => { await Promise.all([onReload(), loadReminders()]); }, [onReload, loadReminders]);
  const open = (row: CustomerRow, view: PanelView) => setPanel({ number: row.number, view });

  const chips = (['available', 'enabled', 'review', 'off', 'locked'] as Chip[])
    .filter((key) => key !== 'review' || counts.review > 0 || chip === 'review');
  const showSkeleton = (loading && !directory) || (!messaging && !messagingError && !directory);

  return (
    <div className="st-stack">
      {messagingError && <div className="alert alert--error" role="alert">Customer controls couldn’t be loaded: {messagingError}</div>}
      {messaging?.approvalBlocker && <div className="alert alert--error" role="alert">New-customer approval is unavailable: {messaging.approvalBlocker}</div>}
      {directoryError && (
        <div className="alert alert--error" role="alert">
          {directoryError}{directory ? ' The list below is from the last successful read.' : ' Customers who are already set up are still shown.'}
        </div>
      )}
      {directory && !directory.managerMappingAvailable && (
        <div className="alert alert--info" role="status">
          SAP’s marketing manager list couldn’t be read, so no manager copies are sent. Ask your SAP administrator to check access, then refresh.
        </div>
      )}

      <section className="st-card st-card--list">
        <div className="seg-tabs st-chips" role="group" aria-label="Show customers">
          {chips.map((key) => (
            <button
              key={key}
              type="button"
              aria-pressed={chip === key}
              className={chip === key ? 'seg-tab seg-tab--active' : 'seg-tab'}
              onClick={() => setChip(key)}
            >
              {CHIP_LABEL[key]} <span>{counts[key]}</span>
            </button>
          ))}
        </div>

        <FilterBar
          search={search}
          searchPlaceholder="Search by name, code or number"
          onSearchChange={setSearch}
          active={Boolean(search || messagingFilter || reminderFilter)}
          onClear={() => { setSearch(''); setMessagingFilter(''); setReminderFilter(''); }}
          trailing={(
            <>
              {directory && <span className="st-muted st-asof">Read from SAP {formatRelative(directory.checkedAt)}</span>}
              <button type="button" className="button button--secondary st-sm" disabled={refreshing} onClick={() => void load(true).then(reloadAll)}>
                <RefreshCw size={13} className={refreshing ? 'spin' : ''} aria-hidden="true" /> {refreshing ? 'Reading SAP…' : 'Refresh'}
              </button>
            </>
          )}
        >
          <FilterSelect label="Invoices & memos" value={messagingFilter} options={[{ value: 'on', label: 'On' }, { value: 'off', label: 'Off' }]} onChange={setMessagingFilter} />
          <FilterSelect label="Payment reminders" value={reminderFilter} options={[{ value: 'on', label: 'On' }, { value: 'off', label: 'Off' }]} onChange={setReminderFilter} />
        </FilterBar>

        {chip === 'locked' && (
          <p className="st-callout"><Info size={15} aria-hidden="true" /> Can’t be turned on yet: no number in SAP.</p>
        )}

        {showSkeleton ? <Skeleton rows={5} /> : !visible.length ? (
          <div className="empty-table">
            <Users size={26} aria-hidden="true" />
            <strong>{rows.length ? 'No customers match' : 'No customers to show'}</strong>
            <p>{rows.length ? 'Try a different search or filter.' : 'SAP didn’t return any customers. Try refreshing.'}</p>
          </div>
        ) : (
          <>
            <div className="st-cust-head" aria-hidden="true">
              <span>Customer</span><span>WhatsApp number</span><span>Invoices &amp; memos</span><span>Payment reminders</span><span>Manager copy</span><span />
            </div>
            <ul className="st-cust-list">
              {pagination.pageRows.map((row) => (
                <CustomerListRow key={row.number} row={row} reminders={reminderCustomers.has(row.number)} onOpen={open} />
              ))}
            </ul>
            <PaginationControls
              page={pagination.page}
              pageCount={pagination.pageCount}
              pageSize={pagination.pageSize}
              total={pagination.total}
              noun="customers"
              disabled={refreshing}
              onPageChange={pagination.setPage}
              onPageSizeChange={pagination.setPageSize}
            />
          </>
        )}
      </section>

      {panel && panelRow && (
        <CustomerPanel row={panelRow} initialView={panel.view} onClose={() => setPanel(null)} onChanged={reloadAll} />
      )}
    </div>
  );
}

function CustomerListRow({ row, reminders, onOpen }: { row: CustomerRow; reminders: boolean; onOpen: (row: CustomerRow, view: PanelView) => void }) {
  const pill = STATUS_PILL[row.status];
  const manager = managerSummary(row);
  const initials = row.name.split(/\s+/).filter(Boolean).slice(0, 2).map((word) => word[0]?.toUpperCase()).join('') || '#';
  return (
    <li className={`st-cust st-cust--${row.status}`}>
      <div className="st-cust__who">
        <span className="st-avatar" aria-hidden="true">{initials}</span>
        <div>
          <strong>{row.name}</strong>
          <small>SAP {row.number}</small>
        </div>
      </div>
      <div className="st-cust__cell" data-label="WhatsApp number">
        {row.phone ? <span className="mono">{formatPhone(row.phone)}</span> : <span className="st-muted">Not in SAP</span>}
      </div>
      <div className="st-cust__cell" data-label="Invoices & memos"><Pill tone={pill.tone}>{pill.label}</Pill></div>
      <div className="st-cust__cell" data-label="Payment reminders">
        {row.status === 'enabled' ? <Pill tone={reminders ? 'ok' : 'off'}>{reminders ? 'On' : 'Off'}</Pill> : <span className="st-muted">—</span>}
      </div>
      <div className="st-cust__cell" data-label="Manager copy">
        {manager.kind === 'na' ? <span className="st-muted">—</span> : (
          <>
            <span className={manager.kind === 'none' ? 'st-muted' : 'st-strong'}>{manager.title}</span>
            {manager.detail && manager.kind !== 'none' && <small className={manager.kind === 'assigned' || manager.kind === 'sap' ? 'mono' : undefined}>{manager.detail}</small>}
            {manager.warning && <small className="st-warn-text">{manager.warning}</small>}
          </>
        )}
      </div>
      <div className="st-cust__actions">
        {row.status === 'off' && (
          <button className="button button--primary st-sm" type="button" disabled={!row.phone} title={row.phone ? undefined : 'SAP has no number for this customer'} onClick={() => onOpen(row, 'enable')}>Turn on</button>
        )}
        {row.status === 'review' && (
          <button className="button button--primary st-sm" type="button" onClick={() => onOpen(row, 'enable')}>Review number</button>
        )}
        {row.status === 'enabled' && (
          <button className="button button--secondary st-sm" type="button" onClick={() => onOpen(row, 'disable')}>Turn off</button>
        )}
        <button className="button button--secondary st-sm" type="button" onClick={() => onOpen(row, 'overview')} aria-label={`Details for ${row.name}`}>Details</button>
      </div>
    </li>
  );
}
