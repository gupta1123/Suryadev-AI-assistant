import assert from 'node:assert/strict';
import test from 'node:test';
import { buildMsg91CombinedReminderPayload, formatRupees, planCombinedReminders, renderCombinedText, templateNameFor } from './combined-reminder.js';

const today = '2026-12-10';
const invoice = (n: number, amount = 1000, due = '2026-09-20') => ({ invoiceNumber: `INV${String(n).padStart(3, '0')}`, amount, invoiceDate: '2026-04-20', dueDate: due });
const many = (count: number) => Array.from({ length: count }, (_, index) => invoice(index + 1, 1000, `2026-09-${String(1 + (index % 28)).padStart(2, '0')}`));
const plan = (invoices: ReturnType<typeof invoice>[], extra: Record<string, number> = {}) =>
  planCombinedReminders({ customerName: 'Thangam Traders', invoices, today, templateSet: 'v3', ...extra });

test('amounts use Indian grouping and drop empty decimals', () => {
  assert.equal(formatRupees(120112), '₹1,20,112');
  assert.equal(formatRupees(21311.5), '₹21,311.5');
  assert.equal(formatRupees(5248398.73), '₹52,48,398.73');
});

test('two invoices make one message on the 2-line template, in the layout the client approved', () => {
  const result = plan([invoice(1, 21311, '2026-09-20'), invoice(2, 98801, '2026-09-25')]);
  assert.equal(result.messages.length, 1);
  const [message] = result.messages;
  assert.equal(message!.templateName, 'payment_summary_v3_n02');
  assert.equal(result.totalDue, '₹1,20,112');
  assert.deepEqual(message!.lines, [
    '(1) INV001 · ₹21,311\nDated 20 Apr · Due 20 Sep\n81 days due',
    '(2) INV002 · ₹98,801\nDated 20 Apr · Due 25 Sep\n76 days due',
  ]);
  assert.deepEqual(message!.variables, ['Thangam Traders', '₹1,20,112',
    'INV001 · ₹21,311', '20 Apr', '20 Sep', '81 days',
    'INV002 · ₹98,801', '20 Apr', '25 Sep', '76 days']);
  assert.match(message!.text, /^Hello Thangam Traders,\n\nThis is a payment reminder from Suryadev Alloys and Power Private Limited\.\n\nTotal due: ₹1,20,112\n\n\(1\) INV001/);
  assert.match(message!.text, /Regards,\nSuryadev Accounts Team$/);
});

test('one invoice uses the 1-line template', () => {
  assert.equal(plan([invoice(1)]).messages[0]!.templateName, 'payment_summary_v3_n01');
});

test('50 invoices make messages of 8 and numbering starts again in each, as the templates do', () => {
  const result = plan(many(50));
  assert.deepEqual(result.messages.map((message) => message.templateName), [...Array(6).fill('payment_summary_v3_n08'), 'payment_summary_v3_n02']);
  assert.deepEqual(result.messages.map((message) => message.part), [1, 2, 3, 4, 5, 6, 7]);
  assert.match(result.messages[1]!.lines[0]!, /^\(1\) INV\d+ /);
  assert.match(result.messages[6]!.lines[1]!, /^\(2\) INV\d+ /);
  assert.equal(result.notIncluded, 0);
});

test('every invoice is listed, however many messages that takes', () => {
  const result = plan(many(182));
  assert.equal(result.messages.length, 23);
  assert.equal(result.included, 182);
  assert.equal(result.totalDue, '₹1,82,000');
  assert.equal(result.totalAmount, 182000);
});

test('no message is longer than WhatsApp allows, even with old dates, big amounts and a long name', () => {
  const invoices = Array.from({ length: 40 }, (_, index) => ({ invoiceNumber: `26ST0100${String(index).padStart(3, '0')}`, amount: 98765432.55, invoiceDate: '2025-09-20', dueDate: '2025-09-28' }));
  const result = planCombinedReminders({ customerName: 'K'.repeat(120), invoices, today, templateSet: 'v3' });
  assert.ok(result.messages.every((message) => message.text.length <= 1024 && message.lines.length <= 8));
  assert.deepEqual(result.messages.flatMap((message) => message.invoiceNumbers), invoices.map((item) => item.invoiceNumber));
  assert.ok(result.messages.every((message) => message.templateName === templateNameFor(message.lines.length, 'v3')));
});

test('a limit can still be asked for, and says what it left out', () => {
  const result = plan(many(182), { maxMessages: 5 });
  assert.equal(result.included, 40);
  assert.equal(result.notIncluded, 142);
});

test('the oldest invoices come first, whatever order they arrive in', () => {
  const result = plan([invoice(3, 1, '2026-10-01'), invoice(1, 1, '2026-08-01'), invoice(2, 1, '2026-09-01')]);
  assert.deepEqual(result.messages[0]!.invoiceNumbers, ['INV001', 'INV002', 'INV003']);
});

test('the year is shown only when it is not this year, and a single late day is singular', () => {
  const result = plan([{ invoiceNumber: 'OLD1', amount: 5, invoiceDate: '2025-08-13', dueDate: '2025-12-09' }, { invoiceNumber: 'NEW1', amount: 5, invoiceDate: '2026-12-01', dueDate: '2026-12-09' }]);
  assert.equal(result.messages[0]!.lines[0], '(1) OLD1 · ₹5\nDated 13 Aug 2025 · Due 9 Dec 2025\n366 days due');
  assert.equal(result.messages[0]!.lines[1], '(2) NEW1 · ₹5\nDated 1 Dec · Due 9 Dec\n1 day due');
});

test('line breaks and long runs of spaces never reach a template blank', () => {
  const result = plan([invoice(1)], {});
  const messy = planCombinedReminders({ customerName: 'Thangam\n Traders\t   Ltd      Nagpur', invoices: [invoice(1)], today, maxMessages: 5 });
  assert.equal(messy.messages[0]!.variables[0], 'Thangam Traders Ltd Nagpur');
  assert.ok(result.messages[0]!.variables.every((value) => !/[\n\t]/.test(value)));
});

test('no invoices means no messages, and an unknown size has no template', () => {
  assert.deepEqual(plan([]).messages, []);
  assert.throws(() => templateNameFor(0));
  assert.throws(() => templateNameFor(11));
});

test('the MSG91 request carries every blank in order and sends nothing by itself', () => {
  const message = plan([invoice(1), invoice(2)]).messages[0]!;
  const payload = buildMsg91CombinedReminderPayload({ recipient: '+91 96777 63867', message }) as { payload: { template: { name: string; to_and_components: Array<{ to: string[]; components: Record<string, { value: string }> }> } } };
  const target = payload.payload.template.to_and_components[0]!;
  assert.equal(payload.payload.template.name, message.templateName);
  assert.deepEqual(target.to, ['919677763867']);
  assert.deepEqual(Object.keys(target.components), Array.from({ length: 10 }, (_, index) => `body_${index + 1}`));
  assert.equal(target.components.body_1!.value, 'Thangam Traders');
  assert.equal(target.components.body_7!.value, 'INV002 · ₹1,000');
});

const filled = ['A', '₹2', 'X · ₹1', '1 Dec', '9 Dec', '1 day', 'Y · ₹1', '2 Dec', '9 Dec', '1 day'];
const around = (...middle: string[]) => [
  'Hello A,', '', 'This is a payment reminder from Suryadev Alloys and Power Private Limited.', '', 'Total due: ₹2', '',
  ...middle, '',
  'Please arrange payment at your earliest convenience. If payment has already been made, please ignore this message and share the payment details.', '',
  'Regards,', 'Suryadev Accounts Team',
].join('\n');

test('the preview text is the approved "due" template with the blanks filled in', () => {
  assert.equal(renderCombinedText(filled, 'v3'), around(
    '(1) X · ₹1', 'Dated 1 Dec · Due 9 Dec', '1 day due', '',
    '(2) Y · ₹1', 'Dated 2 Dec · Due 9 Dec', '1 day due'));
});

test('the one-invoice "due" template has no number in front', () => {
  assert.equal(renderCombinedText(filled.slice(0, 6), 'v3'), around('X · ₹1', 'Dated 1 Dec · Due 9 Dec', '1 day due'));
});

test('each set has the names saved in MSG91', () => {
  const sizes = [1, 2, 3, 4, 5, 6, 7, 8];
  assert.deepEqual(sizes.map((size) => templateNameFor(size, 'v3')), sizes.map((size) => `payment_summary_v3_n0${size}`));
  assert.deepEqual(sizes.map((size) => templateNameFor(size, 'v2')),
    ['01', '02', '03', '04', '05b', '06', '07', '08'].map((suffix) => `payment_summary_v2_n${suffix}`));
});

test('the "late" set puts the whole phrase in the blank and uses its own templates', () => {
  const late = planCombinedReminders({ customerName: 'A', invoices: [invoice(1, 5, '2026-12-09')], today, templateSet: 'v2' }).messages[0]!;
  assert.equal(late.variables[5], '1 day late');
  assert.equal(late.templateName, 'payment_summary_v2_n01');
  assert.match(late.text, /\n\(1\) INV001 · ₹5\nDated 20 Apr · Due 9 Dec\n1 day late\n/);
});

test('the first approved set (v1) keeps its layout: one blank per invoice, numbered across messages', () => {
  const result = planCombinedReminders({ customerName: 'Thangam Traders', invoices: many(10), today, templateSet: 'v1' });
  assert.deepEqual(result.messages.map((message) => message.templateName), ['payment_summary_v1_n08', 'payment_summary_v1_n02']);
  const [first, second] = result.messages;
  assert.equal(first!.variables.length, 10);
  assert.match(first!.variables[2]!, /^1\) INV\d+ · ₹1,000 · dated 20 Apr · due \d+ Sep · \d+ days late$/);
  assert.match(second!.variables[2]!, /^9\) INV\d+ /);
  assert.match(first!.text, /Total due: ₹10,000\n\n1\) INV\d+ .*\n2\) INV\d+ /);
  assert.match(first!.text, /please ignore this message\.\n\nRegards,\nSuryadev Accounts Team$/);
  assert.equal(renderCombinedText(['A', '₹1', '1) x'], 'v1').split('\n').slice(0, 7).join('|'), 'Hello A,||This is a payment reminder from Suryadev Alloys and Power Private Limited.||Total due: ₹1||1) x');
});

test('the set that is used is chosen by one setting, and v1 is the default', () => {
  assert.equal(templateNameFor(3), 'payment_summary_v1_n03');
});
