// Every invoice SAP's accounts still show as unpaid or partly paid and already due, with all products enabled, for ALL customers. Read-only and display-only:
// it does not depend on messaging being on, and nothing here can send a message or start a journey.
import { SapODataClient, escapeODataString, type ODataRecord } from '../invoice-delivery/sap-client.js';
import { headerStop } from '../payment-demo/domain.js';
import { toHeader } from '../payment-demo/sap.js';
import { sapDay } from '../payment-demo/sap.js';
import { materialItemsBlocker, readMaterialState } from '../messaging/tmt-materials.js';
import { todayInIndia } from './policy.js';
import { readSapHeaders, readSapItems } from './sap-balance.js';

/** The accounts start in 2025; nothing earlier is open. This is a display start, not the sending cutoff. */
export const OPEN_INVOICES_SINCE = '2025-01-01';
const SERVICE = 'API_OPLACCTGDOCITEMCUBE_SRV';
const ITEMS = 'A_OperationalAcctgDocItemCube';
/** SAP gives at most this many rows per request and may drop the rest without saying so. */
const SAP_ROW_LIMIT = 5000;
const FRESH_MS = 5 * 60_000;

export type OpenInvoice = {
  invoiceNumber: string;
  customerNumber: string;
  customerName: string;
  invoiceDate: string | null;
  dueDate: string | null;
  invoiceAmount: number;
  /** Still to pay. */
  amount: number;
  status: 'not_paid' | 'partly_paid';
  daysLate: number;
  /** What the customer owes overall once payments and credits are netted (negative = in credit). */
  customerNet: number;
  /** Customer payments SAP has received but not matched to any invoice. */
  customerUnmatched: number;
};

const text = (value: unknown) => (value == null ? '' : String(value).trim());
const money = (value: unknown) => Math.abs(Number(value ?? 0));
const signed = (line: ODataRecord) => (text(line.DebitCreditCode) === 'S' ? money(line.AmountInCompanyCodeCurrency) : -money(line.AmountInCompanyCodeCurrency));
const round2 = (value: number) => Math.round(value * 100) / 100;

function daysBetween(from: string, to: string): number {
  return Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86_400_000);
}

/** Turns SAP's open customer lines into unpaid / partly paid invoices. Pure, so it can be tested. */
export function buildOpenInvoices(lines: ODataRecord[], today: string): OpenInvoice[] {
  const net = new Map<string, number>();
  const unmatched = new Map<string, number>();
  for (const line of lines) {
    const customer = text(line.Customer);
    net.set(customer, (net.get(customer) ?? 0) + signed(line));
    if (text(line.DebitCreditCode) === 'H' && !text(line.InvoiceReference)) {
      unmatched.set(customer, (unmatched.get(customer) ?? 0) + money(line.AmountInCompanyCodeCurrency));
    }
  }

  const documentKey = (company: unknown, year: unknown, document: unknown) => `${text(company)}|${text(year)}|${text(document)}`;
  const invoices = new Map<string, ODataRecord[]>();
  for (const line of lines) {
    if (text(line.AccountingDocumentType) === 'RV' && text(line.DebitCreditCode) === 'S' && text(line.BillingDocument)) {
      const key = documentKey(line.CompanyCode, line.FiscalYear, line.AccountingDocument);
      invoices.set(key, [...(invoices.get(key) ?? []), line]);
    }
  }
  // Payments and credit memos that point at an invoice (a part payment, for example).
  const linked = new Map<string, ODataRecord[]>();
  for (const line of lines) {
    const reference = text(line.InvoiceReference);
    if (!reference) continue;
    const year = text(line.InvoiceReferenceFiscalYear);
    for (const fiscalYear of year && year !== '0000' ? [year] : [text(line.FiscalYear)]) {
      const key = documentKey(line.CompanyCode, fiscalYear, reference);
      if (invoices.has(key)) linked.set(key, [...(linked.get(key) ?? []), line]);
    }
  }

  const rows: OpenInvoice[] = [];
  for (const [key, own] of invoices) {
    const first = own[0]!;
    const customer = text(first.Customer);
    const others = (linked.get(key) ?? []).filter((line) => !own.includes(line));
    const invoiceAmount = own.reduce((sum, line) => sum + money(line.AmountInCompanyCodeCurrency), 0);
    const open = [...own, ...others].reduce((sum, line) => sum + signed(line), 0);
    if (open <= 0.005) continue;
    const due = own.map((line) => sapDay(line.NetDueDate)).filter((value): value is string => Boolean(value)).sort()[0] ?? null;
    rows.push({
      invoiceNumber: text(first.BillingDocument),
      customerNumber: customer,
      customerName: text(first.CustomerName) || customer,
      invoiceDate: sapDay(first.DocumentDate) ?? sapDay(first.PostingDate),
      dueDate: due,
      invoiceAmount: round2(invoiceAmount),
      amount: round2(open),
      status: open < invoiceAmount - 0.005 ? 'partly_paid' : 'not_paid',
      daysLate: due ? Math.max(0, daysBetween(due, today)) : 0,
      customerNet: round2(net.get(customer) ?? 0),
      customerUnmatched: round2(unmatched.get(customer) ?? 0),
    });
  }
  return rows.sort((a, b) => (a.dueDate ?? '9999').localeCompare(b.dueDate ?? '9999') || a.invoiceNumber.localeCompare(b.invoiceNumber));
}

const SELECT = [
  'CompanyCode', 'FiscalYear', 'AccountingDocument', 'AccountingDocumentType', 'DebitCreditCode', 'Customer', 'CustomerName',
  'BillingDocument', 'InvoiceReference', 'InvoiceReferenceFiscalYear', 'AmountInCompanyCodeCurrency', 'NetDueDate', 'DocumentDate', 'PostingDate',
];

function addDays(day: string, count: number): string {
  return new Date(Date.parse(`${day}T00:00:00Z`) + count * 86_400_000).toISOString().slice(0, 10);
}

/** Reads every open customer line in the date range. A range that fills SAP's row limit is split until nothing is cut off. */
async function readOpenLines(client: SapODataClient, from: string, to: string, into: ODataRecord[], only = ''): Promise<void> {
  const filter = `FinancialAccountType eq 'D' and ClearingAccountingDocument eq '' and PostingDate ge datetime'${from}T00:00:00' and PostingDate lt datetime'${to}T00:00:00'${only}`;
  const rows = await client.collection(SERVICE, ITEMS, { filter, select: SELECT, top: SAP_ROW_LIMIT });
  const span = daysBetween(from, to);
  if (rows.length >= SAP_ROW_LIMIT && span > 1) {
    const middle = addDays(from, Math.floor(span / 2));
    await readOpenLines(client, from, middle, into, only);
    await readOpenLines(client, middle, to, into, only);
    return;
  }
  // A single day that still fills the limit cannot be split further, so fail rather than show a partial list.
  if (rows.length >= SAP_ROW_LIMIT) throw new Error('SAP returned too many open items for one day to read them all');
  into.push(...rows);
}

let cache: { rows: OpenInvoice[]; at: number } | null = null;
let inFlight: Promise<OpenInvoice[]> | null = null;

export async function listSapOpenInvoices(): Promise<{ since: string; checkedAt: string; invoices: OpenInvoice[] }> {
  if (!cache || Date.now() - cache.at >= FRESH_MS) {
    if (!inFlight) {
      inFlight = (async () => {
        const today = todayInIndia();
        const lines: ODataRecord[] = [];
        await readOpenLines(new SapODataClient(), OPEN_INVOICES_SINCE, addDays(today, 366), lines);
        // Same rules as the eligible list: only invoices already due, and only if every product on them is enabled.
        const due = buildOpenInvoices(lines, today).filter((row) => row.dueDate !== null && row.dueDate <= today);
        const [items, materialState] = await Promise.all([readSapItems(due.map((row) => row.invoiceNumber)), readMaterialState()]);
        const rows = due.filter((row) => !materialItemsBlocker((items.get(row.invoiceNumber) ?? []).map((line) => ({
          itemNumber: String(line.BillingDocumentItem), productId: String(line.Material ?? ''), rawData: line,
        })), materialState));
        cache = { rows, at: Date.now() };
        return rows;
      })().finally(() => { inFlight = null; });
    }
    await inFlight;
  }
  return { since: OPEN_INVOICES_SINCE, checkedAt: new Date(cache!.at).toISOString(), invoices: cache!.rows };
}

/**
 * One customer's overdue invoices read fresh, for a reminder statement. Stricter than the display list: the billing
 * header must agree that it is this customer's ordinary INR invoice that is still not fully paid.
 */
export async function readCustomerOverdue(customerNumber: string): Promise<{ invoices: OpenInvoice[]; unmatched: number }> {
  const today = todayInIndia();
  const lines: ODataRecord[] = [];
  await readOpenLines(new SapODataClient(), OPEN_INVOICES_SINCE, addDays(today, 366), lines, ` and Customer eq '${escapeODataString(customerNumber)}'`);
  const mine = lines.filter((line) => text(line.Customer) === customerNumber);
  const all = buildOpenInvoices(mine, today);
  const unmatched = round2(mine.filter((line) => text(line.DebitCreditCode) === 'H' && !text(line.InvoiceReference))
    .reduce((sum, line) => sum + money(line.AmountInCompanyCodeCurrency), 0));
  const due = all.filter((row) => row.invoiceNumber && row.dueDate !== null && row.dueDate <= today && row.invoiceDate !== null);
  const numbers = due.map((row) => row.invoiceNumber);
  const [headers, items, materialState] = await Promise.all([readSapHeaders(numbers), readSapItems(numbers), readMaterialState()]);
  const invoices = due.filter((row) => {
    const raw = headers.get(row.invoiceNumber);
    if (!raw || text(raw.BillingDocumentType) !== 'F2' || text(raw.SoldToParty) !== customerNumber || text(raw.TransactionCurrency) !== 'INR') return false;
    const header = toHeader(raw);
    if (headerStop(header) || (header.clearing !== 'A' && header.clearing !== 'B')) return false;
    // More owed than billed, or "partly paid" with nothing received: the figures cannot be trusted.
    if (row.amount > header.gross + 1 || (header.clearing === 'B' && row.amount >= header.gross - 0.5)) return false;
    return !materialItemsBlocker((items.get(row.invoiceNumber) ?? []).map((line) => ({
      itemNumber: String(line.BillingDocumentItem), productId: String(line.Material ?? ''), rawData: line,
    })), materialState);
  });
  return { invoices, unmatched };
}
