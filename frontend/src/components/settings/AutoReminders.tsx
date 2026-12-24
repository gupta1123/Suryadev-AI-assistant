import { ArrowLeft } from 'lucide-react';
import { useCallback, useEffect, useState } from 'react';
import { apiRequest } from '../../lib/api';
import { formatCurrency, formatDate, formatPhone, toMessage } from '../../lib/format';
import type { ActivationPreview, AutoPreview, AutoReminderState, CombinedPreview, CombinedSettings } from '../../types';
import { Modal } from '../Modal';
import { formatDuration } from './duration';
import { Card, LiveNote, Pill, Skeleton, SwitchRow } from './ui';

const SHOWN = 12;

/** Whether due invoices of turned-on customers start by themselves (Settings → Payment reminders). */
export function AutoRemindersCard() {
  const [state, setState] = useState<AutoReminderState | null>(null);
  const [loadError, setLoadError] = useState('');
  const [goLive, setGoLive] = useState('');
  const [confirming, setConfirming] = useState<'on' | 'off' | null>(null);
  const [editingDate, setEditingDate] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [saved, setSaved] = useState('');

  const load = useCallback(async () => {
    try {
      const next = await apiRequest<AutoReminderState>('/payment-follow-up/auto');
      setState(next); setGoLive(next.goLiveDate ?? ''); setLoadError('');
    } catch (failure) { setLoadError(toMessage(failure)); }
  }, []);
  useEffect(() => { void load(); }, [load]);

  async function save(next: { enabled: boolean; goLiveDate: string }, message: string) {
    setBusy(true); setError(''); setSaved('');
    try {
      const result = await apiRequest<AutoReminderState>('/payment-follow-up/auto', { method: 'PUT', body: JSON.stringify({ enabled: next.enabled, goLiveDate: next.goLiveDate || null }) });
      setState(result); setGoLive(result.goLiveDate ?? ''); setConfirming(null); setSaved(message);
    } catch (failure) { setError(toMessage(failure)); } finally { setBusy(false); }
  }

  const combined = useCombinedOn();

  if (loadError) return <Card title="Automatic start"><LiveNote tone="bad">{loadError}</LiveNote></Card>;
  if (!state) return <Skeleton rows={2} />;
  const customerCount = state.customers.length;
  const dateChanged = goLive !== (state.goLiveDate ?? '');

  return (
    <section className="ar-card">
      <div className="ar-card__main">
        <div>
          <h2>Automatic start</h2>
          <p>
            {combined
              ? 'Combined reminders are on, so no separate reminders start. This switch and the date below do not apply to them.'
              : customerCount === 0
              ? 'Payment reminders are off for every customer.'
              : `Starts reminders by itself for ${customerCount} ${customerCount === 1 ? 'customer' : 'customers'} with payment reminders on.`}
          </p>
        </div>
        <button
          type="button"
          role="switch"
          aria-checked={state.enabled}
          aria-label="Automatic start"
          className="cp-switch"
          disabled={busy || (!state.enabled && !state.serverCanSend)}
          onClick={() => setConfirming(state.enabled ? 'off' : 'on')}
        ><span /></button>
      </div>
      <div className="ar-card__date">
        <span className="ar-card__label">Only invoices due from</span>
        {editingDate ? (
          <>
            <input id="ar-golive" type="date" aria-label="Go-live date" value={goLive} disabled={busy} onChange={(event) => { setGoLive(event.target.value); setSaved(''); }} />
            <button className="button button--primary st-sm" type="button" disabled={busy || !dateChanged} onClick={() => void save({ enabled: state.enabled, goLiveDate: goLive }, 'Date saved.').then(() => setEditingDate(false))}>Save</button>
            <button className="button button--secondary st-sm" type="button" disabled={busy} onClick={() => { setGoLive(state.goLiveDate ?? ''); setEditingDate(false); }}>Cancel</button>
          </>
        ) : (
          <>
            <strong>{state.goLiveDate ? formatDate(state.goLiveDate) : 'No limit'}</strong>
            <button className="button button--secondary st-sm" type="button" onClick={() => setEditingDate(true)}>Edit</button>
          </>
        )}
      </div>
      {!state.serverCanSend && <LiveNote tone="bad">Sending isn’t switched on for this server, so automatic start can’t be turned on.</LiveNote>}
      {error && <LiveNote tone="bad">{error}</LiveNote>}
      {saved && <LiveNote>{saved}</LiveNote>}
      {confirming && (
        <Modal
          title={confirming === 'on' ? 'Turn on automatic start?' : 'Turn off automatic start?'}
          description={confirming === 'on'
            ? (customerCount === 0 ? 'No customer has payment reminders on, so nothing will start yet.' : `Within about a minute, journeys start by themselves for ${customerCount} ${customerCount === 1 ? 'customer' : 'customers'}. WhatsApp reminders are real messages and can't be recalled.`)
            : 'No new journey starts by itself. Journeys already running carry on, and still stop by themselves when SAP shows the invoice as paid.'}
          onClose={() => { if (!busy) setConfirming(null); }}
        >
          {confirming === 'on' && <ul className="st-bullets">
            <li>{goLive ? `Only invoices falling due on or after ${formatDate(goLive)} begin.` : 'No go-live date is set, so older invoices of turned-on customers begin too.'}</li>
          </ul>}
          {error && <LiveNote tone="bad">{error}</LiveNote>}
          <div className="modal-footer">
            <button className="button button--secondary" type="button" disabled={busy} onClick={() => setConfirming(null)}>Cancel</button>
            <button className={confirming === 'on' ? 'button button--primary' : 'button button--danger'} type="button" disabled={busy}
              onClick={() => void save({ enabled: confirming === 'on', goLiveDate: goLive }, confirming === 'on' ? 'Automatic start is on.' : 'Automatic start is off.')}>
              {busy ? 'Saving…' : confirming === 'on' ? 'Turn on' : 'Turn off'}
            </button>
          </div>
        </Modal>
      )}
    </section>
  );
}

/** Whether combined reminders are switched on. False until known. */
function useCombinedOn(): boolean {
  const [on, setOn] = useState(false);
  useEffect(() => {
    let current = true;
    apiRequest<CombinedSettings>('/payment-follow-up/combined/settings').then((value) => { if (current) setOn(value.enabled); }).catch(() => undefined);
    return () => { current = false; };
  }, []);
  return on;
}

/** One customer's payment reminder switch, shown in the customer panel. Off until someone turns it on. */
export function AutoReminderSection({ customerNumber, revision, available = true, onOpen }: { customerNumber: string; revision: number; available?: boolean; onOpen: () => void }) {
  const [state, setState] = useState<AutoReminderState | null>(null);
  const [error, setError] = useState('');
  useEffect(() => {
    if (!available) return;
    let current = true;
    apiRequest<AutoReminderState>('/payment-follow-up/auto').then((next) => { if (current) setState(next); }).catch((failure) => { if (current) setError(toMessage(failure)); });
    return () => { current = false; };
  }, [revision, available]);
  const combined = useCombinedOn();
  const on = available && Boolean(state?.customers.includes(customerNumber));
  const text = error ? error
    : !available ? 'Turn on invoices and memos first.'
    : !state ? 'Checking…'
    : !on ? 'Off. None are sent.'
    : combined ? 'One combined statement of all overdue invoices.'
    : state.enabled ? 'Start by themselves for due invoices.'
    : 'You start each one from Payment follow-up.';
  return <SwitchRow title="Payment reminders" text={text} on={on} disabled={!available || !state} onToggle={onOpen} />;
}

/** Shows exactly what switching the customer would do before it does anything. */
export function AutoReminderConfirm({ customerNumber, customerName, onBack, onDone }: { customerNumber: string; customerName: string; onBack: () => void; onDone: (message: string) => Promise<void> }) {
  const [preview, setPreview] = useState<AutoPreview | null>(null);
  const [error, setError] = useState('');
  const [checked, setChecked] = useState(false);
  const [busy, setBusy] = useState(false);
  const [saveError, setSaveError] = useState('');
  const [combinedOn, setCombinedOn] = useState<boolean | null>(null);
  const [statement, setStatement] = useState<CombinedPreview | null>(null);
  const [activation, setActivation] = useState<ActivationPreview | null>(null);

  useEffect(() => {
    let current = true;
    // With combined reminders on, turning a customer on sends a statement by itself, so its size is shown first.
    apiRequest<CombinedSettings>('/payment-follow-up/combined/settings')
      .then(async (value) => {
        // With combined reminders off the message is still shown, so people can see the wording; a failure there is not fatal.
        const previewRequest = apiRequest<CombinedPreview>(`/payment-follow-up/customers/${encodeURIComponent(customerNumber)}/combined-preview`);
        const found = value.enabled ? await previewRequest : await previewRequest.catch(() => null);
        const first = value.enabled ? await apiRequest<ActivationPreview>(`/payment-follow-up/customers/${encodeURIComponent(customerNumber)}/activation-preview`) : null;
        if (current) { setStatement(found); setActivation(first); setCombinedOn(value.enabled); }
      })
      .catch((failure) => { if (current) setError(toMessage(failure)); });
    apiRequest<AutoPreview>(`/payment-follow-up/auto/preview/${encodeURIComponent(customerNumber)}`)
      .then((value) => { if (current) setPreview(value); }).catch((failure) => { if (current) setError(toMessage(failure)); });
    return () => { current = false; };
  }, [customerNumber]);

  const turningOff = Boolean(preview?.alreadyAutomatic);
  const count = preview?.wouldStart.length ?? 0;

  async function apply() {
    setBusy(true); setSaveError('');
    try {
      await apiRequest(`/payment-follow-up/auto/customers/${encodeURIComponent(customerNumber)}`, { method: 'PUT', body: JSON.stringify({ enabled: !turningOff, ...(!turningOff && combinedOn ? { confirmInvoices: (activation?.toSend ?? []).map((item) => item.invoiceNumber) } : {}) }) })
        .then(async (result) => {
          const failed = (result as { invoicesFailed?: Array<{ invoiceNumber: string }> } | null)?.invoicesFailed ?? [];
          const queued = (result as { invoicesQueued?: number } | null)?.invoicesQueued ?? 0;
          await onDone(turningOff ? 'Payment reminders are off for this customer.'
            : `Payment reminders are on. ${queued} ${queued === 1 ? 'invoice is' : 'invoices are'} being sent first${failed.length ? `; ${failed.length} could not be queued (${failed.slice(0, 5).map((item) => item.invoiceNumber).join(', ')}${failed.length > 5 ? '…' : ''})` : ''}.`);
        });
    } catch (failure) { setSaveError(toMessage(failure)); } finally { setBusy(false); }
  }

  return (
    <div className="st-panel">
      <button className="st-back" type="button" onClick={onBack} disabled={busy}><ArrowLeft size={14} aria-hidden="true" /> Back</button>
      {error && <LiveNote tone="bad">{error} Nothing was changed. Close this and try again.</LiveNote>}
      {!preview && !error && <p role="status">Checking this customer's invoices in SAP…</p>}
      {preview && turningOff && <>
        <h3 className="st-confirm__title">Turn off payment reminders for {customerName}?</h3>
        <p>Stops all reminders to this customer, including running ones. They resume if you turn it back on.</p>
      </>}
      {preview && !turningOff && combinedOn === null && !error && <p role="status">Working out what would be sent…</p>}
      {preview && !turningOff && combinedOn && statement && <>
        <h3 className="st-confirm__title">Turn on payment reminders for {customerName}?</h3>
        <p>Reminders go to <strong className="mono">{preview.toLast4 ? `•••• ${preview.toLast4}` : formatPhone(null)}</strong>. Combined reminders are on, so a statement of all overdue invoices is sent by itself, between 10 am and 7 pm.</p>
        {activation && !activation.holdReason && (activation.toSend.length > 0 || activation.alreadySent.length > 0) && <div className="st-attention" role="note">
          <h4>{activation.toSend.length === 0 ? 'No invoice needs sending first' : `${activation.toSend.length} ${activation.toSend.length === 1 ? 'invoice' : 'invoices'} will be sent first`}</h4>
          {activation.toSend.length > 0 && <>
            <p>These were never delivered on WhatsApp by this app, so each goes as a PDF before the statement. The sales manager is not copied.</p>
            <ul className="sp-list">
              {activation.toSend.slice(0, SHOWN).map((item) => <li key={item.invoiceNumber}><span><strong>{item.invoiceNumber}</strong><small>Dated {formatDate(item.invoiceDate)} · due {formatDate(item.dueDate)}</small></span><span className="sp-state">{formatCurrency(item.amount, 'INR')}</span></li>)}
              {activation.toSend.length > SHOWN && <li><span>and {activation.toSend.length - SHOWN} more</span></li>}
            </ul>
          </>}
          {activation.alreadySent.length > 0 && <p className="st-hint">{activation.alreadySent.length} {activation.alreadySent.length === 1 ? 'invoice was' : 'invoices were'} delivered earlier and {activation.alreadySent.length === 1 ? 'is' : 'are'} not sent again. {activation.alreadySent.length === 1 ? 'It is' : 'They are'} still in the statement.</p>}
        </div>}
        {statement.messages.length > 0
          ? <h4>{statement.messages.length} {statement.messages.length === 1 ? 'message' : 'messages'} each time · {statement.included} {statement.included === 1 ? 'invoice' : 'invoices'} · {statement.totalDue}</h4>
          : <h4>Nothing would be sent right now{statement.holdReason ? `: ${statement.holdReason}` : ''}</h4>}
        <p className="st-hint">Repeats every {formatDuration(preview.timing.repeatDelaySeconds)}, at most once a day, up to {preview.timing.maximum} times for this customer.</p>
        {statement.messages.length > 0 && <details className="st-details st-details--inline" open>
          <summary>{statement.messages.length === 1 ? 'The message the customer will get' : `The ${statement.messages.length} messages the customer will get`}</summary>
          {statement.messages.map((message) => <div key={message.part}>
            {statement.messages.length > 1 && <p className="ep-label">Message {message.part} of {message.of}</p>}
            <div className="ep-message ec-text">{message.text}</div>
          </div>)}
          <p className="st-hint">The numbers shown are read from SAP just now. The wording is what is sent.</p>
        </details>}
        {statement.messages.length > 0 && <label className="st-approval-check"><input type="checkbox" checked={checked} disabled={busy} onChange={(event) => setChecked(event.target.checked)} /> I understand the customer gets {activation?.toSend.length ? `${activation.toSend.length} ${activation.toSend.length === 1 ? 'invoice' : 'invoices'} now, then ` : ''}{statement.messages.length} {statement.messages.length === 1 ? 'statement message' : 'statement messages'} each time.</label>}
      </>}
      {preview && !turningOff && combinedOn === false && <>
        <h3 className="st-confirm__title">Turn on payment reminders for {customerName}?</h3>
        <p>Reminders go to <strong className="mono">{preview.toLast4 ? `•••• ${preview.toLast4}` : formatPhone(null)}</strong>. {preview.masterOn
          ? 'Automatic start is ON, so journeys start within about a minute.'
          : 'Nothing is sent now; you start each one from Payment follow-up.'}</p>
        <p className="st-hint">First reminder {formatDuration(preview.timing.firstDelaySeconds)} after a journey starts, then every {formatDuration(preview.timing.repeatDelaySeconds)}, up to {preview.timing.maximum}. {preview.masterOn && (preview.goLiveDate ? `Only invoices falling due on or after ${formatDate(preview.goLiveDate)} begin.` : 'No go-live date is set.')}</p>
        <h4>{count === 0 ? 'No invoice is ready for a reminder right now' : preview.masterOn ? `${count} ${count === 1 ? 'invoice would' : 'invoices would'} start` : `${count} ${count === 1 ? 'invoice is' : 'invoices are'} ready for you to start`}</h4>
        {count > 0 && <ul className="sp-list">
          {preview.wouldStart.slice(0, SHOWN).map((item) => <li key={item.invoiceNumber}><span><strong>{item.invoiceNumber}</strong><small>Dated {formatDate(item.invoiceDate)} · due {formatDate(item.dueDate)}</small></span><span className="sp-state">{formatCurrency(item.amount, item.currency)}</span></li>)}
          {count > SHOWN && <li><span>and {count - SHOWN} more</span></li>}
        </ul>}
        {statement && statement.messages.length > 0 && <details className="st-details st-details--inline" open>
          <summary>{statement.messages.length === 1 ? 'How the combined message will look' : `How the ${statement.messages.length} combined messages will look`}</summary>
          {statement.messages.map((message) => <div key={message.part}>
            {statement.messages.length > 1 && <p className="ep-label">Message {message.part} of {message.of}</p>}
            <div className="ep-message ec-text">{message.text}</div>
          </div>)}
          <p className="st-hint">Combined reminders are off, so this is not sent now. It is what this customer would get once "Send combined reminders" is on in Settings → Reminders.</p>
        </details>}
        {statement && statement.messages.length === 0 && statement.holdReason && <p className="st-hint">Combined message: nothing would be sent to this customer right now. {statement.holdReason}</p>}
        {preview.skipped.length > 0 && <details className="st-details st-details--inline">
          <summary>{preview.skipped.length} left out</summary>
          <ul className="sp-list">
            {preview.skipped.slice(0, 30).map((item) => <li key={item.invoiceNumber}><span><strong>{item.invoiceNumber}</strong><small>{item.reason}</small></span><span className="sp-state">{formatCurrency(item.amount, item.currency)}</span></li>)}
          </ul>
        </details>}
        {count > 0 && preview.masterOn && <label className="st-approval-check"><input type="checkbox" checked={checked} disabled={busy} onChange={(event) => setChecked(event.target.checked)} /> I have checked this list. These are real WhatsApp reminders to the customer.</label>}
      </>}
      {saveError && <LiveNote tone="bad">{saveError}</LiveNote>}
      <div className="modal-footer">
        <button className="button button--secondary" type="button" onClick={onBack} disabled={busy}>Cancel</button>
        <button className={turningOff ? 'button button--danger' : 'button button--primary'} type="button" disabled={!preview || busy || (!turningOff && (combinedOn === null || (combinedOn ? Boolean(statement?.messages.length) : preview.masterOn && count > 0) && !checked))} onClick={() => void apply()}>
          {busy ? 'Saving…' : turningOff ? 'Turn off' : 'Turn on'}
        </button>
      </div>
    </div>
  );
}
