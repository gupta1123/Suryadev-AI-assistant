// Reads, from SAP's customer accounts, every ordinary invoice in a period and the customer payments made against it.
// Read-only: three date-range reads, nothing is written to SAP or anywhere else.
import { SapODataClient, type ODataRecord } from '../invoice-delivery/sap-client.js';
import { sapDay } from '../payment-demo/sap.js';
import type { LedgerInvoice, Payment } from './calc.js';

const ACCOUNTING = 'API_OPLACCTGDOCITEMCUBE_SRV';
const ITEMS = 'A_OperationalAcctgDocItemCube';
const BILLING = 'API_BILLING_DOCUMENT_SRV';
/** SAP gives at most this many rows per request and may drop the rest without saying so. */
const SAP_ROW_LIMIT = 5000;

const text = (value: unknown) => (value == null ? '' : String(value).trim());
const money = (value: unknown) => Math.abs(Number(value ?? 0));
const round2 = (value: number) => Math.round(value * 100) / 100;

const INVOICE_FIELDS = ['CompanyCode', 'FiscalYear', 'AccountingDocument', 'Customer', 'CustomerName', 'BillingDocument', 'AmountInCompanyCodeCurrency',
  'NetDueDate', 'DocumentDate', 'PostingDate', 'PaymentTerms', 'ClearingDate', 'ClearingAccountingDocument'];
const PAYMENT_FIELDS = ['CompanyCode', 'FiscalYear', 'AccountingDocument', 'Customer', 'AmountInCompanyCodeCurrency', 'PostingDate',
  'ClearingDate', 'ClearingAccountingDocument', 'InvoiceReference', 'InvoiceReferenceFiscalYear'];

function addDays(day: string, count: number): string {
  return new Date(Date.parse(`${day}T00:00:00Z`) + count * 86_400_000).toISOString().slice(0, 10);
}

type Reader = Pick<SapODataClient, 'collection'>;

/** Reads every matching line in the date range. A range that fills SAP's row limit is split until nothing is cut off. */
export async function readLines(client: Reader, base: string, select: string[], from: string, to: string, into: ODataRecord[] = []): Promise<ODataRecord[]> {
  const filter = `${base} and PostingDate ge datetime'${from}T00:00:00' and PostingDate lt datetime'${to}T00:00:00'`;
  const rows = await client.collection(ACCOUNTING, ITEMS, { filter, select, top: SAP_ROW_LIMIT });
  const span = Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86_400_000);
  if (rows.length >= SAP_ROW_LIMIT && span > 1) {
    const middle = addDays(from, Math.floor(span / 2));
    await readLines(client, base, select, from, middle, into);
    await readLines(client, base, select, middle, to, into);
    return into;
  }
  if (rows.length >= SAP_ROW_LIMIT) throw new Error('SAP returned too many accounting lines for one day to read them all');
  into.push(...rows);
  return into;
}

export type SapHeaderLite = { number: string; customer: string; invoiceDate: string | null; gross: number };

/** The invoices SAP lists as ordinary, not cancelled, rupee invoices created since a day. */
export async function readInvoiceHeaders(client: Reader, since: string): Promise<SapHeaderLite[]> {
  const rows = await client.collection(BILLING, 'A_BillingDocument', {
    filter: `BillingDocumentType eq 'F2' and CreationDate ge datetime'${since}T00:00:00'`,
    select: ['BillingDocument', 'SoldToParty', 'PayerParty', 'TransactionCurrency', 'TotalGrossAmount', 'BillingDocumentIsCancelled', 'BillingDocumentDate'],
  });
  return rows.flatMap((row) => {
    const cancelled = row.BillingDocumentIsCancelled === true || text(row.BillingDocumentIsCancelled) === 'true';
    if (cancelled || (text(row.TransactionCurrency) || 'INR') !== 'INR') return [];
    return [{ number: text(row.BillingDocument), customer: text(row.PayerParty) || text(row.SoldToParty), invoiceDate: sapDay(row.BillingDocumentDate), gross: Number(row.TotalGrossAmount ?? 0) }];
  });
}

/** Works out each invoice's payments from the raw SAP lines. Pure, so it can be tested. */
export function assembleLedger(invoiceLines: ODataRecord[], paymentLines: ODataRecord[], headers: SapHeaderLite[]): LedgerInvoice[] {
  const ordinary = new Set(headers.map((header) => header.number));
  const docKey = (company: unknown, year: unknown, document: unknown) => `${text(company)}|${text(year)}|${text(document)}`;

  // Customer payments pointing at an invoice, and which documents cleared things for which customer.
  const byInvoice = new Map<string, ODataRecord[]>();
  const clearedBy = new Set<string>();
  const unmatched = new Map<string, number>();
  for (const line of paymentLines) {
    const reference = text(line.InvoiceReference);
    if (text(line.ClearingAccountingDocument)) clearedBy.add(`${text(line.Customer)}|${text(line.ClearingAccountingDocument)}`);
    if (reference) {
      const year = text(line.InvoiceReferenceFiscalYear);
      const key = docKey(line.CompanyCode, year && year !== '0000' ? year : line.FiscalYear, reference);
      byInvoice.set(key, [...(byInvoice.get(key) ?? []), line]);
    } else if (!text(line.ClearingAccountingDocument)) {
      unmatched.set(text(line.Customer), (unmatched.get(text(line.Customer)) ?? 0) + money(line.AmountInCompanyCodeCurrency));
    }
  }

  const grouped = new Map<string, ODataRecord[]>();
  for (const line of invoiceLines) {
    if (!ordinary.has(text(line.BillingDocument))) continue;
    const key = docKey(line.CompanyCode, line.FiscalYear, line.AccountingDocument);
    grouped.set(key, [...(grouped.get(key) ?? []), line]);
  }

  const rows: LedgerInvoice[] = [];
  for (const [key, own] of grouped) {
    const first = own[0]!;
    const customer = text(first.Customer);
    const amount = round2(own.reduce((sum, line) => sum + money(line.AmountInCompanyCodeCurrency), 0));
    const due = own.map((line) => sapDay(line.NetDueDate)).filter((value): value is string => Boolean(value)).sort()[0] ?? null;
    const partials: Payment[] = (byInvoice.get(key) ?? []).map((line) => ({ date: sapDay(line.PostingDate) ?? '', amount: round2(money(line.AmountInCompanyCodeCurrency)) }))
      .filter((payment) => payment.date && payment.amount > 0);
    const partialSum = round2(partials.reduce((sum, payment) => sum + payment.amount, 0));
    const cleared = own.every((line) => text(line.ClearingAccountingDocument));
    let outstanding = 0, settledOtherWay = false;
    let review: string | null = null;
    const payments = [...partials];
    if (cleared) {
      const remainder = round2(amount - partialSum);
      const clearingDoc = text(first.ClearingAccountingDocument);
      if (remainder > 0.5) {
        if (clearedBy.has(`${customer}|${clearingDoc}`)) {
          const when = sapDay(first.ClearingDate);
          if (when) payments.push({ date: when, amount: remainder });
          else review = 'SAP shows no clearing date for the final payment';
        } else {
          settledOtherWay = true;
          review = 'Cleared in SAP without a customer payment, for example by a credit note or a cancellation';
        }
      } else if (remainder < -0.5) review = 'The payments recorded in SAP add up to more than the invoice';
    } else {
      outstanding = Math.max(0, round2(amount - partialSum));
      const waiting = unmatched.get(customer) ?? 0;
      if (outstanding > 0.5 && waiting > 0.5) {
        review = `₹${new Intl.NumberFormat('en-IN', { maximumFractionDigits: 2 }).format(round2(waiting))} received from this customer is not yet matched to an invoice, so this invoice may already be paid`;
      }
    }
    rows.push({
      invoiceNumber: text(first.BillingDocument), customerNumber: customer, customerName: text(first.CustomerName) || customer,
      invoiceDate: sapDay(first.DocumentDate) ?? sapDay(first.PostingDate), dueDate: due, invoiceAmount: amount, outstanding, payments,
      settledOtherWay, review, paymentTerms: text(first.PaymentTerms),
    });
  }
  return rows;
}

/** Every ordinary invoice posted since `since` with its payments. Reads SAP; slow, so callers cache it. */
export async function readLedger(since: string, today: string, client: Reader = new SapODataClient()): Promise<LedgerInvoice[]> {
  const tomorrow = addDays(today, 1);
  const [invoiceLines, paymentLines, headers] = await Promise.all([
    readLines(client, `FinancialAccountType eq 'D' and AccountingDocumentType eq 'RV' and DebitCreditCode eq 'S'`, INVOICE_FIELDS, since, tomorrow),
    readLines(client, `FinancialAccountType eq 'D' and AccountingDocumentType eq 'DZ' and DebitCreditCode eq 'H'`, PAYMENT_FIELDS, since, tomorrow),
    readInvoiceHeaders(client, since),
  ]);
  return assembleLedger(invoiceLines, paymentLines, headers);
}
