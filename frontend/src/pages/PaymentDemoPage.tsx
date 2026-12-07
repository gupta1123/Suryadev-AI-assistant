import { ChevronRight, RefreshCw, Send, Settings, Square } from 'lucide-react';
import { useMemo, useState } from 'react';
import { AppShell } from '../components/AppShell';
import { BackLink } from '../components/BackLink';
import { PAYMENT_SHORT, PaymentPill } from '../components/EligibleInvoicePanel';
import { FilterBar, FilterSelect, matchesSearch } from '../components/FilterBar';
import { PaginationControls, usePagination } from '../components/PaginationControls';
import { DUE_GROUP_LABEL, DemoNotices, SettingsPanel, SwitchOnModal, canSwitchOn, dueGroup, journeyLabel, termLabel, lastSentAt, latenessText, usePaymentDemo } from '../components/paymentDemo';
import { formatCurrency, formatDate, formatDateTime } from '../lib/format';
import type { AdminUser, AppRoute, PaymentDemoInvoice } from '../types';

type Bucket = 'all' | 'journey' | 'eligible' | 'closed';

const BUCKETS: Array<{ key: Bucket; label: string }> = [
  { key: 'all', label: 'All test cases' },
  { key: 'journey', label: 'In the journey' },
  { key: 'eligible', label: 'Can start' },
  { key: 'closed', label: 'Paid or cancelled' },
];

function inBucket(item: PaymentDemoInvoice, bucket: Bucket): boolean {
  if (bucket === 'journey') return Boolean(item.run?.enabled);
  if (bucket === 'eligible') return !item.run?.enabled && item.action === 'send';
  if (bucket === 'closed') return item.action === 'stop';
  return true;
}

export function PaymentDemoPage({ route, onNavigate, user, onLogout, loggingOut }: {
  route: AppRoute;
  onNavigate: (path: string) => void;
  user: AdminUser;
  onLogout: () => Promise<void>;
  loggingOut: boolean;
}) {
  const demo = usePaymentDemo();
  const [bucket, setBucket] = useState<Bucket>('all');
  const [search, setSearch] = useState('');
  const [journey, setJourney] = useState('');
  const [payment, setPayment] = useState('');
  const [terms, setTerms] = useState('');
  const [due, setDue] = useState('');

  const invoices = demo.data?.invoices ?? [];
  const journeyOptions = [...new Set(invoices.map((item) => journeyLabel(item, demo.now).label))].sort().map((value) => ({ value, label: value }));
  const paymentOptions = [...new Set(invoices.map((item) => item.payment))].map((value) => ({ value, label: PAYMENT_SHORT[value] }));
  const termOptions = [...new Set(invoices.map(termLabel))].sort((a, b) => a.localeCompare(b, undefined, { numeric: true })).map((value) => ({ value, label: value }));
  const dueOptions = (Object.keys(DUE_GROUP_LABEL) as Array<keyof typeof DUE_GROUP_LABEL>)
    .filter((group) => invoices.some((item) => dueGroup(item, demo.now) === group))
    .map((value) => ({ value, label: DUE_GROUP_LABEL[value] }));
  const searched = invoices.filter((item) =>
    (!journey || journeyLabel(item, demo.now).label === journey)
    && (!payment || item.payment === payment)
    && (!terms || termLabel(item) === terms)
    && (!due || dueGroup(item, demo.now) === due)
    && matchesSearch(search, item.customerName, item.customerNumber, item.invoiceNumber));
  const filtered = useMemo(() => searched.filter((item) => inBucket(item, bucket)), [searched, bucket]);
  const pagination = usePagination(filtered, 'payment-demo', `${search}|${journey}|${payment}|${terms}|${due}|${bucket}`);
  const unpaid = filtered.filter((item) => item.action === 'send' && item.owed !== null);
  const filtersActive = Boolean(search || journey || payment || terms || due);
  const anyRunning = invoices.some((item) => item.run?.enabled);
  const open = (invoice: string) => onNavigate(`/payments/test/${invoice}`);

  function clearFilters() {
    setSearch('');
    setJourney('');
    setPayment('');
    setTerms('');
    setDue('');
  }

  return (
    <AppShell
      route={route}
      title="Test demo"
      headerLeading={<BackLink fallbackPath="/payments" fallbackLabel="Payments" onNavigate={onNavigate} />}
      onNavigate={onNavigate}
      user={user}
      onLogout={onLogout}
      loggingOut={loggingOut}
      actions={(
        <>
          <button className="button button--secondary" type="button" disabled={demo.refreshing} onClick={demo.reload}>
            <RefreshCw size={15} className={demo.refreshing ? 'spin' : ''} aria-hidden="true" /> Refresh
          </button>
          <button className="button button--secondary" type="button" onClick={demo.openSettings}>
            <Settings size={15} aria-hidden="true" /> Settings
          </button>
          {anyRunning && (
            <button className="button button--danger" type="button" disabled={demo.busy !== ''} onClick={demo.stopAll}>
              <Square size={14} aria-hidden="true" /> Stop all
            </button>
          )}
        </>
      )}
    >
      <div className="alert alert--info demo-alert">
        Test screen: invoices come from the SAP <strong>test</strong> system. Once switched on, a reminder goes out straight away and then every {demo.data?.intervalMinutes ?? 15} minutes,
        until you stop it or SAP shows the invoice as paid or cancelled. Live customers and live messages are not touched.
      </div>
      <DemoNotices demo={demo} />

      <section className="list-section">
        <div className="seg-tabs" role="tablist" aria-label="Test payment journey">
          {BUCKETS.map(({ key, label }) => (
            <button key={key} role="tab" aria-selected={bucket === key} className={bucket === key ? 'seg-tab seg-tab--active' : 'seg-tab'} type="button" onClick={() => setBucket(key)}>
              {label}<span>{searched.filter((item) => inBucket(item, key)).length}</span>
            </button>
          ))}
        </div>
        {demo.data && (
          <p className="list-summary">Showing invoices created since <strong>{formatDate(demo.data.settings.startDate)}</strong>{demo.data.truncated ? <>, newest {demo.data.settings.maxListed} only. Open <strong>Settings</strong> to see more</> : null}.</p>
        )}
        {unpaid.length > 0 && (
          <p className="list-summary"><strong>{formatCurrency(unpaid.reduce((sum, item) => sum + (item.owed ?? 0), 0))}</strong> still to pay across {unpaid.length} {unpaid.length === 1 ? 'invoice' : 'invoices'}</p>
        )}
        <FilterBar search={search} searchPlaceholder="Search customer or invoice" onSearchChange={setSearch} active={filtersActive} onClear={clearFilters}>
          <FilterSelect label="Reminder" value={journey} options={journeyOptions} onChange={setJourney} />
          <FilterSelect label="Payment in SAP" value={payment} options={paymentOptions} onChange={setPayment} />
          <FilterSelect label="Payment terms" value={terms} options={termOptions} onChange={setTerms} />
          <FilterSelect label="Due" value={due} options={dueOptions} onChange={setDue} />
        </FilterBar>

        {demo.loading ? <div className="table-skeleton"><span /><span /><span /></div> : filtered.length === 0 ? (
          <div className="empty-table">
            <strong>{filtersActive ? 'Nothing matches your search' : 'Nothing in this group'}</strong>
            <p>{filtersActive ? <>Try a different search or <button className="text-button" type="button" onClick={clearFilters}>clear all filters</button>.</> : 'Pick another tab to see other test invoices.'}</p>
          </div>
        ) : (
          <>
            <div className="table-scroll">
              <table>
                <thead><tr><th>Customer</th><th>Invoice</th><th>Still owed</th><th>Payment in SAP</th><th>Payment terms</th><th>Due date</th><th>Journey</th><th>Last reminder</th><th>Action</th><th aria-label="Open" /></tr></thead>
                <tbody>
                  {pagination.pageRows.map((item) => {
                    const state = journeyLabel(item, demo.now);
                    return (
                      <tr key={item.invoiceNumber} className="row-clickable" onClick={() => open(item.invoiceNumber)}>
                        <td><strong>{item.customerName ?? 'Customer not read'}</strong><small>{item.customerNumber ?? '—'}</small></td>
                        <td><span className="invoice-number">{item.invoiceNumber}</span><small>{formatDate(item.invoiceDate)}</small></td>
                        <td><strong>{item.owed === null || item.payment === 'cancelled' ? '—' : formatCurrency(item.owed)}</strong><small>{item.amount === null ? ' ' : `of ${formatCurrency(item.amount)}`}</small></td>
                        <td><PaymentPill state={item.payment} /></td>
                        <td>{termLabel(item)}</td>
                        <td>{formatDate(item.dueDate)}<small>{latenessText(item, demo.now)}</small></td>
                        <td><span className={`journey-pill journey-pill--${state.tone}`}>{state.label}</span><small>{state.detail}</small></td>
                        <td>{formatDateTime(lastSentAt(item))}</td>
                        <td onClick={(event) => event.stopPropagation()}>
                          {item.run?.enabled ? (
                            <button className="button button--secondary" type="button" disabled={demo.busy !== ''} onClick={() => demo.stop(item.invoiceNumber)}>
                              <Square size={13} aria-hidden="true" /> Stop
                            </button>
                          ) : item.action === 'send' ? (
                            <button className="button button--primary" type="button" disabled={!canSwitchOn(demo, item)} title={item.recipientProblem ?? undefined} onClick={() => demo.askToSwitchOn(item)}>
                              <Send size={13} aria-hidden="true" /> Switch on
                            </button>
                          ) : <span className="muted-copy">—</span>}
                        </td>
                        <td><button className="row-open-button" type="button" aria-label={`Open invoice ${item.invoiceNumber}`} onClick={(event) => { event.stopPropagation(); open(item.invoiceNumber); }}><ChevronRight size={16} /></button></td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
            <PaginationControls page={pagination.page} pageCount={pagination.pageCount} pageSize={pagination.pageSize} total={pagination.total} noun="invoices" disabled={demo.refreshing} onPageChange={pagination.setPage} onPageSizeChange={pagination.setPageSize} />
          </>
        )}
      </section>

      <SwitchOnModal demo={demo} />
      <SettingsPanel demo={demo} />
    </AppShell>
  );
}
