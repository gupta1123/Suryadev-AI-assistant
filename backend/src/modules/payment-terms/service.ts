import { isNeverRemind } from '../payment-follow-up/combined-settings.js';
import { todayInIndia } from '../payment-follow-up/policy.js';
import { assess, type Assessment, type LedgerInvoice } from './calc.js';
import { readLedger } from './ledger.js';
import { getRules } from './rules.js';

// The SAP read is slow, so a recent copy is reused and one rebuild is shared by everyone who asks. The rules are applied
// fresh on every request, so a changed setting shows straight away.
const FRESH_MS = 5 * 60_000;
export const ALLOWED_DAYS = [30, 60, 90, 180] as const;
export const DEFAULT_DAYS = 90;

type Cached = { rows: LedgerInvoice[]; at: number };
const cache = new Map<number, Cached>();
const building = new Map<number, Promise<Cached>>();

function addDays(day: string, count: number): string {
  return new Date(Date.parse(`${day}T00:00:00Z`) + count * 86_400_000).toISOString().slice(0, 10);
}

function build(days: number): Promise<Cached> {
  let job = building.get(days);
  if (!job) {
    const today = todayInIndia();
    job = readLedger(addDays(today, -days), today)
      .then((rows) => { const value = { rows, at: Date.now() }; cache.set(days, value); return value; })
      .finally(() => { building.delete(days); });
    building.set(days, job);
    job.catch(() => undefined);
  }
  return job;
}

export type TermsList = { ready: boolean; checkedAt: string | null; today: string; days: number; rows: Assessment[] };

/** Waits a short while for a fresh read; if SAP is slower than that, answers "not ready" and the screen asks again. */
export async function listTermsInvoices(days: number, waitMs = 20_000): Promise<TermsList> {
  const today = todayInIndia();
  let cached = cache.get(days);
  if (!cached || Date.now() - cached.at >= FRESH_MS) {
    const job = build(days);
    if (!cached) {
      const winner = await Promise.race([job, new Promise<null>((resolve) => setTimeout(() => resolve(null), waitMs).unref())]);
      if (!winner) return { ready: false, checkedAt: null, today, days, rows: [] };
      cached = winner;
    }
  }
  const rules = (await getRules()).customers;
  const rows = cached.rows.filter((row) => !isNeverRemind(row.customerNumber))
    .map((row) => assess(row, rules[row.customerNumber] ?? null, today))
    .sort((a, b) => (a.dueDate ?? '9999').localeCompare(b.dueDate ?? '9999') || a.invoiceNumber.localeCompare(b.invoiceNumber));
  return { ready: true, checkedAt: new Date(cached.at).toISOString(), today, days, rows };
}
