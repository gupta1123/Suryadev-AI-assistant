import assert from 'node:assert/strict';
import { it } from 'node:test';
import { buildOpenInvoices } from './sap-open-invoices.js';

const day = (iso: string) => `/Date(${Date.parse(`${iso}T00:00:00Z`)})/`;
const invoice = (doc: string, billing: string, amount: number, due: string, customer = '510220') => ({
  CompanyCode: '1000', FiscalYear: '2026', AccountingDocument: doc, AccountingDocumentType: 'RV', DebitCreditCode: 'S',
  Customer: customer, CustomerName: `Customer ${customer}`, BillingDocument: billing, InvoiceReference: '', AmountInCompanyCodeCurrency: String(amount),
  NetDueDate: day(due), DocumentDate: day('2026-11-20'), PostingDate: day('2026-11-20'),
});

it('lists a fully unpaid invoice with its days late', () => {
  const [row] = buildOpenInvoices([invoice('9400000001', '26ST000001', 1000, '2026-12-05')], '2026-12-09');
  assert.equal(row?.invoiceNumber, '26ST000001');
  assert.equal(row?.amount, 1000);
  assert.equal(row?.status, 'not_paid');
  assert.equal(row?.daysLate, 4);
  assert.equal(row?.dueDate, '2026-12-05');
});

it('treats an open part payment that points at the invoice as partly paid', () => {
  const payment = { CompanyCode: '1000', FiscalYear: '2026', AccountingDocument: '1400000009', AccountingDocumentType: 'DZ', DebitCreditCode: 'H',
    Customer: '510220', InvoiceReference: '9400000001', InvoiceReferenceFiscalYear: '2026', AmountInCompanyCodeCurrency: '-400' };
  const [row] = buildOpenInvoices([invoice('9400000001', '26ST000001', 1000, '2026-12-05'), payment], '2026-12-09');
  assert.equal(row?.amount, 600);
  assert.equal(row?.invoiceAmount, 1000);
  assert.equal(row?.status, 'partly_paid');
});

it('drops an invoice that a linked payment fully covers', () => {
  const payment = { CompanyCode: '1000', FiscalYear: '2026', AccountingDocument: '1400000009', AccountingDocumentType: 'DZ', DebitCreditCode: 'H',
    Customer: '510220', InvoiceReference: '9400000001', InvoiceReferenceFiscalYear: '2026', AmountInCompanyCodeCurrency: '-1000' };
  assert.deepEqual(buildOpenInvoices([invoice('9400000001', '26ST000001', 1000, '2026-12-05'), payment], '2026-12-09'), []);
});

it('shows a customer\'s unmatched payment and net balance, and is not due yet when due is in the future', () => {
  const unmatched = { CompanyCode: '1000', FiscalYear: '2026', AccountingDocument: '1400000010', AccountingDocumentType: 'DZ', DebitCreditCode: 'H',
    Customer: '510220', InvoiceReference: '', AmountInCompanyCodeCurrency: '-250' };
  const [row] = buildOpenInvoices([invoice('9400000001', '26ST000001', 1000, '2026-12-20'), unmatched], '2026-12-09');
  assert.equal(row?.customerUnmatched, 250);
  assert.equal(row?.customerNet, 750);
  assert.equal(row?.daysLate, 0);
});

it('ignores lines that are not billing invoices', () => {
  const opening = { ...invoice('1', 'X', 500, '2026-12-05'), AccountingDocumentType: 'UE', BillingDocument: '' };
  assert.deepEqual(buildOpenInvoices([opening], '2026-12-09'), []);
});
