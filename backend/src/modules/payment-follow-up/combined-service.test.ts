import assert from 'node:assert/strict';
import { it, type TestContext } from 'node:test';

// A rehearsal of real sending against a fake database, SAP and MSG91. Nothing leaves this process.
Object.assign(process.env, {
  DOTENV_CONFIG_PATH: '/dev/null', SUPABASE_URL: 'http://127.0.0.1:1', SUPABASE_SERVICE_ROLE_KEY: 'fake-only',
  CUSTOMER_APPROVAL_MODE: 'dashboard', DELIVERY_MODE: 'test', TMT_MATERIAL_CONTROL_MODE: 'dashboard', SAP_TMT_MATERIAL_IDS: '30000123',
  SAP_API_BASE_URL: 'http://127.0.0.1:2/sap/opu/odata/sap', SAP_API_USERNAME: 'fake', SAP_API_PASSWORD: 'fake', SAP_EXPECTED_HOST: '127.0.0.1',
  WHATSAPP_TEST_RECIPIENTS: '917019339764', PAYMENT_TEST_RECIPIENTS: '917019339764', PAYMENT_RECEIVABLE_SOURCE: 'test_fixture',
  PAYMENT_JOURNEY_MODE: 'manual', PAYMENT_FOLLOW_UP_ENABLED: 'true', PAYMENT_FOLLOW_UP_SEND_ENABLED: 'true',
  MSG91_SEND_ENABLED: 'true', MSG91_AUTHKEY: 'fake', MSG91_INTEGRATED_NUMBER: '910000000000', COMBINED_REMINDER_SEND_ENABLED: 'true', COMBINED_TEMPLATE_SET: 'v3',
});
const { sendStatement, buildStatement, runCombinedRemindersIfDue, resetCombinedSkips, serverCanSendCombined } = await import('./combined-service.js');
const { assertRemindersOn } = await import('./auto-settings.js');
const { previewActivation, activateCustomer } = await import('./activation.js');
const { saveCombinedSettings } = await import('./combined-settings.js');

type Row = Record<string, any>;
/** 11 am in India, inside sending hours. */
const MORNING = Date.parse('2026-12-14T05:30:00.000Z');
const DAY = 86_400_000;

type Options = {
  customers?: string[]; invoices?: number; switchOn?: boolean; customerOn?: boolean; unmatched?: number; hold?: boolean; excluded?: string[]; minimum?: number;
  sends?: Row[]; msg91?: () => Response | Promise<Response>; onMessage?: (count: number) => void; tables?: Record<string, Row[]>;
};

function world(t: TestContext, options: Options = {}) {
  t.mock.timers.enable({ apis: ['Date'], now: MORNING });
  resetCombinedSkips();
  const customers = options.customers ?? ['510001'];
  const size = options.invoices ?? 13;
  const invoiceNumbers = (customer: string) => Array.from({ length: size }, (_, index) => `${customer}${String(index + 1).padStart(4, '0')}`);
  const paidInSap = new Set<string>();
  const messages: Array<{ name: string; to: string; customer: string; blanks: string[] }> = [];
  const settings: Row = {
    payment_reminders: { dueDays: 8, firstReminderDelaySeconds: 120, repeatReminderDelaySeconds: 86400, maximumReminders: 10 },
    tmt_material_controls: { version: 1, materials: { '30000123': { enabled: true, description: 'TMT bar', updatedAt: '2026-01-01T00:00:00.000Z', updatedBy: 'test' } } },
    auto_payment_reminders: { enabled: false, customers: options.customerOn === false ? {} : Object.fromEntries(customers.map((id) => [id, { enabledAt: '2026-01-01T00:00:00.000Z' }])) },
    combined_reminders: { enabled: options.switchOn ?? true, holdUnmatched: options.hold ?? true, managerCopy: false, minimumAmount: options.minimum ?? 0, excludedCustomers: options.excluded ?? [] },
  };
  const db: Record<string, Row[]> = {
    system_settings: [{ id: 1, settings, updated_at: '2026-12-01T00:00:00.000Z' }],
    customer_messaging_settings: customers.map((id) => ({ sap_customer_number: id, enabled: true, approved_phone: '917019339764', enabled_at: '2026-01-01T00:00:00.000Z' })),
    combined_reminder_sends: [...(options.sends ?? [])],
    customer_contacts: [], invoices: [], payment_follow_up_cases: [], invoice_receivables: [], audit_logs: [], communication_jobs: [],
    ...options.tables,
  };
  const matches = (row: Row, url: URL) => [...url.searchParams].every(([key, raw]) => {
    if (['select', 'order', 'offset', 'limit', 'on_conflict', 'columns'].includes(key)) return true;
    const [operator, ...rest] = raw.split('.');
    const value = rest.join('.');
    if (operator === 'eq') return String(row[key]) === value;
    if (operator === 'gte') return String(row[key]) >= value;
    if (operator === 'lt') return String(row[key]) < value;
    if (operator === 'in') return value.slice(1, -1).split(',').map((item) => item.replace(/"/g, '')).includes(String(row[key]));
    return true;
  });
  const reply = (init: RequestInit | undefined, rows: Row[]) => {
    if (!new Headers(init?.headers).get('accept')?.includes('pgrst.object')) return Response.json(rows);
    return rows.length ? Response.json(rows[0]) : Response.json({ code: 'PGRST116', details: 'The result contains 0 rows', message: 'no rows' }, { status: 406 });
  };
  const odata = (results: Row[]) => Response.json({ d: { results } });
  const asked = (url: URL) => customers.find((id) => (url.searchParams.get('$filter') ?? '').includes(`'${id}`)) ?? customers[0]!;
  const fake = async (input: Parameters<typeof fetch>[0], init?: RequestInit): Promise<Response> => {
    const url = new URL(String(input));
    const path = decodeURIComponent(url.pathname);
    const method = init?.method ?? 'GET';
    if (url.host.includes('msg91')) {
      if (method === 'GET') return Response.json({ data: [{ name: url.searchParams.get('template_name'), language: url.searchParams.get('template_language'), status: 'approved' }] });
      const template = JSON.parse(String(init?.body)).payload.template;
      const target = template.to_and_components[0];
      const blanks = Object.values(target.components as Record<string, { value: string }>).map((item) => item.value);
      messages.push({ name: template.name, to: target.to[0], customer: blanks[2]!.slice(0, 6), blanks });
      options.onMessage?.(messages.length);
      return options.msg91?.() ?? Response.json({ status: 'success', hasError: false, data: 'ok', request_id: 'r1' });
    }
    if (url.host === '127.0.0.1:1') {
      const table = path.split('/').pop()!;
      const rows = db[table];
      if (!rows) throw new Error(`Unknown table ${table}`);
      if (method === 'POST') {
        const added = [JSON.parse(String(init?.body))].flat() as Row[];
        if (table === 'combined_reminder_sends' && added.some((row) => rows.some((old) => old.customer_number === row.customer_number && old.cycle === row.cycle && old.part === row.part))) {
          return Response.json({ message: 'duplicate key value' }, { status: 409 });
        }
        rows.push(...added.map((row) => ({ ...row })));
        return new Response(null, { status: 201 });
      }
      const found = rows.filter((row) => matches(row, url));
      if (method === 'PATCH') {
        for (const row of found) Object.assign(row, JSON.parse(String(init?.body)), table === 'system_settings' ? { updated_at: new Date().toISOString() } : {});
        return reply(init, found);
      }
      const offset = Number(url.searchParams.get('offset') ?? 0);
      return reply(init, found.slice(offset, offset + Number(url.searchParams.get('limit') ?? 1000)));
    }
    if (path.includes('A_OperationalAcctgDocItemCube')) {
      const id = asked(url);
      return odata([
        ...invoiceNumbers(id).filter((number) => !paidInSap.has(number)).map((number, index) => ({ CompanyCode: '1000', FiscalYear: '2025', AccountingDocument: `9${index}-${number}`, AccountingDocumentType: 'RV', DebitCreditCode: 'S',
          Customer: id, CustomerName: 'Test Traders', BillingDocument: number, AmountInCompanyCodeCurrency: '1000.00', NetDueDate: '2025-06-01T00:00:00', DocumentDate: '2025-05-01T00:00:00' })),
        ...(options.unmatched ? [{ CompanyCode: '1000', FiscalYear: '2025', AccountingDocument: '77', AccountingDocumentType: 'DZ', DebitCreditCode: 'H',
          Customer: id, AmountInCompanyCodeCurrency: String(options.unmatched), InvoiceReference: '' }] : []),
      ]);
    }
    const numbers = [...(url.searchParams.get('$filter') ?? '').matchAll(/'(\d{10})'/g)].map((match) => match[1]!);
    if (path.endsWith('/A_BillingDocument')) return odata(numbers.map((number) => ({ BillingDocument: number, BillingDocumentType: 'F2', SoldToParty: number.slice(0, 6),
      TransactionCurrency: 'INR', TotalGrossAmount: '1000.00', InvoiceClearingStatus: 'A', BillingDocumentDate: '2025-05-01T00:00:00' })));
    if (path.endsWith('/A_BillingDocumentItem')) return odata(numbers.map((number) => ({ BillingDocument: number, BillingDocumentItem: '10', Material: '30000123' })));
    if (path.endsWith('/A_Customer')) { const filter = url.searchParams.get('$filter'); return odata((filter ? [asked(url)] : customers).map((id) => ({ Customer: id, CustomerName: 'Test Traders' }))); }
    if (path.endsWith('/A_BusinessPartnerAddress')) { const filter = url.searchParams.get('$filter'); return odata((filter ? [asked(url)] : customers).map((id) => ({ BusinessPartner: id, AddressID: '1' }))); }
    if (path.endsWith('/A_AddressPhoneNumber')) return odata([{ AddressID: '1', OrdinalNumber: '1', IsDefaultPhoneNumber: true, PhoneNumber: '7019339764', InternationalPhoneNumber: '+917019339764' }]);
    if (path.endsWith('/A_CustomerSalesArea') || path.endsWith('/YY1_SALESGROUP')) return odata([]);
    throw new Error(`Unexpected request: ${method} ${url.host}${path}`);
  };
  t.mock.method(globalThis, 'fetch', fake);
  const sends = () => db.combined_reminder_sends!;
  return { db, settings: () => db.system_settings![0]!.settings as Row, messages, sends, statuses: () => sends().map((row) => row.status), paidInSap, invoiceNumbers };
}

it('the fake setup is able to send', () => assert.equal(serverCanSendCombined(), true));

it('sends 8 + 5 to the approved number, once that day, and again the next day', async (t) => {
  const w = world(t);
  assert.deepEqual(await sendStatement('510001'), { sent: 2, reason: null });
  assert.deepEqual(w.messages.map((message) => [message.name, message.to, message.blanks.length]), [
    ['payment_summary_v3_n08', '917019339764', 34], ['payment_summary_v3_n05', '917019339764', 22]]);
  assert.equal(w.messages[0]!.blanks[1], '₹13,000');
  assert.deepEqual(w.statuses(), ['accepted', 'accepted']);
  t.mock.timers.setTime(MORNING + 3_600_000);
  assert.deepEqual(await sendStatement('510001'), { sent: 0, reason: 'Not due yet' });
  // 23 hours later is the next morning: due, and not pushed a further day.
  t.mock.timers.setTime(MORNING + DAY - 3_600_000);
  assert.equal((await sendStatement('510001')).sent, 2);
});

it('sends nothing when a switch is off or it is outside sending hours', async (t) => {
  const w = world(t);
  t.mock.timers.setTime(Date.parse('2026-12-14T15:00:00.000Z'));
  await assert.rejects(sendStatement('510001'), /Outside sending hours/);
  await runCombinedRemindersIfDue();
  t.mock.timers.setTime(MORNING);
  w.settings().combined_reminders.enabled = false;
  await assert.rejects(sendStatement('510001'), /switched off/);
  w.settings().combined_reminders.enabled = true;
  w.settings().auto_payment_reminders.customers = {};
  await assert.rejects(sendStatement('510001'), /are off/);
  assert.equal(w.messages.length, 0);
});

it('never reminds the company account or a listed customer, by either kind of reminder', async (t) => {
  const w = world(t, { excluded: ['510001'] });
  await assert.rejects(sendStatement('510001'), /never-remind/);
  await assert.rejects(assertRemindersOn('510001'), /never-remind/);
  w.settings().combined_reminders.excludedCustomers = [];
  w.settings().auto_payment_reminders.customers['4012'] = { enabledAt: '2026-01-01T00:00:00.000Z' };
  await assert.rejects(assertRemindersOn('4012'), /never-remind/);
  await assert.rejects(sendStatement('4012'), /never-remind/);
  assert.equal(w.messages.length, 0);
});

it('holds a customer with unmatched money, unless holding is turned off', async (t) => {
  const w = world(t, { unmatched: 2500 });
  const result = await sendStatement('510001');
  assert.equal(result.sent, 0);
  assert.match(result.reason!, /not yet matched/);
  w.settings().combined_reminders.holdUnmatched = false;
  const statement = await buildStatement('510001');
  assert.equal(statement.included, 11);
  assert.equal(statement.totalDue, '₹10,500');
  assert.equal(w.messages.length, 0, 'a preview never sends');
});

it('leaves out invoices that were stopped, started separately, marked paid or disputed', async (t) => {
  const numbers = Array.from({ length: 4 }, (_, index) => `510001${String(index + 1).padStart(4, '0')}`);
  const w = world(t, { invoices: 6, tables: {
    invoices: numbers.map((number, index) => ({ id: index + 1, sap_billing_document: number })),
    payment_follow_up_cases: [{ invoice_id: 1, status: 'closed' }, { invoice_id: 2, status: 'resolved' }],
    invoice_receivables: [{ invoice_id: 3, payment_status: 'paid', raw_data: {} }, { invoice_id: 4, payment_status: 'open', raw_data: { journey_hold: { reason: 'partly_paid' } } }],
  } });
  const statement = await buildStatement('510001');
  assert.deepEqual(statement.messages[0]!.invoiceNumbers, w.invoiceNumbers('510001').slice(4));
  assert.equal(statement.totalDue, '₹2,000');
});

it('stops after ten rounds for the customer, still listing every invoice until then', async (t) => {
  const sends = Array.from({ length: 9 }, (_, index) => ({ customer_number: '510001', cycle: index + 1, part: 1, status: 'accepted', invoice_numbers: [], total_due: 1, created_at: `2026-11-${String(index + 1).padStart(2, '0')}T05:00:00.000Z` }));
  const w = world(t, { sends });
  assert.equal((await buildStatement('510001')).included, 13);
  assert.equal((await sendStatement('510001')).sent, 2, 'the tenth round, both messages');
  t.mock.timers.setTime(MORNING + DAY);
  assert.match((await sendStatement('510001')).reason!, /Already reminded 10 times/);
  assert.equal(w.messages.length, 2);
});

it('finishes only the unsent part if it was switched off part way and on again the same day', async (t) => {
  const w: ReturnType<typeof world> = world(t, { onMessage: (count) => { if (count === 1) w.settings().combined_reminders.enabled = false; } });
  const first = await sendStatement('510001');
  assert.equal(first.sent, 1);
  assert.deepEqual(w.statuses(), ['accepted', 'pending']);
  w.settings().combined_reminders.enabled = true;
  assert.equal((await sendStatement('510001')).sent, 1);
  assert.deepEqual(w.messages.map((message) => message.name), ['payment_summary_v3_n08', 'payment_summary_v3_n05']);
  assert.deepEqual(w.statuses(), ['accepted', 'accepted']);
});

it('stops the rest of a round when an invoice is paid in SAP while it is going out', async (t) => {
  const w: ReturnType<typeof world> = world(t, { onMessage: (count) => { if (count === 1) w.paidInSap.add('5100010012'); } });
  const result = await sendStatement('510001');
  assert.equal(result.sent, 1);
  assert.match(result.reason!, /changed while sending/);
  assert.deepEqual(w.statuses(), ['accepted', 'cancelled']);
});

it('marks a refusal as failed and a broken connection as unknown, and retries neither the same day', async (t) => {
  for (const [msg91, status] of [
    [() => new Response('{"hasError":true}', { status: 400 }), 'failed'],
    [() => Promise.reject(new TypeError('socket hang up')), 'unknown'],
  ] as const) {
    const w = world(t, { msg91 });
    const result = await sendStatement('510001');
    assert.equal(result.providerFailed, true);
    assert.deepEqual(w.statuses(), [status, 'cancelled']);
    assert.deepEqual(await sendStatement('510001'), { sent: 0, reason: 'Not due yet' });
    assert.equal(w.messages.length, 1);
    t.mock.timers.reset();
    t.mock.restoreAll();
  }
});

it('never resends a message a restart left half sent', async (t) => {
  const stale = { customer_number: '510001', cycle: 1, part: 1, status: 'claimed', invoice_numbers: [], total_due: 1, created_at: '2026-12-14T04:00:00.000Z', updated_at: '2026-12-14T04:00:00.000Z' };
  const w = world(t, { sends: [stale] });
  assert.deepEqual(await sendStatement('510001'), { sent: 0, reason: 'Not due yet' });
  assert.deepEqual(w.statuses(), ['unknown']);
});

const many = Array.from({ length: 20 }, (_, index) => String(510101 + index));

it('switches itself off after five failures in a row, instead of trying everyone', async (t) => {
  const w = world(t, { customers: many, invoices: 2, msg91: () => new Response('{"hasError":true}', { status: 400 }) });
  await runCombinedRemindersIfDue();
  assert.equal(w.messages.length, 5);
  assert.equal(w.settings().combined_reminders.enabled, false);
  assert.match(w.settings().combined_reminders.stoppedReason, /5 messages in a row failed/);
  assert.equal(w.db.audit_logs!.length, 1);
});

it('reaches every customer in one run, the longest-waiting first, and nobody twice', async (t) => {
  const earlier = { customer_number: many[0]!, cycle: 1, part: 1, status: 'accepted', invoice_numbers: [], total_due: 1, created_at: '2026-12-12T05:00:00.000Z' };
  const w = world(t, { customers: many, invoices: 2, sends: [earlier] });
  await runCombinedRemindersIfDue();
  assert.equal(w.messages.length, 20);
  assert.equal(new Set(w.messages.map((message) => message.customer)).size, 20);
  assert.equal(w.messages.at(-1)!.customer, many[0], 'the one reminded recently waits behind those never reminded');
  t.mock.timers.setTime(MORNING + 120_000);
  await runCombinedRemindersIfDue();
  assert.equal(w.messages.length, 20);
});

it('a save changes only what it names, so an old page cannot switch sending back on', async (t) => {
  const w = world(t, { switchOn: false });
  const saved = await saveCombinedSettings({ managerCopy: true });
  assert.equal(saved.enabled, false);
  assert.equal(saved.managerCopy, true);
  assert.equal(w.settings().payment_reminders.maximumReminders, 10);
});

it('warns about late reminders and customers who were not reminded', async (t) => {
  const { reminderAlarm } = await import('./reminder-alarm.js');
  const w = world(t, { unmatched: 500, tables: {
    payment_follow_up_cases: [
      { id: 1, invoice_id: 1, status: 'active', next_action_at: '2026-12-12T05:00:00.000Z' },
      { id: 2, invoice_id: 2, status: 'active', next_action_at: '2026-12-14T05:00:00.000Z' },
    ],
    invoices: [{ id: 1, sap_billing_document: 'LATE1', customers: { sap_customer_number: '510001' } }],
    invoice_receivables: [{ invoice_id: 1, raw_data: { reminder_wait: { note: 'SAP could not be read' } } }],
  } });
  await runCombinedRemindersIfDue();
  const alarm = await reminderAlarm();
  assert.equal(alarm.lateCount, 1);
  assert.deepEqual(alarm.late.map((item) => [item.invoiceNumber, item.reason]), [['LATE1', 'SAP could not be read']]);
  assert.equal(alarm.notReminded[0]!.customerNumber, '510001');
  assert.match(alarm.notReminded[0]!.reason, /not yet matched/);
  t.mock.timers.setTime(MORNING + 30 * 60_000);
  assert.match((await reminderAlarm()).warnings.join(), /not happened/);
  w.settings().combined_reminders.enabled = false;
  assert.deepEqual((await reminderAlarm()).warnings, []);
});

const delivered = (number: string) => ({ sap_billing_document: number, communication_jobs: [{ job_type: 'invoice_delivery', status: 'completed', messages: [{ status: 'delivered' }] }] });

it('before switching on, splits the invoices into those to send and those already delivered, and sends nothing', async (t) => {
  const w = world(t, { customerOn: false, invoices: 3, tables: { invoices: [delivered('5100010002')] } });
  const preview = await previewActivation('510001');
  assert.deepEqual(preview.toSend.map((invoice) => invoice.invoiceNumber), ['5100010001', '5100010003']);
  assert.deepEqual(preview.alreadySent.map((invoice) => invoice.invoiceNumber), ['5100010002']);
  assert.deepEqual(preview.statement, { messages: 1, invoices: 3, totalDue: '₹3,000' });
  assert.equal(w.messages.length, 0);
  assert.equal(Object.keys(w.settings().auto_payment_reminders.customers).length, 0);
});

it('a confirmed list that no longer matches switches nothing on and sends nothing', async (t) => {
  const w = world(t, { customerOn: false, invoices: 3 });
  await assert.rejects(activateCustomer('510001', ['5100010001']), /has changed since you looked/);
  await assert.rejects(activateCustomer('510001', []), /has changed since you looked/);
  assert.equal(Object.keys(w.settings().auto_payment_reminders.customers).length, 0);
  assert.equal(w.messages.length, 0);
});

it('a customer who is already on cannot be switched on again, which would restart their count', async (t) => {
  world(t, { invoices: 3 });
  await assert.rejects(activateCustomer('510001', ['5100010001', '5100010002', '5100010003']), /already on/);
});

it('a customer held for unmatched money has nothing to send, so nothing is confirmed or queued', async (t) => {
  world(t, { customerOn: false, invoices: 3, unmatched: 5000 });
  const preview = await previewActivation('510001');
  assert.match(preview.holdReason ?? '', /not yet matched/);
  assert.deepEqual([preview.toSend.length, preview.alreadySent.length], [0, 0]);
});

it('the statement waits while the first invoices are still going out, then follows', async (t) => {
  const w = world(t, { tables: { communication_jobs: [{ id: 1, status: 'queued', created_at: new Date(MORNING).toISOString(), 'metadata->>activation_customer': '510001' }] } });
  assert.deepEqual(await sendStatement('510001'), { sent: 0, reason: 'Waiting for the first invoices to finish sending' });
  assert.equal(w.messages.length, 0);
  w.db.communication_jobs![0]!.status = 'completed';
  assert.equal((await sendStatement('510001')).sent, 2);
});

it('leaves out invoices owing less than the minimum', async (t) => {
  world(t, { minimum: 1500 });
  const small = await buildStatement('510001');
  assert.equal(small.included, 0);
  assert.match(small.holdReason!, /less than the minimum of ₹1,500/);
});

it('keeps an invoice that owes exactly the minimum', async (t) => {
  const w = world(t, { minimum: 1000 });
  assert.equal((await buildStatement('510001')).included, 13);
  assert.equal(w.messages.length, 0, 'a preview never sends');
});

it('judges the minimum on what is still owed after unmatched money is taken off', async (t) => {
  // 13 invoices of 1,000; 11,500 unmatched covers the oldest 11 and half of the 12th, leaving 500 and 1,000.
  world(t, { unmatched: 11_500, hold: false, minimum: 600 });
  const statement = await buildStatement('510001');
  assert.equal(statement.included, 1, 'the 500 balance is below the minimum, the untouched 1,000 invoice is not');
});
