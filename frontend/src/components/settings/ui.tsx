import type { ReactNode } from 'react';

export type Tone = 'ok' | 'test' | 'warn' | 'bad' | 'off';

export function Pill({ tone, children }: { tone: Tone; children: ReactNode }) {
  return <span className={`st-pill st-pill--${tone}`}>{children}</span>;
}

export function Card({
  title,
  description,
  action,
  flush = false,
  children,
}: {
  title?: string;
  description?: ReactNode;
  action?: ReactNode;
  flush?: boolean;
  children: ReactNode;
}) {
  return (
    <section className="st-card">
      {(title || action) && (
        <header className="st-card__head">
          <div>
            {title && <h2>{title}</h2>}
            {description && <p>{description}</p>}
          </div>
          {action}
        </header>
      )}
      <div className={`${flush ? 'st-card__body st-card__body--flush' : 'st-card__body'}${title || action ? '' : ' st-card__body--solo'}`}>{children}</div>
    </section>
  );
}

export function Skeleton({ rows = 3 }: { rows?: number }) {
  return (
    <div className="st-skeleton" aria-busy="true" aria-label="Loading">
      {Array.from({ length: rows }, (_, index) => <span key={index} />)}
    </div>
  );
}

/** Announces a short result ("Saved") to screen readers without moving focus. */
export function LiveNote({ tone = 'ok', children }: { tone?: 'ok' | 'bad'; children: ReactNode }) {
  return <p className={`st-live st-live--${tone}`} role={tone === 'bad' ? 'alert' : 'status'}>{children}</p>;
}

/** One on/off setting: title, one line of text, and a switch. The switch only asks; the caller confirms. */
export function SwitchRow({
  title,
  text,
  on,
  disabled = false,
  busy = false,
  tone,
  extra,
  onToggle,
}: {
  title: string;
  text: ReactNode;
  on: boolean;
  disabled?: boolean;
  busy?: boolean;
  tone?: 'warn';
  extra?: ReactNode;
  onToggle?: () => void;
}) {
  return (
    <div className={`cp-row${tone ? ` cp-row--${tone}` : ''}`}>
      <div className="cp-row__head">
        <strong>{title}</strong>
        {onToggle && (
          <button
            type="button"
            role="switch"
            aria-checked={on}
            aria-label={title}
            className="cp-switch"
            disabled={disabled || busy}
            onClick={onToggle}
          ><span /></button>
        )}
      </div>
      <p>{text}</p>
      {extra && <div className="cp-row__extra">{extra}</div>}
    </div>
  );
}
