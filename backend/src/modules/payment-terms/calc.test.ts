import assert from 'node:assert/strict';
import test from 'node:test';
import { assess, daysBetween, type LedgerInvoice, type TermsRule } from './calc.js';
import { assembleLedger } from './ledger.js';
import { rowsToRules } from './rules.js';

const rule: TermsRule = { discountPercent: 2, interestPercent: 18, graceDays: 0 };
const invoice = (over: Partial<LedgerInvoice> = {}): LedgerInvoice => ({
  invoiceNumber: 'INV1', customerNumber: '510001', customerName: 'Test Traders', invoiceDate: '2026-12-01', dueDate: '2026-12-08',
  invoiceAmount: 100_000, outstanding: 0, payments: [], settledOtherWay: false, review: null, paymentTerms: 'Z002', ...over,
});

test('paid in full on the due date or before: 2% credit note, no interest', () => {
  for (const date of ['2026-12-06', '2026-12-08']) {
    const row = assess(invoice({ payments: [{ date, amount: 100_000 }] }), rule, '2026-12-20');
    assert.equal(row.status, 'paid_on_time');
    assert.equal(row.discount!.amount, 2000);
    assert.equal(row.interest!.charged, 0);
  }
});

test('paid in full 10 days late: 493.15 debit note and no discount', () => {
  const row = assess(invoice({ payments: [{ date: '2026-12-18', amount: 100_000 }] }), rule, '2026-12-20');
  assert.equal(row.status, 'paid_late');
  assert.equal(row.lateDays, 10);
  assert.equal(row.discount!.amount, 0);
  assert.equal(row.interest!.charged, 493.15);
  assert.match(row.interest!.chargedWorking, /₹1,00,000 × 18% × 10 days ÷ 365/);
});

test('split payment: the on-time part earns the discount, only the late part earns interest', () => {
  const row = assess(invoice({ payments: [{ date: '2026-12-06', amount: 60_000 }, { date: '2026-12-18', amount: 40_000 }] }), rule, '2026-12-20');
  assert.equal(row.discount!.amount, 1200);
  assert.equal(row.interest!.charged, 197.26);
  assert.equal(row.status, 'paid_late');
});

test('a grace period takes days off the interest, and no interest inside it', () => {
  const grace = { ...rule, graceDays: 2 };
  assert.equal(assess(invoice({ payments: [{ date: '2026-12-10', amount: 100_000 }] }), grace, '2026-12-20').interest!.charged, 0);
  assert.equal(assess(invoice({ payments: [{ date: '2026-12-18', amount: 100_000 }] }), grace, '2026-12-20').interest!.charged, round(100_000 * 18 * 8 / 100 / 365));
});
const round = (value: number) => Math.round(value * 100) / 100;

test('unpaid past the due date shows an estimate; not yet due shows what could still be earned', () => {
  const overdue = assess(invoice({ outstanding: 100_000 }), rule, '2026-12-18');
  assert.equal(overdue.status, 'overdue');
  assert.equal(overdue.daysOverdue, 10);
  assert.equal(overdue.interest!.estimate, 493.15);
  assert.equal(overdue.interest!.charged, 0);
  const notDue = assess(invoice({ outstanding: 100_000 }), rule, '2026-12-05');
  assert.equal(notDue.status, 'not_due');
  assert.equal(notDue.discount!.stillPossible, 2000);
  assert.equal(notDue.interest!.estimate, 0);
});

test('a customer with no rule gets the timing but no amounts', () => {
  const row = assess(invoice({ payments: [{ date: '2026-12-18', amount: 100_000 }] }), null, '2026-12-20');
  assert.equal(row.discountSet, false);
  assert.equal(row.interestSet, false);
  assert.equal(row.discount, null);
  assert.equal(row.interest, null);
  assert.equal(row.status, 'paid_late');
  assert.equal(row.lateDays, 10);
});

test('an invoice settled without a payment gets no amounts, and a part payment is shown as part paid', () => {
  assert.equal(assess(invoice({ settledOtherWay: true }), rule, '2026-12-20').discount, null);
  const part = assess(invoice({ outstanding: 40_000, payments: [{ date: '2026-12-06', amount: 60_000 }] }), rule, '2026-12-20');
  assert.equal(part.status, 'part_paid');
  assert.equal(part.discount!.amount, 1200);
  assert.equal(part.interest!.estimate, round(40_000 * 18 * 12 / 100 / 365));
});

test('a rule of zero charges nothing', () => {
  const row = assess(invoice({ payments: [{ date: '2026-12-18', amount: 100_000 }] }), { discountPercent: 0, interestPercent: 0, graceDays: 0 }, '2026-12-20');
  assert.equal(row.discount!.amount, 0);
  assert.equal(row.interest!.charged, 0);
});

test('days between dates', () => assert.equal(daysBetween('2026-12-08', '2026-12-18'), 10));

const sapDate = (day: string) => `/Date(${Date.parse(`${day}T00:00:00Z`)})/`;
const headers = [{ number: 'A', customer: '1', invoiceDate: '2026-12-01', gross: 1000 }, { number: 'B', customer: '1', invoiceDate: '2026-12-01', gross: 1000 }, { number: 'C', customer: '2', invoiceDate: '2026-12-01', gross: 1000 }];
const invLine = (bill: string, doc: string, customer: string, over: Record<string, unknown> = {}) => ({
  CompanyCode: '1000', FiscalYear: '2026', AccountingDocument: doc, Customer: customer, CustomerName: `Cust ${customer}`, BillingDocument: bill,
  AmountInCompanyCodeCurrency: '1000.00', NetDueDate: sapDate('2026-12-08'), DocumentDate: sapDate('2026-12-01'), PostingDate: sapDate('2026-12-01'),
  PaymentTerms: 'Z002', ClearingDate: null, ClearingAccountingDocument: '', ...over,
});
const payLine = (doc: string, customer: string, over: Record<string, unknown> = {}) => ({
  CompanyCode: '1000', FiscalYear: '2026', AccountingDocument: doc, Customer: customer, AmountInCompanyCodeCurrency: '-1000.00', PostingDate: sapDate('2026-12-05'),
  ClearingDate: null, ClearingAccountingDocument: '', InvoiceReference: '', InvoiceReferenceFiscalYear: '', ...over,
});

test('reading SAP lines: a cleared invoice takes its date from the clearing date, a part payment from its own line', () => {
  const rows = assembleLedger(
    [
      invLine('A', '9001', '1', { ClearingDate: sapDate('2026-12-09'), ClearingAccountingDocument: '1400' }),
      invLine('B', '9002', '1', {}),
      invLine('X', '9003', '1', {}), // not an ordinary invoice (no header): ignored
    ],
    [
      payLine('1400', '1', { ClearingAccountingDocument: '1400', PostingDate: sapDate('2026-12-09') }),
      payLine('1500', '1', { InvoiceReference: '9002', AmountInCompanyCodeCurrency: '-400.00' }),
    ],
    headers,
  );
  const a = rows.find((row) => row.invoiceNumber === 'A')!;
  assert.deepEqual(a.payments, [{ date: '2026-12-09', amount: 1000 }]);
  assert.equal(a.outstanding, 0);
  const b = rows.find((row) => row.invoiceNumber === 'B')!;
  assert.deepEqual(b.payments, [{ date: '2026-12-05', amount: 400 }]);
  assert.equal(b.outstanding, 600);
  assert.equal(rows.length, 2);
});

test('reading SAP lines: cleared with no payment document is settled another way; unmatched money is flagged', () => {
  const rows = assembleLedger(
    [invLine('C', '9100', '2', { ClearingDate: sapDate('2026-12-09'), ClearingAccountingDocument: '1999' }), invLine('A', '9001', '1')],
    [payLine('1700', '1')],
    headers,
  );
  const c = rows.find((row) => row.invoiceNumber === 'C')!;
  assert.equal(c.settledOtherWay, true);
  assert.match(c.review!, /credit note/);
  const a = rows.find((row) => row.invoiceNumber === 'A')!;
  assert.match(a.review!, /₹1,000 received from this customer is not yet matched/);
});

test('discount and interest are separate: only the one that is set shows an amount', () => {
  const paidLate = invoice({ payments: [{ date: '2026-12-18', amount: 100_000 }] });
  const discountOnly = assess(paidLate, { discountPercent: 2, interestPercent: null, graceDays: null }, '2026-12-20');
  assert.equal(discountOnly.discountSet, true);
  assert.equal(discountOnly.interestSet, false);
  assert.equal(discountOnly.interest, null);
  const interestOnly = assess(paidLate, { discountPercent: null, interestPercent: 18, graceDays: 0 }, '2026-12-20');
  assert.equal(interestOnly.discount, null);
  assert.equal(interestOnly.interest!.charged, 493.15);
});

test('stored rows become rules; a customer with neither setting is left out, and interest keeps its grace days', () => {
  assert.deepEqual(rowsToRules([]), {});
  const rules = rowsToRules([
    { sap_customer_number: '1', discount_percent: '2.00', interest_percent: null, interest_grace_days: null },
    { sap_customer_number: '2', discount_percent: null, interest_percent: 18, interest_grace_days: 3 },
    { sap_customer_number: '3', discount_percent: null, interest_percent: null, interest_grace_days: null },
  ]);
  assert.deepEqual(rules, { '1': { discountPercent: 2, interestPercent: null, graceDays: null }, '2': { discountPercent: null, interestPercent: 18, graceDays: 3 } });
});
