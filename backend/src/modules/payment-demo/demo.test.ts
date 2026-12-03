import assert from 'node:assert/strict';
import test from 'node:test';
import { DEMO_INTERVAL_MS, judge, parseDemoState, type DemoAccounting, type DemoHeader, type DemoState } from './domain.js';
import { guardedReader } from './guarded-reader.js';
import { accountingFrom, type DemoSap } from './sap.js';
import { createDemoService, type DemoSender, type DemoStore } from './service.js';

const header = (over: Partial<DemoHeader> = {}): DemoHeader => ({
  billingDocument: '26ST000046', billingDocumentDate: '2026-12-02', gross: 88500, currency: 'INR', clearing: 'A', cancelled: false,
  soldToParty: '530234', payerParty: '530234', companyCode: '1000', fiscalYear: '2026', accountingDocument: '9400000125', ...over,
});
const books = (over: Partial<Extract<DemoAccounting, { ok: true }>> = {}): DemoAccounting =>
  ({ ok: true, hasEntry: true, openAmount: 88500, dueDate: '2026-12-02', unlinkedCredit: 0, ...over });

test('cancelled and fully paid invoices never get a reminder', () => {
  const cancelled = judge(header({ cancelled: true, clearing: '' }), books({ openAmount: 0 }));
  assert.equal(cancelled.action, 'stop');
  assert.equal(cancelled.payment, 'cancelled');
  assert.equal(judge(header({ clearing: 'C' }), books({ openAmount: 0 })).action, 'stop');
});

test('unpaid reminds in full, partly paid reminds only the balance', () => {
  const full = judge(header(), books());
  assert.deepEqual([full.action, full.action === 'send' && full.amount], ['send', 88500]);
  const part = judge(header({ clearing: 'B' }), books({ openAmount: 38500 }));
  assert.deepEqual([part.action, part.payment, part.action === 'send' && part.amount], ['send', 'partly_paid', 38500]);
});

test('anything unclear holds the message instead of guessing', () => {
  assert.equal(judge(null, books()).action, 'wait');
  assert.equal(judge(header(), { ok: false, reason: 'timeout' }).action, 'wait');
  assert.equal(judge(header(), books({ hasEntry: false })).action, 'wait');
  assert.equal(judge(header({ clearing: '' }), books()).action, 'wait');
  assert.equal(judge(header({ clearing: 'B' }), books()).action, 'wait');
  assert.equal(judge(header(), books({ openAmount: 99999 })).action, 'wait');
  assert.equal(judge(header(), books({ unlinkedCredit: 5000 }), 0).action, 'wait');
  // Unlinked money that was already there when reminders were switched on does not block them.
  assert.equal(judge(header(), books({ unlinkedCredit: 5000 }), 5000).action, 'send');
});

test('balance counts only open lines that belong to the invoice', () => {
  const line = (over: Record<string, unknown>) => ({ Customer: '530234', CompanyCode: '1000', FiscalYear: '2026', AccountingDocument: '9400000125', AmountInCompanyCodeCurrency: '88500', DebitCreditCode: 'S', ClearingAccountingDocument: '', NetDueDate: '/Date(1796169600000)/', ...over });
  const payment = (over: Record<string, unknown>) => line({ AccountingDocument: '1400000001', DebitCreditCode: 'H', AmountInCompanyCodeCurrency: '-50000', InvoiceReference: '9400000125', InvoiceReferenceFiscalYear: '2026', ...over });
  const result = accountingFrom(header(), [line({})], [payment({}), payment({ Customer: '999999' }), payment({ ClearingAccountingDocument: 'X' })],
    [payment({ InvoiceReference: '', AmountInCompanyCodeCurrency: '-700' }), payment({})]);
  assert.ok(result.ok);
  assert.equal(result.openAmount, 38500);
  assert.equal(result.unlinkedCredit, 700);
  assert.equal(accountingFrom(header(), [line({ Customer: '999999' })], [], []).ok, false);
});

function world(options: { header?: DemoHeader; accounting?: DemoAccounting; problems?: string[]; ok?: boolean; phones?: string[] } = {}) {
  const sap = { header: options.header ?? header(), accounting: options.accounting ?? books(), phones: options.phones ?? ['919000000001'] };
  let clock = Date.parse('2026-12-03T06:00:00Z');
  let state: DemoState = {};
  const sent: { to: string; amount: string }[] = [];
  const store: DemoStore = {
    read: async () => parseDemoState(structuredClone(state)),
    update: async (change) => { state = parseDemoState(structuredClone(change(parseDemoState(structuredClone(state))))); return parseDemoState(structuredClone(state)); },
  };
  const reader: DemoSap = {
    headers: async () => new Map([[sap.header.billingDocument, sap.header]]),
    customer: async () => ({ name: 'Thangam Traders', phones: sap.phones }),
    accounting: async () => sap.accounting,
  };
  const send: DemoSender = async (input, beforeSend) => {
    await beforeSend();
    sent.push({ to: input.recipient, amount: input.outstandingAmount });
    return { ok: options.ok ?? true, statusCode: options.ok === false ? 400 : 200, body: {}, ambiguous: false };
  };
  const problems = options.problems ?? [];
  const service = createDemoService({ problems: () => problems, invoices: ['26ST000046'], recipients: ['919000000001', '919000000002'], teamName: 'Team', sap: () => reader, store, send, now: () => clock });
  const pass = async (ms: number) => { clock += ms; await service.tick(); };
  return { service, sap, sent, pass, problems, run: () => state['26ST000046']! };
}

test('switching on sends at once, then every 15 minutes with no upper limit', async () => {
  const w = world();
  await w.service.enable('26ST000046', undefined);
  assert.equal(w.sent.length, 1);
  await w.pass(DEMO_INTERVAL_MS - 1000);
  assert.equal(w.sent.length, 1);
  await w.pass(1000);
  assert.equal(w.sent.length, 2);
  for (let i = 0; i < 20; i++) await w.pass(DEMO_INTERVAL_MS);
  assert.equal(w.sent.length, 22);
  assert.equal(w.run().enabled, true);
});

test('two runs at the same moment send one message', async () => {
  const w = world();
  await w.service.enable('26ST000046', undefined);
  await w.pass(DEMO_INTERVAL_MS);
  await Promise.all([w.service.tick(), w.service.tick()]);
  assert.equal(w.sent.length, 2);
});

test('a manual stop ends the messages', async () => {
  const w = world();
  await w.service.enable('26ST000046', undefined);
  assert.deepEqual(await w.service.stop(['26ST000046'], { id: 'x', username: 'admin' }), ['26ST000046']);
  await w.pass(DEMO_INTERVAL_MS * 3);
  assert.equal(w.sent.length, 1);
  assert.equal(w.run().stopped?.reason, 'manual');
});

test('payment in SAP stops the messages within a minute, without waiting for the next one', async () => {
  const w = world();
  await w.service.enable('26ST000046', undefined);
  w.sap.header = header({ clearing: 'C' });
  await w.pass(61_000);
  assert.equal(w.run().stopped?.reason, 'paid');
  await w.pass(DEMO_INTERVAL_MS);
  assert.equal(w.sent.length, 1);
});

test('a part payment keeps the reminders on and lowers the amount', async () => {
  const w = world();
  await w.service.enable('26ST000046', undefined);
  w.sap.header = header({ clearing: 'B' });
  w.sap.accounting = books({ openAmount: 38500 });
  await w.pass(DEMO_INTERVAL_MS);
  assert.deepEqual(w.sent.map((m) => m.amount), ['88,500.00', '38,500.00']);
  assert.equal(w.run().enabled, true);
});

test('an SAP problem holds one message and the next one goes out afterwards', async () => {
  const w = world();
  await w.service.enable('26ST000046', undefined);
  w.sap.accounting = { ok: false, reason: 'timeout' };
  await w.pass(DEMO_INTERVAL_MS);
  assert.equal(w.sent.length, 1);
  assert.equal(w.run().enabled, true);
  w.sap.accounting = books();
  await w.pass(DEMO_INTERVAL_MS);
  assert.equal(w.sent.length, 2);
});

test('a different customer under the same invoice number never gets a message', async () => {
  const w = world();
  await w.service.enable('26ST000046', undefined);
  w.sap.header = header({ soldToParty: '510154', clearing: 'C' });
  await w.pass(DEMO_INTERVAL_MS);
  assert.equal(w.sent.length, 1);
  assert.equal(w.run().enabled, true);
});

test('only the test invoices, and only when the server is ready', async () => {
  const w = world();
  await assert.rejects(w.service.enable('26ST000001', undefined), /test cases/);
  w.problems.push('WhatsApp reminder sending is off on the server.');
  await assert.rejects(w.service.enable('26ST000046', undefined), /sending is off/);
  assert.equal(w.sent.length, 0);
  const paid = world({ header: header({ clearing: 'C' }) });
  await assert.rejects(paid.service.enable('26ST000046', undefined), /Fully paid/);
});

test('a refused message is recorded and tried again after 15 minutes, not sooner', async () => {
  const w = world({ ok: false });
  await w.service.enable('26ST000046', undefined);
  await w.pass(60_000);
  assert.equal(w.sent.length, 1);
  assert.equal(w.run().sentCount, 0);
  assert.equal(w.run().log.at(-1)?.kind, 'failed');
});

test('a wrong SAP password is tried once and then never again', async () => {
  let calls = 0;
  const reader = guardedReader('test login', () => ({ collection: async () => { calls += 1; throw new Error('SAP read request failed with HTTP 401: Unauthorized'); } }));
  const attempts = await Promise.allSettled([1, 2, 3, 4, 5].map(() => reader().collection('S', 'E')));
  assert.equal(attempts.filter((a) => a.status === 'rejected').length, 5);
  await assert.rejects(reader().collection('S', 'E'), /401/);
  assert.equal(calls, 1);
});

test('the message goes to the number saved in test SAP, and only if it is a team number', async () => {
  const outsider = world({ phones: ['919999999999'] });
  await assert.rejects(outsider.service.enable('26ST000046', undefined), /not a team number/);
  await assert.rejects(world({ phones: [] }).service.enable('26ST000046', undefined), /no phone number/);
  assert.equal(outsider.sent.length, 0);

  const w = world({ phones: ['919999999999', '919000000002'] });
  await w.service.enable('26ST000046', undefined);
  w.sap.phones = ['919000000001'];
  await w.pass(DEMO_INTERVAL_MS);
  w.sap.phones = ['919999999999'];
  await w.pass(DEMO_INTERVAL_MS);
  assert.deepEqual(w.sent.map((m) => m.to), ['919000000002', '919000000001']);
  assert.equal(w.run().enabled, true);
  assert.equal(w.run().log.at(-1)?.kind, 'held');
});
