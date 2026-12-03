// Read-only access to the SAP TEST system for the demo screen. GET requests only.
import { escapeODataString, type ODataRecord, type SapODataClient } from '../invoice-delivery/sap-client.js';
import type { DemoAccounting, DemoHeader } from './domain.js';

const BILLING = 'API_BILLING_DOCUMENT_SRV';
const PARTNER = 'API_BUSINESS_PARTNER';
const ACCOUNTING = 'API_OPLACCTGDOCITEMCUBE_SRV';
const ITEMS = 'A_OperationalAcctgDocItemCube';
const CUSTOMER_FRESH_MS = 60_000;

type Reader = Pick<SapODataClient, 'collection'>;

export type DemoCustomer = { name: string; phones: string[] };

export type DemoSap = {
  headers(invoices: string[]): Promise<Map<string, DemoHeader>>;
  customer(customerNumber: string): Promise<DemoCustomer>;
  accounting(header: DemoHeader): Promise<DemoAccounting>;
};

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

export function createDemoSap(billing: () => Reader, accounting: () => Reader): DemoSap {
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

    async customer(customerNumber) {
      const known = customers.get(customerNumber);
      if (known && Date.now() - known.at < CUSTOMER_FRESH_MS) return known.value;
      const client = billing();
      const [partner] = await client.collection(PARTNER, 'A_BusinessPartner', { filter: `BusinessPartner eq ${quote(customerNumber)}`, top: 1 });
      const addresses = await client.collection(PARTNER, 'A_BusinessPartnerAddress', { filter: `BusinessPartner eq ${quote(customerNumber)}` });
      const rows = addresses.length
        ? await client.collection(PARTNER, 'A_AddressPhoneNumber', { filter: addresses.map((row) => `AddressID eq ${quote(text(row.AddressID))}`).join(' or ') })
        : [];
      const phones = rows.map((row) => text(row.InternationalPhoneNumber || row.PhoneNumber).replace(/\D/g, ''))
        .filter(Boolean).map((digits) => (digits.length === 10 ? `91${digits}` : digits));
      const found = {
        name: text(partner?.BusinessPartnerFullName) || text(partner?.OrganizationBPName1) || customerNumber,
        phones: [...new Set(phones)],
      };
      if (partner) customers.set(customerNumber, { at: Date.now(), value: found });
      return found;
    },

    async accounting(header) {
      if (!header.accountingDocument || !header.companyCode || !header.fiscalYear) {
        return { ok: true, hasEntry: false, openAmount: 0, dueDate: null, unlinkedCredit: 0 };
      }
      try {
        const client = accounting();
        const lines = (filter: string) => client.collection(ACCOUNTING, ITEMS, { filter: `FinancialAccountType eq 'D' and ${filter}` });
        const [own, references, credits] = await Promise.all([
          lines(`CompanyCode eq ${quote(header.companyCode)} and AccountingDocument eq ${quote(header.accountingDocument)} and FiscalYear eq ${quote(header.fiscalYear)}`),
          lines(`InvoiceReference eq ${quote(header.accountingDocument)}`),
          lines(`Customer eq ${quote(header.payerParty)} and CompanyCode eq ${quote(header.companyCode)} and DebitCreditCode eq 'H' and ClearingAccountingDocument eq ''`),
        ]);
        return accountingFrom(header, own, references, credits);
      } catch (error) {
        return { ok: false, reason: error instanceof Error ? error.message : 'unknown SAP error' };
      }
    },
  };
}
