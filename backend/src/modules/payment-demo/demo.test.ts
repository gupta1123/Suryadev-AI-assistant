import assert from 'node:assert/strict';
import test from 'node:test';
import { DEMO_INTERVAL_MS, judge, parseDemoSettings, parseDemoState, type DemoAccounting, type DemoHeader, type DemoState } from './domain.js';
import { guardedReader } from './guarded-reader.js';
import { accountingFrom, type DemoSap } from './sap.js';
import { createDemoService, type DemoSender, type DemoStore } from './service.js';

const header = (over: Partial<DemoHeader> = {}): DemoHeader => ({
  billingDocument: '26ST000046', billingDocumentDate: '2026-12-02', gross: 88500, currency: 'INR', clearing: 'A', cancelled: false,
  soldToParty: '530234', payerParty: '530234', companyCode: '1000', fiscalYear: '2026', accountingDocument: '9400000125',
  billingDocumentType: 'F2', creationDate: '2026-12-02', paymentTerms: 'Z001', ...over,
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

function world(options: { header?: DemoHeader; accounting?: DemoAccounting; problems?: string[]; ok?: boolean; phones?: string[]; others?: DemoHeader[] } = {}) {
  const sap = { header: options.header ?? header(), accounting: options.accounting ?? books(), phones: options.phones ?? ['919000000001'], others: options.others ?? [], unposted: [] as string[] };
  let clock = Date.parse('2026-12-03T06:00:00Z');
  let state: DemoState = {};
  const sent: { to: string; amount: string }[] = [];
  const store: DemoStore = {
    read: async () => parseDemoState(structuredClone(state)),
    update: async (change) => { state = parseDemoState(structuredClone(change(parseDemoState(structuredClone(state))))); return parseDemoState(structuredClone(state)); },
  };
  const reader: DemoSap = {
    headers: async (ids) => new Map([sap.header, ...sap.others].filter((h) => ids.includes(h.billingDocument)).map((h) => [h.billingDocument, h])),
    recent: async (since) => [sap.header, ...sap.others].filter((h) => h.billingDocumentType === 'F2' && h.creationDate >= since)
      .sort((a, b) => b.creationDate.localeCompare(a.creationDate) || b.billingDocument.localeCompare(a.billingDocument)),
    accountingMany: async (list) => new Map(list.map((h) => [h.billingDocument, sap.unposted.includes(h.billingDocument) ? books({ hasEntry: false, openAmount: 0, dueDate: null }) : sap.accounting])),
    customersMany: async (numbers) => new Map(numbers.map((n) => [n, { name: 'Thangam Traders', phones: sap.phones }])),
    customer: async () => ({ name: 'Thangam Traders', phones: sap.phones }),
    accounting: async () => sap.accounting,
  };
  const send: DemoSender = async (input, beforeSend) => {
    await beforeSend();
    sent.push({ to: input.recipient, amount: input.outstandingAmount });
    return { ok: options.ok ?? true, statusCode: options.ok === false ? 400 : 200, body: {}, ambiguous: false };
  };
  const problems = options.problems ?? [];
  let saved = parseDemoSettings(null);
  const chosen = { read: async () => saved, update: async (change: (s: typeof saved) => typeof saved) => (saved = change(saved)) };
  const service = createDemoService({ problems: () => problems, recentDays: 14, settings: chosen, alwaysListed: [], recipients: ['919000000001', '919000000002'], teamName: 'Team', sap: () => reader, store, send, now: () => clock });
  const pass = async (ms: number) => { clock += ms; await service.tick(); };
  return { service, sap, sent, pass, problems, saved: () => saved, run: () => state['26ST000046']! };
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

test('only recent test invoices, and only when the server is ready', async () => {
  const w = world({ others: [header({ billingDocument: '26ST000001', creationDate: '2026-10-01' })] });
  await assert.rejects(w.service.enable('26ST000001', undefined), /recent test invoices/);
  await assert.rejects(w.service.enable('26ST999999', undefined), /recent test invoices/);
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

test('new invoices in test SAP show up by themselves, newest first, and old or non-invoice documents do not', async () => {
  const w = world({ others: [
    header({ billingDocument: '26ST000050', creationDate: '2026-12-03', amount: undefined } as never),
    header({ billingDocument: '26ST000040', creationDate: '2026-10-01' }),
    header({ billingDocument: '26S1000001', creationDate: '2026-12-03', billingDocumentType: 'S1' }),
  ] });
  const first = await w.service.overview();
  assert.deepEqual(first.invoices.map((i) => i.invoiceNumber), ['26ST000050', '26ST000046']);
  // A new invoice can be switched on straight away, without anyone saving its number.
  w.sap.others.push(header({ billingDocument: '26ST000051', creationDate: '2026-12-03', accountingDocument: '9400000126' }));
  assert.equal((await w.service.overview()).invoices[0]?.invoiceNumber, '26ST000051');
  await w.service.enable('26ST000051', undefined);
  assert.equal(w.sent.length, 1);
});

test('an invoice that is already running stays listed after it ages out', async () => {
  const w = world();
  await w.service.enable('26ST000046', undefined);
  w.sap.header = header({ creationDate: '2026-09-01' });
  assert.deepEqual((await w.service.overview()).invoices.map((i) => i.invoiceNumber), ['26ST000046']);
});

test('the start date can be changed from the screen and put back, with no limit on the number shown', async () => {
  const many = Array.from({ length: 120 }, (_, n) => header({ billingDocument: `26SX${String(n).padStart(6, '0')}`, creationDate: '2026-05-20', accountingDocument: `95${n}` }));
  const w = world({ others: [header({ billingDocument: '26ST000043', creationDate: '2026-11-04', accountingDocument: '9400000100' }), ...many] });
  assert.deepEqual((await w.service.overview()).invoices.map((i) => i.invoiceNumber), ['26ST000046']);
  const wide = await w.service.saveSettings({ startDate: '2026-10-20' }, undefined);
  assert.deepEqual(wide.invoices.map((i) => i.invoiceNumber), ['26ST000046', '26ST000043']);
  assert.equal(wide.settings.startDateChosen, true);
  assert.equal((await w.service.saveSettings({ startDate: '2026-01-01' }, undefined)).invoices.length, 122);
  const back = await w.service.saveSettings({ startDate: null }, undefined);
  assert.equal(back.settings.startDateChosen, false);
  assert.equal(back.invoices.length, 1);
});

test('a bad date is refused and nothing is saved', async () => {
  const w = world();
  await assert.rejects(w.service.saveSettings({ startDate: '2999-01-01' }, undefined), /future/);
  await assert.rejects(w.service.saveSettings({ startDate: '2020-01-01' }, undefined), /earliest/);
  await assert.rejects(w.service.saveSettings({ startDate: '2026-13-45' }, undefined), /real date/);
  assert.deepEqual(w.saved(), { startDate: null });
});

test('an invoice that never reached the accounts is not shown, unless it was already switched on', async () => {
  const w = world({ others: [header({ billingDocument: '26ST000038', accountingDocument: '9400000103' })] });
  w.sap.unposted.push('26ST000038');
  const view = await w.service.overview();
  assert.deepEqual(view.invoices.map((i) => i.invoiceNumber), ['26ST000046']);
  assert.equal(view.notPosted, 1);
  await w.service.enable('26ST000046', undefined);
  w.sap.unposted.push('26ST000046');
  assert.deepEqual((await w.service.overview()).invoices.map((i) => i.invoiceNumber), ['26ST000046']);
  // A failed accounting read hides nothing.
  w.sap.unposted.length = 0;
  w.sap.accounting = { ok: false, reason: 'timeout' };
  assert.equal((await w.service.overview()).invoices.length, 2);
});

test('each invoice carries its payment terms and the days they allow, paid or cancelled ones too', async () => {
  const w = world({ header: header({ paymentTerms: 'Z005', billingDocumentDate: '2026-12-02' }), accounting: books({ dueDate: '2027-01-16', unlinkedCredit: 500 }) });
  const [open] = (await w.service.overview()).invoices;
  assert.deepEqual([open?.paymentTerms, open?.termDays, open?.dueDate], ['Z005', 45, '2027-01-16']);
  w.sap.header = header({ paymentTerms: 'Z005', clearing: 'C' });
  const [paid] = (await w.service.overview()).invoices;
  assert.deepEqual([paid?.action, paid?.owed, paid?.termDays, paid?.unlinkedCredit], ['stop', 0, 45, 0]);
  w.sap.header = header({ paymentTerms: '' });
  w.sap.accounting = books({ dueDate: null });
  const [none] = (await w.service.overview()).invoices;
  assert.deepEqual([none?.paymentTerms, none?.termDays], [null, null]);
});

test('unmatched money that covers what is owed holds the reminder, even if it was there before', async () => {
  const held = (credit: number, open = 29500) => judge(header({ gross: 29500 }), books({ openAmount: open, unlinkedCredit: credit })).action;
  assert.equal(held(29500), 'wait');
  assert.equal(held(40000), 'wait');
  assert.equal(held(16225), 'send');
  assert.equal(held(0), 'send');
  // It is compared with the balance still owed, not the invoice total.
  assert.equal(judge(header({ gross: 29500, clearing: 'B' }), books({ openAmount: 10000, unlinkedCredit: 16225 })).action, 'wait');

  const w = world({ accounting: books({ unlinkedCredit: 88500 }) });
  await assert.rejects(w.service.enable('26ST000046', undefined), /not yet matched/);
  assert.equal(w.sent.length, 0);
  const [item] = (await w.service.overview()).invoices;
  assert.deepEqual([item?.action, item?.owed, item?.unlinkedCredit], ['wait', 88500, 88500]);
  // Once it is matched elsewhere in SAP, reminders can start.
  w.sap.accounting = books({ unlinkedCredit: 0 });
  await w.service.enable('26ST000046', undefined);
  assert.equal(w.sent.length, 1);
});
