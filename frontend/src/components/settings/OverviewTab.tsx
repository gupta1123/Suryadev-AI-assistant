import {
  AlertTriangle,
  BadgeIndianRupee,
  CheckCircle2,
  ChevronRight,
  Copy,
  FileText,
  Info,
  LifeBuoy,
  OctagonAlert,
  Send,
  Server,
  type LucideIcon,
} from 'lucide-react';
import { useEffect, useState } from 'react';
import { apiRequest } from '../../lib/api';
import { billingState, customerCounts, paymentState, STATE_PILL, type Issue, type TabId } from './health';
import { Pill, Skeleton, type Tone } from './ui';
import { formatPhone, formatRelative } from '../../lib/format';
import type {
  AutoReminderState,
  BillingDocumentTemplateReadiness,
  DeliveryConfig,
  HelpRequestAlertSettings,
  MessagingOverview,
  PaymentFollowUpConfig,
  SapPollingStatus,
} from '../../types';

type Row = {
  key: string;
  icon: LucideIcon;
  name: string;
  detail: string;
  tone: Tone;
  label: string;
  tab?: TabId;
};

// Problems first, then things that are working, then things that are simply off.
const ORDER: Record<Tone, number> = { bad: 0, warn: 1, test: 2, ok: 3, off: 4 };

export function OverviewTab({
  config,
  paymentConfig,
  helpAlert,
  polling,
  templates,
  checkingTemplates,
  messaging,
  issues,
  onGo,
}: {
  config: DeliveryConfig | null;
  paymentConfig: PaymentFollowUpConfig | null;
  helpAlert: HelpRequestAlertSettings | null;
  polling: SapPollingStatus;
  templates: BillingDocumentTemplateReadiness | null;
  checkingTemplates: boolean;
  messaging: MessagingOverview | null;
  issues: Issue[];
  onGo: (tab: TabId) => void;
}) {
  const [auto, setAuto] = useState<AutoReminderState | null>(null);
  useEffect(() => {
    let current = true;
    apiRequest<AutoReminderState>('/payment-follow-up/auto').then((value) => { if (current) setAuto(value); }).catch(() => undefined);
    return () => { current = false; };
  }, []);

  if (!config) return <Skeleton rows={4} />;

  const liveSap = config.invoiceSource === 'sap';
  const testMode = config.deliveryMode === 'test';
  const counts = customerCounts(messaging);
  const attention = issues.filter((issue) => issue.tone !== 'info');
  const worst: 'ok' | 'warn' | 'bad' = issues.some((issue) => issue.tone === 'bad') ? 'bad' : attention.length ? 'warn' : 'ok';

  const hero = {
    ok: {
      icon: CheckCircle2,
      title: testMode ? 'Ready, in test mode' : 'Everything is working',
      text: testMode ? 'Messages go only to approved test numbers.' : `Invoices and memos go to ${counts.enabled} ${counts.enabled === 1 ? 'customer' : 'customers'}.`,
    },
    warn: {
      icon: AlertTriangle,
      title: attention.length === 1 ? '1 thing needs you' : `${attention.length} things need you`,
      text: 'Sending works where it can. Fix these to finish.',
    },
    bad: {
      icon: OctagonAlert,
      title: attention.length === 1 ? '1 thing is broken' : `${attention.length} things need fixing`,
      text: 'Start at the top of the list below.',
    },
  }[worst];
  const HeroIcon = hero.icon;

  const approved = templates?.templates.filter((item) => item.approved).length ?? 0;
  const totalFormats = templates?.templates.length ?? config.billingDocumentTypes.length;
  const pollFailed = polling?.last_status === 'failed';

  const reminderCustomers = auto?.customers.length ?? 0;
  const paymentServer = paymentState(paymentConfig);
  const reminderRow: Row = (() => {
    if (!paymentConfig) return { key: 'pay', icon: BadgeIndianRupee, name: 'Payment reminders', detail: 'Loading…', tone: 'off', label: '—', tab: 'reminders' };
    if (paymentServer === 'off' || paymentServer === 'paused') {
      return { key: 'pay', icon: BadgeIndianRupee, name: 'Payment reminders', detail: 'Switched off on the server', tone: paymentServer === 'paused' ? 'warn' : 'off', label: STATE_PILL[paymentServer].label, tab: 'reminders' };
    }
    if (!auto) return { key: 'pay', icon: BadgeIndianRupee, name: 'Payment reminders', detail: 'Loading…', tone: 'off', label: '—', tab: 'reminders' };
    if (reminderCustomers === 0) return { key: 'pay', icon: BadgeIndianRupee, name: 'Payment reminders', detail: 'Off for every customer', tone: 'off', label: 'Off', tab: 'customers' };
    return {
      key: 'pay', icon: BadgeIndianRupee, name: 'Payment reminders',
      detail: `${reminderCustomers} ${reminderCustomers === 1 ? 'customer' : 'customers'} on · ${auto.enabled ? 'starts by itself' : 'you start each one'}`,
      tone: paymentServer === 'test' ? 'test' : 'ok', label: paymentServer === 'test' ? 'Test mode' : 'On', tab: 'reminders',
    };
  })();

  const withManager = (messaging?.customers ?? []).filter((item) => item.status === 'enabled' && item.managerCopy?.recipient).length;
  const billing = STATE_PILL[billingState(config)];

  const unsorted: Row[] = [
    { key: 'billing', icon: FileText, name: 'Invoices and memos', detail: liveSap ? (messaging ? `${counts.enabled} of ${counts.available} customers on` : 'Loading…') : 'Test documents only', tone: billing.tone, label: billing.label, tab: 'customers' },
    reminderRow,
    {
      key: 'sap', icon: Server, name: 'SAP check',
      detail: liveSap ? (pollFailed ? 'The last check failed' : polling ? `${formatRelative(polling.last_completed_at)} · ${polling.records_processed} found` : 'Not checked yet') : 'Not using live SAP',
      tone: !liveSap ? 'off' : pollFailed ? 'bad' : 'ok', label: !liveSap ? 'Test data' : pollFailed ? 'Failed' : 'On', tab: 'connections',
    },
    {
      key: 'formats', icon: Send, name: 'Message formats',
      detail: templates ? `${approved} of ${totalFormats} approved by WhatsApp` : checkingTemplates ? 'Checking…' : '—',
      tone: !templates ? 'off' : templates.allApproved ? 'ok' : 'warn', label: !templates ? '—' : templates.allApproved ? 'Approved' : `${totalFormats - approved} waiting`, tab: 'connections',
    },
    {
      key: 'replies', icon: LifeBuoy, name: 'Customer replies',
      detail: config.msg91WebhookConfigured ? (helpAlert?.recipient ? `“Need Help” alerts go to ${formatPhone(helpAlert.recipient)}` : '“Need Help” taps show in Needs attention') : 'Not connected yet',
      tone: config.msg91WebhookConfigured ? 'ok' : 'off', label: config.msg91WebhookConfigured ? 'On' : 'Off',
    },
    {
      key: 'managers', icon: Copy, name: 'Manager copies',
      detail: config.marketingCopy?.enabled ? `${withManager} of ${counts.enabled} customers get a copy` : 'Switched off on the server',
      tone: config.marketingCopy?.enabled ? 'ok' : 'off', label: config.marketingCopy?.enabled ? 'On' : 'Off', tab: 'customers',
    },
  ];
  const rows = [...unsorted].sort((a, b) => ORDER[a.tone] - ORDER[b.tone]);

  return (
    <div className="st-stack">
      <section className={`st-hero st-hero--${worst}`} aria-live="polite">
        <span className="st-hero__icon"><HeroIcon size={26} aria-hidden="true" /></span>
        <div>
          <h2>{hero.title}</h2>
          <p>{hero.text}</p>
        </div>
      </section>

      {issues.length > 0 && (
        <ul className="ov-todo">
          {issues.map((issue) => (
            <li key={issue.id} className={`ov-todo__item ov-todo__item--${issue.tone}`}>
              <span className="ov-todo__icon" aria-hidden="true">
                {issue.tone === 'info' ? <Info size={16} /> : <AlertTriangle size={16} />}
              </span>
              <div>
                <strong>{issue.title}</strong>
                <p>{issue.detail}</p>
              </div>
              <button className="button button--secondary st-sm" type="button" onClick={() => onGo(issue.tab)}>{issue.action}</button>
            </li>
          ))}
        </ul>
      )}

      <section>
        <h3 className="ov-label">What’s running</h3>
        <ul className="ov-list">
          {rows.map((row) => {
            const Icon = row.icon;
            const body = (
              <>
                <span className="ov-row__icon"><Icon size={17} aria-hidden="true" /></span>
                <span className="ov-row__text"><strong>{row.name}</strong><small>{row.detail}</small></span>
                <Pill tone={row.tone}>{row.label}</Pill>
                {row.tab && <ChevronRight size={16} className="ov-row__go" aria-hidden="true" />}
              </>
            );
            return (
              <li key={row.key}>
                {row.tab
                  ? <button type="button" className="ov-row" onClick={() => onGo(row.tab as TabId)}>{body}</button>
                  : <div className="ov-row ov-row--static">{body}</div>}
              </li>
            );
          })}
        </ul>
      </section>
    </div>
  );
}
