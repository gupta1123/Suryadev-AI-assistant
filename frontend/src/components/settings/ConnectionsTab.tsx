import { FileText, MessageCircle, RefreshCw, Server, type LucideIcon } from 'lucide-react';
import { useState, type ReactNode } from 'react';
import { apiRequest } from '../../lib/api';
import { formatDate, formatDateTime, formatRelative, toMessage } from '../../lib/format';
import type { BillingDocumentTemplateReadiness, DeliveryConfig, MessagingOverview, SapPollingStatus } from '../../types';
import { LiveNote, Pill, Skeleton, type Tone } from './ui';

export function ConnectionsTab({
  config,
  polling,
  templates,
  checkingTemplates,
  messaging,
  onCheckTemplates,
  onRefresh,
}: {
  config: DeliveryConfig | null;
  polling: SapPollingStatus;
  templates: BillingDocumentTemplateReadiness | null;
  checkingTemplates: boolean;
  messaging: MessagingOverview | null;
  onCheckTemplates: () => Promise<void>;
  onRefresh: () => Promise<void>;
}) {
  const [checking, setChecking] = useState(false);
  const [result, setResult] = useState<{ tone: 'ok' | 'bad'; text: string } | null>(null);
  if (!config) return <Skeleton rows={4} />;

  const liveSap = config.invoiceSource === 'sap';
  const failed = polling?.last_status === 'failed';
  const next = polling?.last_completed_at && config.sapPollIntervalMs
    ? new Date(new Date(polling.last_completed_at).getTime() + config.sapPollIntervalMs).toISOString()
    : null;
  const hostApproved = messaging?.sapHostApproved ?? config.sapHostApproved;
  
  async function checkNow() {
    setChecking(true);
    setResult(null);
    try {
      await apiRequest('/invoice-delivery/poll-now', { method: 'POST' });
      setResult({ tone: 'ok', text: 'SAP was checked.' });
      await onRefresh();
    } catch (failure) {
      setResult({ tone: 'bad', text: toMessage(failure) });
    } finally {
      setChecking(false);
    }
  }

  const sapTone: Tone = !liveSap ? 'off' : failed ? 'bad' : config.sapPollingReady ? 'ok' : 'warn';
  const sapLabel = !liveSap ? 'Using test data' : failed ? 'Last check failed' : config.sapPollingReady ? 'Connected' : 'Not ready';

  const formats = config.billingDocumentTypes;
  const approvedCount = formats.filter((format) => templates?.templates.find((item) => item.type === format.type)?.approved).length;
  const formatsUnknown = checkingTemplates || !templates;
  const formatsTone: Tone = formatsUnknown ? 'off' : approvedCount === formats.length ? 'ok' : 'warn';
  const formatsLabel = formatsUnknown ? (checkingTemplates ? 'Checking…' : 'Unknown') : approvedCount === formats.length ? 'All approved' : `${approvedCount} of ${formats.length} approved`;

  const waTone: Tone = !config.msg91Configured ? 'bad' : !config.sendEnabled ? 'warn' : 'ok';
  const waLabel = !config.msg91Configured ? 'Not connected' : !config.sendEnabled ? 'Sending off' : 'Working';

  return (
    <div className="cn-grid">
      <ConnCard
        icon={Server}
        big
        title="SAP"
        tone={sapTone}
        status={sapLabel}
        footer={liveSap && (
          <button className="button button--secondary st-sm" type="button" disabled={checking || !config.sapPollingReady} onClick={() => void checkNow()}>
            <RefreshCw size={13} className={checking ? 'spin' : ''} aria-hidden="true" /> {checking ? 'Checking…' : 'Check now'}
          </button>
        )}
      >
        {result && <LiveNote tone={result.tone}>{result.text}</LiveNote>}
        {failed && polling?.last_error && (
          <div className="st-errorbox" role="alert">
            <strong>What went wrong</strong>
            <p className="mono">{polling.last_error}</p>
          </div>
        )}
        <div className="cn-hero">
          <span>Last check</span>
          <strong title={formatDateTime(polling?.last_completed_at)}>{liveSap ? formatRelative(polling?.last_completed_at) : '—'}</strong>
          <small>{liveSap && polling ? `${polling.records_processed} ${polling.records_processed === 1 ? 'document' : 'documents'} found` : 'Not using live SAP'}</small>
        </div>
        <div className="cn-pairs">
          <div><span>Next check</span><strong title={formatDateTime(next)}>{liveSap ? formatRelative(next) : '—'}</strong></div>
          <div><span>Reading documents from</span><strong>{config.sapPollStartDate ? formatDate(config.sapPollStartDate) : '—'}</strong></div>
          <div><span>System</span><strong className={hostApproved === false ? 'cn-bad' : undefined}>{liveSap && hostApproved !== undefined ? (hostApproved ? 'Verified' : 'Not verified') : '—'}</strong></div>
        </div>
      </ConnCard>

      <ConnCard icon={MessageCircle} title="WhatsApp" tone={waTone} status={waLabel}>
        <Row label="Connection" value={config.msg91Configured ? 'Connected' : 'Not connected'} tone={config.msg91Configured ? 'ok' : 'bad'} />
        <Row label="Sending" value={config.sendEnabled ? 'On' : 'Off'} tone={!config.msg91Configured ? 'off' : config.sendEnabled ? 'ok' : 'warn'} />
        <Row label="Customer replies" value={config.msg91WebhookConfigured ? 'Coming through' : 'Not connected'} tone={config.msg91WebhookConfigured ? 'ok' : 'off'} />
      </ConnCard>

      <ConnCard
        icon={FileText}
        title="Message formats"
        tone={formatsTone}
        status={formatsLabel}
        footer={(
          <button className="button button--secondary st-sm" type="button" disabled={checkingTemplates} onClick={() => void onCheckTemplates()}>
            <RefreshCw size={13} className={checkingTemplates ? 'spin' : ''} aria-hidden="true" /> Check again
          </button>
        )}
      >
        {formats.map((format) => {
          const approved = templates?.templates.find((item) => item.type === format.type)?.approved;
          return (
            <Row
              key={format.type}
              label={<><span className="document-type-code">{format.type}</span> {format.label}</>}
              value={formatsUnknown ? '—' : approved ? 'Approved' : 'Waiting'}
              tone={formatsUnknown ? undefined : approved ? 'ok' : 'warn'}
            />
          );
        })}
      </ConnCard>
    </div>
  );
}

/** One connection: icon, name, an overall status, a few facts, and one action pinned to the bottom. */
function ConnCard({ icon: Icon, title, status, tone, big = false, footer, children }: { icon: LucideIcon; title: string; status: string; tone: Tone; big?: boolean; footer?: ReactNode; children: ReactNode }) {
  return (
    <section className={`cn-card${big ? ' cn-card--big' : ''}`}>
      <header className="cn-card__head">
        <span className="cn-card__icon"><Icon size={18} aria-hidden="true" /></span>
        <h2>{title}</h2>
        <Pill tone={tone}>{status}</Pill>
      </header>
      <div className="cn-card__body">{children}</div>
      {footer && <footer className="cn-card__foot">{footer}</footer>}
    </section>
  );
}

function Row({ label, value, tone, title }: { label: ReactNode; value: string; tone?: Tone | undefined; title?: string }) {
  return (
    <div className="cn-row">
      <span className="cn-row__label">{label}</span>
      <span className={`cn-row__value${tone ? ` cn-row__value--${tone}` : ''}`} title={title && title !== '—' ? title : undefined}>{value}</span>
    </div>
  );
}
