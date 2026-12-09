// Read-only access to the SAP TEST system for the demo screen. GET requests only.
import { escapeODataString, type ODataRecord, type SapODataClient } from '../invoice-delivery/sap-client.js';
import type { DemoAccounting, DemoHeader } from './domain.js';

const BILLING = 'API_BILLING_DOCUMENT_SRV';
const PARTNER = 'API_BUSINESS_PARTNER';
const ACCOUNTING = 'API_OPLACCTGDOCITEMCUBE_SRV';
const ITEMS = 'A_OperationalAcctgDocItemCube';
const CUSTOMER_FRESH_MS = 60_000;
const ACCOUNTING_CHUNK = 15;
const CUSTOMER_CHUNK = 20;
/** How many batches are read from SAP at the same time. */
const PARALLEL_READS = 5;

async function inBatches<T>(items: T[], size: number, work: (batch: T[]) => Promise<void>, parallel = PARALLEL_READS): Promise<void> {
  const batches: T[][] = [];
  for (let at = 0; at < items.length; at += size) batches.push(items.slice(at, at + size));
  let next = 0;
  await Promise.all(Array.from({ length: Math.min(parallel, batches.length) }, async () => {
    while (next < batches.length) await work(batches[next++]!);
  }));
}

type Reader = Pick<SapODataClient, 'collection'>;

export type DemoCustomer = { name: string; phones: string[] };

export type DemoSap = {
  headers(invoices: string[]): Promise<Map<string, DemoHeader>>;
  /** Every invoice created in SAP on or after `since` (yyyy-mm-dd), newest first. */
  recent(since: string): Promise<DemoHeader[]>;
  customer(customerNumber: string): Promise<DemoCustomer>;
  /** The same answer as `customer`, for many customers in a few SAP reads. */
  customersMany(customerNumbers: string[]): Promise<Map<string, DemoCustomer>>;
  accounting(header: DemoHeader): Promise<DemoAccounting>;
  /** The same answer as `accounting`, for many invoices in a few SAP reads. */
  accountingMany(headers: DemoHeader[]): Promise<Map<string, DemoAccounting>>;
};

/** Only ordinary invoices are offered for reminders; credit and debit memos and cancellation documents are not. */
export const DEMO_DOCUMENT_TYPE = 'F2';

const text = (value: unknown) => String(value ?? '').trim();
const quote = (value: string) => `'${escapeODataString(value)}'`;

export function sapDay(value: unknown): string | null {
  const match = /Date\((-?\d+)/.exec(text(value));
  if (match) return new Date(Number(match[1])).toISOString().slice(0, 10);
  return /^\d{4}-\d{2}-\d{2}/.test(text(value)) ? text(value).slice(0, 10) : null;
}

export function toHeader(row: ODataRecord): DemoHeader {
  return {
    billingDocument: text(row.BillingDocument),
    billingDocumentDate: sapDay(row.BillingDocumentDate) ?? '',
    gross: Number(row.TotalGrossAmount ?? Number(row.TotalNetAmount ?? 0) + Number(row.TotalTaxAmount ?? 0)),
    currency: text(row.TransactionCurrency) || 'INR',
    clearing: text(row.InvoiceClearingStatus),
    cancelled: row.BillingDocumentIsCancelled === true || text(row.BillingDocumentIsCancelled) === 'true',
    soldToParty: text(row.SoldToParty),
    payerParty: text(row.PayerParty) || text(row.SoldToParty),
    companyCode: text(row.CompanyCode),
    fiscalYear: text(row.FiscalYear),
    accountingDocument: text(row.AccountingDocument),
    paymentTerms: text(row.CustomerPaymentTerms),
    billingDocumentType: text(row.BillingDocumentType),
    creationDate: sapDay(row.CreationDate) ?? '',
  };
}

const signed = (line: ODataRecord) => {
  const amount = Math.abs(Number(line.AmountInCompanyCodeCurrency ?? 0));
  return text(line.DebitCreditCode) === 'S' ? amount : -amount;
};
const isOpen = (line: ODataRecord) => !text(line.ClearingAccountingDocument);

/**
 * Open amount of an invoice: its own customer lines plus every customer line that points at it,
 * counting only lines SAP has not cleared. This matched the client's figures on 15 of 15 invoices.
 */
export function accountingFrom(header: DemoHeader, own: ODataRecord[], references: ODataRecord[], credits: ODataRecord[]): DemoAccounting {
  const customers = new Set([header.payerParty, header.soldToParty]);
  const mine = own.filter((line) => customers.has(text(line.Customer)));
  if (own.length && !mine.length) return { ok: false, reason: 'the accounting entry belongs to a different customer' };
  const linked = references.filter((line) =>
    customers.has(text(line.Customer))
    && text(line.CompanyCode) === header.companyCode
    && [header.fiscalYear, '', '0000'].includes(text(line.InvoiceReferenceFiscalYear))
    && !(text(line.AccountingDocument) === header.accountingDocument && text(line.FiscalYear) === header.fiscalYear));
  const dueDates = mine.map((line) => sapDay(line.NetDueDate)).filter((value): value is string => Boolean(value)).sort();
  const unlinkedCredit = credits
    .filter((line) => !text(line.InvoiceReference) && isOpen(line) && text(line.DebitCreditCode) === 'H')
    .reduce((sum, line) => sum + Math.abs(Number(line.AmountInCompanyCodeCurrency ?? 0)), 0);
  return {
    ok: true,
    hasEntry: mine.length > 0,
    openAmount: [...mine, ...linked].filter(isOpen).reduce((sum, line) => sum + signed(line), 0),
    dueDate: dueDates[0] ?? null,
    unlinkedCredit,
  };
}

/** `parallel` is how many batches are read from SAP at the same time. */
export function createDemoSap(billing: () => Reader, accounting: () => Reader, parallel = PARALLEL_READS): DemoSap {
  // Kept briefly: reminders go to the number saved in SAP, so a change there has to be picked up.
  const customers = new Map<string, { at: number; value: DemoCustomer }>();
  return {
    async headers(invoices) {
      if (!invoices.length) return new Map();
      const rows = await billing().collection(BILLING, 'A_BillingDocument', {
        filter: invoices.map((invoice) => `BillingDocument eq ${quote(invoice)}`).join(' or '),
      });
      return new Map(rows.map((row) => [text(row.BillingDocument), toHeader(row)]));
    },

    async recent(since) {
      const rows = await billing().collection(BILLING, 'A_BillingDocument', {
        filter: `BillingDocumentType eq '${DEMO_DOCUMENT_TYPE}' and CreationDate ge datetime'${since}T00:00:00'`,
        orderBy: 'CreationDate desc,CreationTime desc,BillingDocument desc',
      });
      return rows.map(toHeader);
    },

    async customer(customerNumber) {
      return (await this.customersMany([customerNumber])).get(customerNumber) ?? { name: customerNumber, phones: [] };
    },

    async customersMany(customerNumbers) {
      const answers = new Map<string, DemoCustomer>();
      const unknown = [...new Set(customerNumbers)].filter((number) => {
        const known = customers.get(number);
        if (!known || Date.now() - known.at >= CUSTOMER_FRESH_MS) return true;
        answers.set(number, known.value);
        return false;
      });
      await inBatches(unknown, CUSTOMER_CHUNK, async (batch) => {
        const client = billing();
        const either = (field: string, values: string[]) => values.map((value) => `${field} eq ${quote(value)}`).join(' or ');
        const [partners, addresses] = await Promise.all([
          client.collection(PARTNER, 'A_BusinessPartner', { filter: either('BusinessPartner', batch) }),
          client.collection(PARTNER, 'A_BusinessPartnerAddress', { filter: either('BusinessPartner', batch) }),
        ]);
        const rows = addresses.length
          ? await client.collection(PARTNER, 'A_AddressPhoneNumber', { filter: either('AddressID', addresses.map((row) => text(row.AddressID))) })
          : [];
        for (const number of batch) {
          const partner = partners.find((row) => text(row.BusinessPartner) === number);
          const own = new Set(addresses.filter((row) => text(row.BusinessPartner) === number).map((row) => text(row.AddressID)));
          const phones = rows.filter((row) => own.has(text(row.AddressID)))
            .map((row) => text(row.InternationalPhoneNumber || row.PhoneNumber).replace(/\D/g, ''))
            .filter(Boolean).map((digits) => (digits.length === 10 ? `91${digits}` : digits));
          const found = {
            name: text(partner?.BusinessPartnerFullName) || text(partner?.OrganizationBPName1) || number,
            phones: [...new Set(phones)],
          };
          if (partner) customers.set(number, { at: Date.now(), value: found });
          answers.set(number, found);
        }
      });
      return answers;
    },

    async accounting(header) {
      return (await this.accountingMany([header])).get(header.billingDocument) ?? { ok: false, reason: 'not read' };
    },

    async accountingMany(headers) {
      const answers = new Map<string, DemoAccounting>();
      const readable = headers.filter((header) => {
        if (header.accountingDocument && header.companyCode && header.fiscalYear) return true;
        answers.set(header.billingDocument, { ok: true, hasEntry: false, openAmount: 0, dueDate: null, unlinkedCredit: 0 });
        return false;
      });
      // Batches keep each SAP request short; several run side by side so a long list still loads in time.
      await inBatches(readable, ACCOUNTING_CHUNK, async (chunk) => {
        try {
          const client = accounting();
          const lines = (filter: string) => client.collection(ACCOUNTING, ITEMS, { filter: `FinancialAccountType eq 'D' and (${filter})` });
          const customers = [...new Set(chunk.map((header) => header.payerParty))];
          const [own, references, credits] = await Promise.all([
            lines(chunk.map((header) => `(CompanyCode eq ${quote(header.companyCode)} and AccountingDocument eq ${quote(header.accountingDocument)} and FiscalYear eq ${quote(header.fiscalYear)})`).join(' or ')),
            lines(chunk.map((header) => `InvoiceReference eq ${quote(header.accountingDocument)}`).join(' or ')),
            lines(`(${customers.map((customer) => `Customer eq ${quote(customer)}`).join(' or ')}) and DebitCreditCode eq 'H' and ClearingAccountingDocument eq ''`),
          ]);
          // SAP returns at most 5000 lines. A cut-off list would hide money already received.
          if (credits.length >= 5000) throw new Error('too many unmatched payments to read completely');
          for (const header of chunk) {
            answers.set(header.billingDocument, accountingFrom(
              header,
              own.filter((line) => text(line.AccountingDocument) === header.accountingDocument && text(line.FiscalYear) === header.fiscalYear && text(line.CompanyCode) === header.companyCode),
              references.filter((line) => text(line.InvoiceReference) === header.accountingDocument),
              credits.filter((line) => text(line.Customer) === header.payerParty && text(line.CompanyCode) === header.companyCode),
            ));
          }
        } catch (error) {
          const reason = error instanceof Error ? error.message : 'unknown SAP error';
          for (const header of chunk) answers.set(header.billingDocument, { ok: false, reason });
        }
      }, parallel);
      return answers;
    },
  };
}
