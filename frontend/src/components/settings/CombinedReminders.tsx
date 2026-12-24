import { useEffect, useState } from 'react';
import { apiRequest } from '../../lib/api';
import { toMessage } from '../../lib/format';
import type { CombinedSends, CombinedSettings } from '../../types';
import { Card, LiveNote, Skeleton, SwitchRow } from './ui';

type Change = Partial<Pick<CombinedSettings, 'enabled' | 'holdUnmatched' | 'managerCopy' | 'minimumAmount' | 'excludedCustomers'>>;

/** One statement per customer with all their overdue invoices, instead of a journey for each invoice. */
export function CombinedRemindersCard() {
  const [settings, setSettings] = useState<CombinedSettings | null>(null);
  const [sends, setSends] = useState<CombinedSends | null>(null);
  const [excluded, setExcluded] = useState('');
  const [minimum, setMinimum] = useState('');
  const [confirming, setConfirming] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    let current = true;
    apiRequest<CombinedSettings>('/payment-follow-up/combined/settings')
      .then((value) => { if (current) { setSettings(value); setExcluded(value.excludedCustomers.join(', ')); setMinimum(String(value.minimumAmount)); } })
      .catch((failure) => { if (current) setError(toMessage(failure)); });
    // Today's record is extra information; the settings still work if it cannot be read.
    apiRequest<CombinedSends>('/payment-follow-up/combined/sends').then((value) => { if (current) setSends(value); }).catch(() => undefined);
    return () => { current = false; };
  }, []);

  // Only the changed setting is sent, so a page left open cannot put old values back.
  async function save(change: Change) {
    setBusy(true); setError('');
    try {
      const saved = await apiRequest<CombinedSettings>('/payment-follow-up/combined/settings', { method: 'PUT', body: JSON.stringify(change) });
      setSettings(saved); setExcluded(saved.excludedCustomers.join(', ')); setMinimum(String(saved.minimumAmount)); setConfirming(false);
    } catch (failure) {
      setError(toMessage(failure));
    } finally {
      setBusy(false);
    }
  }

  const minimumValue = Number(minimum);
  const minimumValid = minimum.trim() !== '' && Number.isInteger(minimumValue) && minimumValue >= 0 && minimumValue <= 100_000_000;
  const numbers = excluded.split(/[\s,]+/).filter(Boolean);
  const people = (count: number) => `${count} ${count === 1 ? 'customer' : 'customers'}`;

  return (
    <Card title="Combined reminders" description="One statement listing all of a customer's overdue invoices, 8 to a message, sent between 10 am and 7 pm.">
      {error && <LiveNote tone="bad">{error}</LiveNote>}
      {!settings ? !error && <Skeleton rows={3} /> : <>
        {settings.stoppedReason && <LiveNote tone="bad">Sending was switched off automatically. {settings.stoppedReason}</LiveNote>}
        <SwitchRow title="Send combined reminders" on={settings.enabled} busy={busy}
          disabled={!settings.serverCanSend && !settings.enabled}
          text={!settings.serverCanSend ? 'Sending is not switched on for this server yet.'
            : settings.enabled ? `On for ${people(settings.customersOn)}. Switch off to stop, including a run in progress. Separate per-invoice reminders cannot be started.`
            : 'Off. Nothing combined is sent.'}
          onToggle={() => { if (settings.enabled) void save({ enabled: false }); else setConfirming(true); }}
          extra={confirming && !settings.enabled ? <div className="st-confirm-inline">
            <p>{people(settings.customersOn)} with payment reminders on will get a statement of all overdue invoices, however old, during today's sending hours or at 10 am.</p>
            <button className="button button--secondary" type="button" disabled={busy} onClick={() => setConfirming(false)}>Cancel</button>
            <button className="button button--primary" type="button" disabled={busy} onClick={() => void save({ enabled: true })}>Turn on</button>
          </div> : undefined} />
        <SwitchRow title="Hold when money is not matched" on={settings.holdUnmatched} busy={busy}
          text={settings.holdUnmatched ? 'A customer with a payment SAP has not matched to an invoice is not reminded.' : 'The unmatched money is taken off the oldest invoices and the rest is reminded.'}
          onToggle={() => void save({ holdUnmatched: !settings.holdUnmatched })} />
        <SwitchRow title="Copy to sales managers" on={settings.managerCopy} busy={busy}
          text={!settings.managerCopy ? 'Managers get no copy of reminders.'
            : settings.managerCopyAvailable ? 'The sales manager gets a copy of each reminder message.'
            : 'Saved, but manager copies are switched off on this server, so none are sent.'}
          onToggle={() => void save({ managerCopy: !settings.managerCopy })} />
        <div className="cp-row">
          <div className="cp-row__head"><strong>Smallest invoice to remind</strong></div>
          <p>An invoice that owes less than this many rupees is not eligible: it is left out of the lists and never reminded, by either kind of reminder. {settings.minimumAmount === 0 ? 'No minimum is set.' : `Now ₹${settings.minimumAmount.toLocaleString('en-IN')}.`} Use 0 for no minimum. Reminders already running are not changed.</p>
          <div className="st-exclude">
            <input type="number" min={0} step={1} inputMode="numeric" aria-label="Smallest invoice amount in rupees" value={minimum} disabled={busy} aria-invalid={!minimumValid} onChange={(event) => setMinimum(event.target.value)} />
            <button className="button button--secondary" type="button" disabled={busy || !minimumValid || minimumValue === settings.minimumAmount} onClick={() => void save({ minimumAmount: minimumValue })}>Save</button>
          </div>
          {!minimumValid && <small className="text-danger">Enter a whole number of rupees, 0 or more.</small>}
        </div>
        <div className="cp-row">
          <div className="cp-row__head"><strong>Never remind these customers</strong></div>
          <p>Customer numbers, separated by commas. Applies to every kind of reminder. 4012 is never reminded.</p>
          <div className="st-exclude">
            <input type="text" aria-label="Customer numbers never to remind" value={excluded} disabled={busy} onChange={(event) => setExcluded(event.target.value)} />
            <button className="button button--secondary" type="button" disabled={busy || numbers.join() === settings.excludedCustomers.join()} onClick={() => void save({ excludedCustomers: numbers })}>Save</button>
          </div>
        </div>
        {sends && sends.accepted + sends.failed + sends.unknown + sends.notSent > 0 && <div className="cp-row">
          <div className="cp-row__head"><strong>Today</strong></div>
          <p>{sends.accepted} messages accepted for {people(sends.customers)} · {sends.failed} refused · {sends.unknown} uncertain · {sends.notSent} not sent. Accepted does not mean delivered.</p>
          {sends.problems.length > 0 && <ul className="sp-list">
            {sends.problems.map((item, index) => <li key={index}><span><strong>{item.customerNumber}</strong><small>{item.status === 'failed' ? 'Refused' : 'Uncertain'} · {item.detail}</small></span></li>)}
          </ul>}
        </div>}
      </>}
    </Card>
  );
}
