// What SAP says about invoices for payment reminders: the due date, the balance still owed, and whether the
// customer has money that is not yet matched to a bill. Read-only. The eligible list, the journey start,
// the check before every message and the paid check all ask here, so they cannot disagree.
import { SapODataClient, escapeODataString, type ODataRecord } from '../invoice-delivery/sap-client.js';
import { headerStop, judge, type DemoHeader, type DemoVerdict } from '../payment-demo/domain.js';
import { createDemoSap, toHeader } from '../payment-demo/sap.js';

const BATCH = 40;
/** Header and product-line reads run this many at a time. Each accounts batch is three reads, so it uses fewer. */
const PARALLEL = 12;
const ACCOUNTS_PARALLEL = 8;

// Facts about an invoice that cannot change, or not before a known day, are remembered so the next list
// does not ask SAP again. Held in memory only; a restart simply starts fresh.
const CLOSED_MS = 6 * 3_600_000;
const NOT_DUE_MS = 3_600_000;
const known = new Map<string, { at: number; dueDate: string | null }>();
const itemsSeen = new Map<string, ODataRecord[]>();

/** True when this invoice was already found closed (paid, cancelled, not a reminder invoice) or not due until a later day. */
export function knownNotEligible(number: string, today: string): boolean {
  const entry = known.get(number);
  if (!entry) return false;
  if (Date.now() - entry.at > (entry.dueDate ? NOT_DUE_MS : CLOSED_MS)) { known.delete(number); return false; }
  return !entry.dueDate || entry.dueDate > today;
}
export function rememberNotEligible(number: string, dueDate: string | null = null): void { known.set(number, { at: Date.now(), dueDate }); }
export function forgetSapFacts(): void { known.clear(); itemsSeen.clear(); }

export type SapBalance = {
  header: DemoHeader;
  /** send = a reminder is fine; wait = hold it; stop = paid or cancelled. */
  verdict: DemoVerdict;
  /** SAP's net due date. Null when the invoice never reached the accounts. */
  dueDate: string | null;
  /** Balance still owed. Null when SAP cannot say. */
  owed: number | null;
  /** The customer's money not matched to any bill. */
  unmatched: number;
  /** False when the accounts could not be read at all. */
  readable: boolean;
};

async function inBatches<T>(items: T[], work: (batch: T[]) => Promise<void>): Promise<void> {
  const batches: T[][] = [];
  for (let at = 0; at < items.length; at += BATCH) batches.push(items.slice(at, at + BATCH));
  let next = 0;
  await Promise.all(Array.from({ length: Math.min(PARALLEL, batches.length) }, async () => {
    while (next < batches.length) await work(batches[next++]!);
  }));
}

const either = (numbers: string[]) => numbers.map((number) => `BillingDocument eq '${escapeODataString(number)}'`).join(' or ');

/** Raw invoice headers by number. `also` narrows what SAP may return, e.g. to ordinary invoices. */
export async function readSapHeaders(numbers: string[], also?: string): Promise<Map<string, ODataRecord>> {
  const found = new Map<string, ODataRecord>();
  const client = new SapODataClient();
  await inBatches([...new Set(numbers)], async (batch) => {
    const rows = await client.collection('API_BILLING_DOCUMENT_SRV', 'A_BillingDocument', {
      filter: also ? `(${either(batch)}) and ${also}` : either(batch),
    });
    for (const row of rows) found.set(String(row.BillingDocument), row);
  });
  return found;
}

/** Product lines of many invoices, grouped by invoice number. */
export async function readSapItems(numbers: string[]): Promise<Map<string, ODataRecord[]>> {
  const found = new Map<string, ODataRecord[]>();
  const client = new SapODataClient();
  // The product lines of an invoice never change once it is issued.
  const wanted = [...new Set(numbers)].filter((number) => {
    const seen = itemsSeen.get(number);
    if (seen) found.set(number, seen);
    return !seen;
  });
  await inBatches(wanted, async (batch) => {
    const rows = await client.collection('API_BILLING_DOCUMENT_SRV', 'A_BillingDocumentItem', { filter: either(batch) });
    // A full page of 5000 would mean lines were cut off, and an unseen product could slip through.
    if (rows.length >= 5000) throw new Error('Unable to inspect all material lines');
    for (const row of rows) {
      const number = String(row.BillingDocument);
      found.set(number, [...(found.get(number) ?? []), row]);
    }
    // Only whole invoices are remembered. An invoice with no lines at all is not, so it is asked again.
    for (const number of batch) if (found.has(number)) itemsSeen.set(number, found.get(number)!);
    if (itemsSeen.size > 20_000) itemsSeen.clear();
  });
  return found;
}

/** `baselines` is the unmatched money each running journey started with: more of it arriving holds the reminder. */
export async function balancesFor(headers: ODataRecord[], baselines = new Map<string, number>()): Promise<Map<string, SapBalance>> {
  const client = () => new SapODataClient();
  const parsed = headers.map(toHeader);
  // A header that already says paid or cancelled needs no accounts lookup, which keeps the list quick.
  const books = await createDemoSap(client, client, ACCOUNTS_PARALLEL).accountingMany(parsed.filter((header) => !headerStop(header)));
  return new Map(parsed.map((header) => {
    const accounting = books.get(header.billingDocument) ?? { ok: false as const, reason: 'not read' };
    const verdict = judge(header, accounting, baselines.get(header.billingDocument));
    return [header.billingDocument, {
      header, verdict,
      dueDate: accounting.ok ? accounting.dueDate : null,
      owed: verdict.action === 'stop' ? 0 : verdict.amount ?? null,
      unmatched: accounting.ok ? accounting.unlinkedCredit : 0,
      readable: accounting.ok || verdict.action === 'stop',
    }];
  }));
}

/** One invoice, read fresh. Null when SAP does not have it. */
export async function readInvoiceBalance(number: string, unmatchedBaseline?: number): Promise<SapBalance | null> {
  const header = (await readSapHeaders([number])).get(number);
  if (!header) return null;
  const baselines = unmatchedBaseline === undefined ? new Map<string, number>() : new Map([[number, unmatchedBaseline]]);
  return (await balancesFor([header], baselines)).get(number) ?? null;
}
