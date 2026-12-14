import { useEffect, useState } from 'react';
import { apiRequest } from '../lib/api';
import { formatDateTime } from '../lib/format';
import type { ReminderAlarm } from '../types';

/** Shows only when something that should have gone has not. */
export function ReminderAlarmBanner() {
  const [alarm, setAlarm] = useState<ReminderAlarm | null>(null);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    let current = true;
    const load = () => apiRequest<ReminderAlarm>('/payment-follow-up/alarm')
      .then((value) => { if (current) { setAlarm(value); setFailed(false); } })
      .catch(() => { if (current) setFailed(true); });
    void load();
    const timer = window.setInterval(() => void load(), 5 * 60_000);
    return () => { current = false; window.clearInterval(timer); };
  }, []);

  if (failed) return <div className="alert alert--error" role="alert">Could not check whether any reminder is late.</div>;
  if (!alarm || alarm.warnings.length + alarm.lateCount + alarm.notReminded.length === 0) return null;
  return (
    <div className="alert alert--error" role="alert">
      {alarm.warnings.map((warning) => <p key={warning}>{warning}</p>)}
      {alarm.lateCount > 0 && <details>
        <summary>{alarm.lateCount} {alarm.lateCount === 1 ? 'reminder is' : 'reminders are'} more than a day late</summary>
        <ul>{alarm.late.map((item) => <li key={item.invoiceNumber}>{item.invoiceNumber} · due {formatDateTime(item.dueSince)} · {item.reason}</li>)}</ul>
      </details>}
      {alarm.notReminded.length > 0 && <details>
        <summary>Some customers were not reminded</summary>
        <ul>{alarm.notReminded.map((item) => <li key={item.customerNumber}>{item.customerNumber} · {item.reason}</li>)}</ul>
      </details>}
    </div>
  );
}
