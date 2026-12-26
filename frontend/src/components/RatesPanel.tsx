import { useState, type ReactNode } from 'react';
import { apiRequest } from '../lib/api';
import { formatRupees, toMessage } from '../lib/format';
import type { TermsCustomer } from '../types';
import { SidePanel } from './SidePanel';

export type RateSection = 'discount' | 'interest';
type Choice = 'keep' | 'set' | 'remove';

/** The server takes at most 2000 customers in one request. */
const BATCH = 1000;
const EXAMPLE = 100_000;
const EXAMPLE_DAYS = 10;
const people = (count: number) => `${count.toLocaleString('en-IN')} ${count === 1 ? 'customer' : 'customers'}`;
const validPercent = (value: string) => value.trim() !== '' && Number(value) >= 0 && Number(value) <= 100;

/** Sets, changes or removes the discount and the interest of one customer or of many at once. */
export function RatesPanel({ customers, start, onClose, onSaved }: {
  customers: TermsCustomer[];
  /** Which setting the person came to add; it opens switched on. */
  start?: RateSection;
  onClose: () => void;
  onSaved: (message: string) => void;
}) {
  const single = customers.length === 1 ? customers[0]! : null;
  const had = {
    discount: customers.filter((item) => item.rule?.discountPercent != null).length,
    interest: customers.filter((item) => item.rule?.interestPercent != null).length,
  };
  const first = (section: RateSection): Choice => (start === section || (single && had[section] > 0) ? 'set' : 'keep');
  const [discountChoice, setDiscountChoice] = useState<Choice>(() => first('discount'));
  const [interestChoice, setInterestChoice] = useState<Choice>(() => first('interest'));
  const [discount, setDiscount] = useState(String(single?.rule?.discountPercent ?? ''));
  const [interest, setInterest] = useState(String(single?.rule?.interestPercent ?? ''));
  const [grace, setGrace] = useState(String(single?.rule?.graceDays ?? 0));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  const graceValid = grace.trim() !== '' && Number.isInteger(Number(grace)) && Number(grace) >= 0 && Number(grace) <= 365;
  const ready = (discountChoice !== 'set' || validPercent(discount)) && (interestChoice !== 'set' || (validPercent(interest) && graceValid));
  const removing = ([['discount', discountChoice], ['interest', interestChoice]] as const)
    .filter(([section, choice]) => choice === 'remove' && had[section] > 0).map(([section]) => section);
  const setting = discountChoice === 'set' || interestChoice === 'set';

  async function save() {
    setBusy(true); setError('');
    const numbers = customers.map((item) => item.customerNumber);
    let done = 0;
    try {
      for (let at = 0; at < numbers.length; at += BATCH) {
        const batch = numbers.slice(at, at + BATCH);
        if (setting) {
          await apiRequest('/payment-terms/rules/customers', { method: 'PUT', body: JSON.stringify({
            customers: batch,
            ...(discountChoice === 'set' ? { discount: { percent: Number(discount) } } : {}),
            ...(interestChoice === 'set' ? { interest: { percent: Number(interest), graceDays: Number(grace) } } : {}),
          }) });
        }
        if (removing.length) await apiRequest('/payment-terms/rules/remove', { method: 'POST', body: JSON.stringify({ customers: batch, sections: removing }) });
        done += batch.length;
      }
      onSaved(`Rates saved for ${single ? single.name : people(numbers.length)}`);
    } catch (failure) {
      setError(`${toMessage(failure)}${done > 0 ? ` ${people(done)} were saved before this. Save again to finish the rest.` : ''}`);
      setBusy(false);
    }
  }

  const exampleDays = Math.max(0, EXAMPLE_DAYS - Number(grace));
  return (
    <SidePanel
      title={single ? single.name : `Set rates for ${people(customers.length)}`}
      subtitle={single ? `Customer ${single.customerNumber}` : 'The same rates go to everyone you selected'}
      busy={busy} onClose={onClose}
      footer={<>
        <button className="button button--secondary" type="button" disabled={busy} onClick={onClose}>Cancel</button>
        <button className="button button--primary" type="button" disabled={busy || !ready || (!setting && removing.length === 0)} onClick={() => void save()}>{busy ? 'Saving…' : 'Save rates'}</button>
      </>}
    >
      <div className="tm-rates">
        <RateBlock title="Early-payment discount" single={Boolean(single)} had={had.discount} choice={discountChoice} busy={busy} onChoice={setDiscountChoice}>
          <NumberField label="Discount" unit="%" value={discount} valid={discount === '' || validPercent(discount)} problem="Enter 0 to 100" busy={busy} onChange={setDiscount} />
          {validPercent(discount) && <Example when="paid by the due date" amount={(EXAMPLE * Number(discount)) / 100} note="credit note" />}
        </RateBlock>
        <RateBlock title="Late-payment interest" single={Boolean(single)} had={had.interest} choice={interestChoice} busy={busy} onChoice={setInterestChoice}>
          <div className="tm-pair">
            <NumberField label="Interest" unit="% a year" value={interest} valid={interest === '' || validPercent(interest)} problem="Enter 0 to 100" busy={busy} onChange={setInterest} />
            <NumberField label="Grace period" unit="days" value={grace} valid={graceValid} problem="Whole days, 0 to 365" whole busy={busy} onChange={setGrace} />
          </div>
          {validPercent(interest) && graceValid && <Example when={`paid ${EXAMPLE_DAYS} days late`} amount={(EXAMPLE * Number(interest) * exampleDays) / 100 / 365} note="debit note" />}
        </RateBlock>
        {error && <div className="alert alert--error" role="alert">{error}</div>}
      </div>
    </SidePanel>
  );
}

function RateBlock({ title, single, had, choice, busy, onChoice, children }: {
  title: string; single: boolean; had: number; choice: Choice; busy: boolean; onChoice: (choice: Choice) => void; children: ReactNode;
}) {
  // One customer is simply on or off. For many, "No change" keeps whatever each of them has now.
  const off: Choice = had > 0 ? 'remove' : 'keep';
  const options: Array<{ value: Choice; label: string }> = single
    ? [{ value: off, label: 'Off' }, { value: 'set', label: 'On' }]
    : [{ value: 'keep', label: 'No change' }, { value: 'set', label: 'Set' }, ...(had > 0 ? [{ value: 'remove' as const, label: 'Remove' }] : [])];
  return (
    <section className={choice === 'set' ? 'tm-rate tm-rate--on' : 'tm-rate'}>
      <header>
        <h3>{title}</h3>
        <div className="tm-choice" role="group" aria-label={title}>
          {options.map((option) => <button key={option.label} type="button" disabled={busy} aria-pressed={choice === option.value} onClick={() => onChoice(option.value)}>{option.label}</button>)}
        </div>
      </header>
      {choice === 'set' && <div className="tm-rate__body">{children}{!single && had > 0 && <p className="tm-note">Replaces the current rate of {people(had)}.</p>}</div>}
      {choice === 'remove' && <p className="tm-note tm-note--pad">{single ? 'The current rate will be removed.' : `Removes the rate of ${people(had)}.`}</p>}
    </section>
  );
}

function NumberField({ label, unit, value, valid, problem, whole = false, busy, onChange }: {
  label: string; unit: string; value: string; valid: boolean; problem: string; whole?: boolean; busy: boolean; onChange: (value: string) => void;
}) {
  return (
    <label className="tm-number">
      <span>{label}</span>
      <span className={valid ? 'tm-number__box' : 'tm-number__box tm-number__box--bad'}>
        <input type="number" min={0} max={whole ? 365 : 100} step={whole ? 1 : 0.01} inputMode={whole ? 'numeric' : 'decimal'} placeholder="0" value={value} disabled={busy} aria-invalid={!valid} onChange={(event) => onChange(event.target.value)} />
        <em>{unit}</em>
      </span>
      {!valid && <small className="text-danger">{problem}</small>}
    </label>
  );
}

function Example({ when, amount, note }: { when: string; amount: number; note: string }) {
  return <p className="tm-example"><span>{formatRupees(EXAMPLE)} invoice, {when}</span><strong>{formatRupees(amount)} {note}</strong></p>;
}
