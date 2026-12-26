import { AppShell } from '../components/AppShell';
import { TermsInvoices, type TermsMode } from '../components/TermsInvoices';
import type { AdminUser, AppRoute } from '../types';

type Shared = { route: AppRoute; onNavigate: (path: string) => void; user: AdminUser; onLogout: () => Promise<void>; loggingOut: boolean };

function TermsPage({ mode, title, eyebrow, ...shared }: Shared & { mode: TermsMode; title: string; eyebrow: string }) {
  return (
    <AppShell route={shared.route} title={title} eyebrow={eyebrow} onNavigate={shared.onNavigate} user={shared.user} onLogout={shared.onLogout} loggingOut={shared.loggingOut}
      actions={<button className="button button--secondary" type="button" onClick={() => { shared.onNavigate('/settings'); window.history.replaceState(window.history.state, '', '/settings#terms'); }}>Discount & interest settings</button>}>
      <TermsInvoices mode={mode} onNavigate={shared.onNavigate} />
    </AppShell>
  );
}

export function EarlyDiscountsPage(props: Shared) {
  return <TermsPage {...props} mode="discount" title="Early-payment discounts" eyebrow="Credit notes for customers who pay on time" />;
}

export function LateInterestPage(props: Shared) {
  return <TermsPage {...props} mode="interest" title="Late-payment interest" eyebrow="Debit notes for customers who pay late" />;
}
