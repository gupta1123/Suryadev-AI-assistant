import { RefreshCw } from 'lucide-react';
import { useState } from 'react';
import { AppShell } from '../components/AppShell';
import type { RateSection } from '../components/RatesPanel';
import { TermsInvoices, useTermsList } from '../components/TermsInvoices';
import type { AdminUser, AppRoute } from '../types';

type Shared = { route: AppRoute; onNavigate: (path: string) => void; user: AdminUser; onLogout: () => Promise<void>; loggingOut: boolean };

function TermsPage({ mode, title, ...shared }: Shared & { mode: RateSection; title: string }) {
  const [period, setPeriod] = useState('90');
  const list = useTermsList(period);
  function openRates() {
    shared.onNavigate('/settings');
    window.history.replaceState(window.history.state, '', '/settings#terms');
  }
  return (
    <AppShell {...shared} title={title} actions={<>
      <button className="button button--secondary" type="button" onClick={openRates}>Customer rates</button>
      <button className="button button--secondary" type="button" disabled={list.loading} onClick={() => void list.reload()}><RefreshCw size={15} className={list.loading ? 'spin' : ''} aria-hidden="true" /> Refresh</button>
    </>}>
      <TermsInvoices mode={mode} period={period} onPeriod={setPeriod} list={list} />
    </AppShell>
  );
}

// The keys keep the two pages apart, so moving between them starts each one fresh.
export function EarlyDiscountsPage(props: Shared) {
  return <TermsPage key="discount" {...props} mode="discount" title="Early-payment discounts" />;
}

export function LateInterestPage(props: Shared) {
  return <TermsPage key="interest" {...props} mode="interest" title="Late-payment interest" />;
}
