import { ArrowLeft, CircleX } from 'lucide-react';
import { useEffect, useState, type FormEvent } from 'react';
import { apiRequest } from '../../lib/api';
import { formatDateTime, formatPhone, toMessage } from '../../lib/format';
import type { EligibilityResult, CustomerApprovalPreview } from '../../types';
import { SidePanel } from '../SidePanel';
import { managerSummary, type CustomerRow } from './customer-rows';
import { AutoReminderConfirm, AutoReminderSection } from './AutoReminders';
import { LiveNote, SwitchRow } from './ui';

export type PanelView = 'overview' | 'enable' | 'disable' | 'manager' | 'auto';

export function CustomerPanel({
  row,
  initialView,
  onClose,
  onChanged,
}: {
  row: CustomerRow;
  initialView: PanelView;
  onClose: () => void;
  onChanged: () => Promise<void>;
}) {
  const [view, setView] = useState<PanelView>(initialView);
  const [notice, setNotice] = useState('');
  const [revision, setRevision] = useState(0);

  async function finished(message: string) {
    await onChanged();
    setNotice(message);
    setRevision((value) => value + 1);
    setView('overview');
  }

  return (
    <SidePanel title={row.name} subtitle={`SAP ${row.number}${row.phone ? ` · ${row.status === 'review' ? 'new number ' : ''}${formatPhone(row.phone)}` : ' · no number in SAP'}`} onClose={onClose}>
      {view === 'overview' && <Overview row={row} notice={notice} revision={revision} onView={setView} />}
      {(view === 'enable' || view === 'disable') && (
        <ConfirmMessaging
          row={row}
          enabling={view === 'enable'}
          onBack={() => setView('overview')}
          onDone={() => finished(view === 'enable' ? 'Messaging is on for this customer.' : 'Messaging is off for this customer.')}
        />
      )}
      {view === 'auto' && (
        <AutoReminderConfirm customerNumber={row.number} customerName={row.name} onBack={() => setView('overview')} onDone={(message) => finished(message)} />
      )}
      {view === 'manager' && (
        <ManagerForm row={row} onBack={() => setView('overview')} onDone={(message) => finished(message)} />
      )}
    </SidePanel>
  );
}

function useAction() {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  async function run(task: () => Promise<unknown>, onDone: () => Promise<void>) {
    setBusy(true);
    setError('');
    try {
      await task();
      await onDone();
    } catch (failure) {
      setError(toMessage(failure));
    } finally {
      setBusy(false);
    }
  }
  return { busy, error, run };
}

function Overview({
  row,
  notice,
  revision,
  onView,
}: {
  row: CustomerRow;
  notice: string;
  revision: number;
  onView: (view: PanelView) => void;
}) {
  const customer = row.messaging;
  const manager = managerSummary(row);
  const setting = customer?.setting;
  const messagingOn = row.status === 'enabled';
  const canManage = messagingOn || row.status === 'review' || row.status === 'off';
  const switchable = row.status === 'enabled' || (row.status === 'off' && Boolean(row.phone));

  return (
    <div className="cp">
      {notice && <LiveNote>{notice}</LiveNote>}

      <h3 className="cp-label cp-label--first">Sending</h3>
      <div className="cp-pair">
      <SwitchRow
        title="Invoices and memos"
        text={statusSentence(row)}
        on={messagingOn}
        disabled={!switchable}
        tone={row.status === 'review' ? 'warn' : undefined}
        onToggle={row.status === 'review' ? undefined : () => onView(messagingOn ? 'disable' : 'enable')}
        extra={row.status === 'review' ? (
          <>
            <button className="button button--primary st-sm" type="button" onClick={() => onView('enable')}>Approve new number</button>
            <button className="button button--secondary st-sm" type="button" onClick={() => onView('disable')}>Turn off</button>
          </>
        ) : undefined}
      />
      <AutoReminderSection customerNumber={row.number} revision={revision} available={messagingOn} onOpen={() => onView('auto')} />
      </div>
      {messagingOn && <SendBlockers key={`${row.number}-${revision}`} customerNumber={row.number} />}

      {canManage && (
        <>
          <h3 className="cp-label">Manager copy</h3>
          <div className="cp-row cp-row--split">
            <div className="cp-row__text">
              <strong>{manager.kind === 'none' ? 'No manager copy' : manager.title}</strong>
              {manager.detail && <p className={manager.kind === 'assigned' || manager.kind === 'sap' ? 'mono' : undefined}>{manager.detail}</p>}
              {manager.warning && <p className="cp-warn">{manager.warning}</p>}
              {manager.kind === 'sap' && <p>Set in SAP; can’t be changed here.</p>}
            </div>
            {customer?.managerCopy?.source !== 'sap' && (
              <button className="button button--secondary st-sm" type="button" onClick={() => onView('manager')}>
                {setting?.managerPhone ? 'Change' : 'Assign'}
              </button>
            )}
          </div>
        </>
      )}

      <details className="cp-fold">
        <summary>From SAP</summary>
        {row.sap ? (
          <div className="st-sap">
            <h4>Phone numbers</h4>
            {row.sap.phones.length ? (
              <ul>
                {row.sap.phones.map((phone) => (
                  <li key={phone.number}>
                    <span className="mono">{formatPhone(phone.number)}</span>
                    {phone.number === row.sap?.primaryPhone && <em>used for messages</em>}
                    {phone.isDefault && <em>SAP default</em>}
                  </li>
                ))}
              </ul>
            ) : <p className="st-hint">No phone number in SAP.</p>}
            <h4>Sales areas</h4>
            {row.sap.salesAssignments.length ? (
              <ul className="cp-areas">
                {row.sap.salesAssignments.map((area, index) => (
                  <li key={index}>
                    <strong className="mono">{area.salesOrganization || '—'} / {area.distributionChannel || '—'} / {area.division || '—'}</strong>
                    <span>Group {area.salesGroup || '—'} · Office {area.salesOffice || '—'} · Manager {area.marketingManagerPhone ? formatPhone(area.marketingManagerPhone) : 'not set'}</span>
                  </li>
                ))}
              </ul>
            ) : <p className="st-hint">No sales area in SAP.</p>}
          </div>
        ) : <p className="st-hint">SAP details aren’t available right now.</p>}
      </details>
    </div>
  );
}

function initials(name: string): string {
  return name.split(/\s+/).filter(Boolean).slice(0, 2).map((word) => word[0]?.toUpperCase()).join('') || '?';
}

function statusSentence(row: CustomerRow): string {
  const setting = row.messaging?.setting;
  switch (row.status) {
    case 'enabled':
      return `On since ${formatDateTime(setting?.enabledAt)}.`;
    case 'review':
      return `SAP now shows ${formatPhone(row.phone)}; you approved ${formatPhone(setting?.approvedPhone)}. Paused until you approve the new one.`;
    case 'off':
      return 'Off. Nothing is sent to this customer.';
    case 'nophone':
      return 'SAP has no number for this customer. Add one in SAP first.';
    case 'locked':
      return 'This customer can’t be approved right now. Refresh from SAP; if it persists, ask your technical admin.';
    default:
      return 'Couldn’t be loaded. Close this panel and try again.';
  }
}

/**
 * Only appears when something actually stops this customer's invoices from going out.
 * The manager copy is shown in its own section and never counts as a blocker here.
 */
function SendBlockers({ customerNumber }: { customerNumber: string }) {
  const [blockers, setBlockers] = useState<{ label: string; detail: string | null }[]>([]);
  useEffect(() => {
    let current = true;
    apiRequest<EligibilityResult>(`/messaging/customers/${customerNumber}/eligibility`)
      .then((result) => {
        if (current) setBlockers(result.checks.filter((check) => !check.passed && !/manager/i.test(check.label)));
      })
      .catch(() => { if (current) setBlockers([]); });
    return () => { current = false; };
  }, [customerNumber]);
  if (!blockers.length) return null;
  return (
    <ul className="cp-blockers" role="alert">
      {blockers.map((check) => (
        <li key={check.label}>
          <CircleX size={15} aria-hidden="true" />
          <span>{check.detail || check.label}</span>
        </li>
      ))}
    </ul>
  );
}

function ConfirmMessaging({
  row,
  enabling,
  onBack,
  onDone,
}: {
  row: CustomerRow;
  enabling: boolean;
  onBack: () => void;
  onDone: () => Promise<void>;
}) {
  const { busy, error, run } = useAction();
  const approving = row.status === 'review';
  const [preview, setPreview] = useState<CustomerApprovalPreview | null>(null);
  const [previewError, setPreviewError] = useState('');
  const [confirmed, setConfirmed] = useState(false);
  const [sharedConfirmed, setSharedConfirmed] = useState(false);
  useEffect(() => {
    if (!enabling) return;
    let active = true;
    void apiRequest<CustomerApprovalPreview>(`/messaging/customers/${row.number}/approval-preview`)
      .then(value => { if (active) setPreview(value); })
      .catch(failure => { if (active) setPreviewError(toMessage(failure)); });
    return () => { active = false; };
  }, [row.number, enabling]);
  return (
    <div className="st-panel">
      <button className="st-back" type="button" onClick={onBack} disabled={busy}><ArrowLeft size={14} aria-hidden="true" /> Back</button>
      <h3 className="st-confirm__title">{enabling ? (approving ? 'Approve the new number?' : 'Turn on messaging?') : 'Turn off messaging?'}</h3>
      {enabling ? (
        <>
          {!preview && !previewError && <p role="status">Checking the latest customer and phone details in SAP…</p>}
          {previewError && <LiveNote tone="bad">{previewError} Close this panel and try again.</LiveNote>}
          {preview?.blocker && <LiveNote tone="bad">{preview.blocker}</LiveNote>}
          {approving ? (
            <dl className="cp-change">
              <div><dt>Approved before</dt><dd className="mono">{formatPhone(row.messaging?.setting?.approvedPhone)}</dd></div>
              <div className="cp-change__new"><dt>SAP now shows</dt><dd className="mono">{formatPhone(preview?.phone ?? row.phone)}</dd></div>
            </dl>
          ) : (
            <>
              <p>Invoices and memos for {preview?.name ?? row.name} go only to:</p>
              <p className="st-confirm__number mono">{formatPhone(preview?.phone ?? row.phone)}</p>
            </>
          )}
          {preview && !approving && <p>Manager copy: {preview.managerRecipient ? (preview.managerRecipients?.length ? preview.managerRecipients : [preview.managerRecipient]).map(formatPhone).join(', ') : preview.managerReason ?? 'No copy'}.</p>}
          {preview && preview.sharedPhoneCustomers.length > 0 && <LiveNote tone="bad">
            This number is also on {preview.sharedPhoneCustomers.length} other SAP customer record(s): {preview.sharedPhoneCustomers.slice(0, 10).map(item => `${item.name} (${item.customerNumber})`).join(', ')}.
          </LiveNote>}
          <ul className="st-bullets">
            <li>Only documents created from now on are sent{approving ? '; anything created while sending was paused is not' : ''}.</li>
            {!approving && <li>We can’t tell if this number is on WhatsApp.</li>}
          </ul>
          <label className="st-approval-check"><input type="checkbox" checked={confirmed} disabled={busy || !preview?.canEnable} onChange={event => setConfirmed(event.target.checked)} /> {approving ? 'I’ve checked the new number.' : 'I’ve checked this customer and number.'}</label>
          {Boolean(preview?.sharedPhoneCustomers.length) && <label className="st-approval-check"><input type="checkbox" checked={sharedConfirmed} disabled={busy} onChange={event => setSharedConfirmed(event.target.checked)} /> This number is shared with other customers. I confirm it’s right for this one.</label>}
        </>
      ) : (
        <p>Stops invoices, memos, payment reminders and manager copies for {row.name}, including anything queued. Messages already handed to WhatsApp can’t be recalled.</p>
      )}
      {error && <LiveNote tone="bad">{error}</LiveNote>}
      <div className="modal-footer">
        <button className="button button--secondary" type="button" onClick={onBack} disabled={busy}>Cancel</button>
        <button
          className={enabling ? 'button button--primary' : 'button button--danger'}
          type="button"
          disabled={busy || (enabling && (!preview?.canEnable || !confirmed || (Boolean(preview.sharedPhoneCustomers.length) && !sharedConfirmed)))}
          onClick={() => void run(
            () => apiRequest(`/messaging/customers/${row.number}/enabled`, {
              method: 'PUT',
              body: JSON.stringify(enabling ? { enabled: true, expectedPhone: preview?.phone, acknowledgeRecipient: confirmed, acknowledgeSharedPhone: sharedConfirmed } : { enabled: false }),
            }),
            onDone,
          )}
        >
          {busy ? 'Saving…' : enabling ? (approving ? 'Approve this number' : 'Turn on') : 'Turn off'}
        </button>
      </div>
    </div>
  );
}

function ManagerForm({
  row,
  onBack,
  onDone,
}: {
  row: CustomerRow;
  onBack: () => void;
  onDone: (message: string) => Promise<void>;
}) {
  const { busy, error, run } = useAction();
  const setting = row.messaging?.setting;
  const [name, setName] = useState(setting?.managerName ?? '');
  const [phone, setPhone] = useState(setting?.managerPhone ?? '');
  const [confirm, setConfirm] = useState('');
  const hasManager = Boolean(setting?.managerPhone);
  const mismatch = confirm.length > 0 && confirm.replace(/\D/g, '') !== phone.replace(/\D/g, '');

  function submit(event: FormEvent) {
    event.preventDefault();
    void run(
      () => apiRequest(`/messaging/customers/${row.number}/manager`, {
        method: 'PUT',
        body: JSON.stringify({ managerName: name, managerPhone: phone, confirmManagerPhone: confirm }),
      }),
      () => onDone('Marketing manager saved.'),
    );
  }

  return (
    <form className="st-panel" onSubmit={submit}>
      <button className="st-back" type="button" onClick={onBack} disabled={busy}><ArrowLeft size={14} aria-hidden="true" /> Back</button>
      <h3 className="st-confirm__title">{hasManager ? 'Change marketing manager' : 'Assign a marketing manager'}</h3>
      <p>They’ll get a copy of every message sent to {row.name}.</p>
      <div className="form-grid">
        <label className="field field--full"><span>Manager’s name</span>
          <input value={name} onChange={(event) => setName(event.target.value)} maxLength={120} required autoFocus />
        </label>
        <label className="field"><span>WhatsApp number</span>
          <input value={phone} onChange={(event) => setPhone(event.target.value)} inputMode="tel" placeholder="98765 43210" required />
          <small>Add the country code for non-Indian numbers.</small>
        </label>
        <label className="field"><span>Type it again to confirm</span>
          <input value={confirm} onChange={(event) => setConfirm(event.target.value)} inputMode="tel" autoComplete="off" required aria-invalid={mismatch} />
          {mismatch && <small className="text-danger">The numbers don’t match.</small>}
        </label>
      </div>
      <p className="st-hint">The number must also be on the server’s approved manager list.</p>
      {error && <LiveNote tone="bad">{error}</LiveNote>}
      <div className="modal-footer">
        {hasManager && (
          <button
            className="button button--secondary st-footer-left"
            type="button"
            disabled={busy}
            onClick={() => void run(
              () => apiRequest(`/messaging/customers/${row.number}/manager`, { method: 'PUT', body: JSON.stringify({ clear: true }) }),
              () => onDone('Marketing manager removed.'),
            )}
          >
            Remove manager
          </button>
        )}
        <button className="button button--secondary" type="button" onClick={onBack} disabled={busy}>Cancel</button>
        <button className="button button--primary" type="submit" disabled={busy || mismatch}>{busy ? 'Saving…' : 'Save manager'}</button>
      </div>
    </form>
  );
}
