import { digitsOnly, env } from '../../config/env.js';

// One WhatsApp reminder per customer that lists several unpaid invoices. A template cannot repeat lines, so there is one
// approved template per line count (n01 ... n08). There are two approved sets, see TEMPLATE_PREFIXES. A customer with more invoices gets several messages.
// Pure planning only: nothing here sends, reads SAP or writes to the database.

/**
 * Three approved template sets exist. v1 has one blank per invoice (the whole line). v2 and v3 have four blanks per invoice
 * (number and amount, invoice date, due date, how late) and put each invoice on three lines; v2 ends the last line "days late"
 * inside the blank, v3 has the word "due" as fixed text after the days.
 */
export type TemplateSet = 'v1' | 'v2' | 'v3';
const TEMPLATE_PREFIXES: Record<TemplateSet, string> = { v1: 'payment_summary_v1_n', v2: 'payment_summary_v2_n', v3: 'payment_summary_v3_n' };
const blanksPerInvoice = (set: TemplateSet) => (set === 'v1' ? 1 : 4);

/** MSG91 would not take payment_summary_v2_n05 (a deleted template still held the name), so that one was saved with a "b". */
const RENAMED_TEMPLATES: Record<string, string> = { payment_summary_v2_n05: 'payment_summary_v2_n05b' };

/** Eight invoices keep a filled message inside WhatsApp's limit; ten went over it for old, large invoices. */
export const COMBINED_LINES_PER_MESSAGE = 8;
export const WHATSAPP_BODY_LIMIT = 1024;

export type CombinedInvoice = { invoiceNumber: string; amount: number; invoiceDate: string; dueDate: string };

export type CombinedMessage = {
  /** 1-based position among this customer's messages. */
  part: number;
  of: number;
  templateName: string;
  /** What each invoice looks like in this message. */
  lines: string[];
  invoiceNumbers: string[];
  /** The template blanks in order: customer name, total due, then the invoice blanks. */
  variables: string[];
  /** The message as the customer sees it. Must match the approved template text. */
  text: string;
};

export type CombinedPlan = {
  messages: CombinedMessage[];
  included: number;
  /** Invoices left out because the message limit was reached. */
  notIncluded: number;
  totalDue: string;
  totalAmount: number;
};

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

/** WhatsApp does not accept line breaks, tabs or long runs of spaces inside a blank, so every run of white space becomes one space. */
const oneLine = (value: string) => value.replace(/\s+/g, ' ').trim();

export function formatRupees(amount: number): string {
  return `₹${new Intl.NumberFormat('en-IN', { minimumFractionDigits: 0, maximumFractionDigits: 2 }).format(amount)}`;
}

/** "20 Apr", with the year added only when it is not the current year, so an old invoice is not mistaken for a recent one. */
function shortDate(value: string, today: string): string {
  const [year, month, day] = value.slice(0, 10).split('-').map(Number);
  if (!year || !month || !day) return value;
  const base = `${day} ${MONTHS[month - 1]}`;
  return String(year) === today.slice(0, 4) ? base : `${base} ${year}`;
}

const daysBetween = (from: string, to: string) => Math.round((Date.parse(`${to.slice(0, 10)}T00:00:00Z`) - Date.parse(`${from.slice(0, 10)}T00:00:00Z`)) / 86_400_000);

/** How late an invoice is. The "due" set adds that word itself, so it gets only the number of days. */
function lateText(dueDate: string, today: string, set: TemplateSet): string {
  const late = daysBetween(dueDate, today);
  const days = (count: number) => `${count} ${count === 1 ? 'day' : 'days'}`;
  if (set === 'v3') return days(Math.max(0, late));
  if (late > 0) return `${days(late)} late`;
  return late === 0 ? 'due today' : `due in ${days(-late)}`;
}

export function templateNameFor(size: number, set: TemplateSet = env.COMBINED_TEMPLATE_SET): string {
  if (!Number.isInteger(size) || size < 1 || size > COMBINED_LINES_PER_MESSAGE) throw new Error(`No combined reminder template for ${size} invoices`);
  const name = `${TEMPLATE_PREFIXES[set]}${String(size).padStart(2, '0')}`;
  return RENAMED_TEMPLATES[name] ?? name;
}

/**
 * One invoice as it appears in the message. In v1 the blank is the whole line, numbered across all of a customer's messages.
 * In v2 and v3 the numbering is fixed text that starts at (1) in every message, and a single invoice has no number in v3.
 */
function invoiceBlock(position: number, size: number, set: TemplateSet, blanks: string[]): string {
  if (set === 'v1') return blanks[0] ?? '';
  const [numberAndAmount = '', invoiceDate = '', dueDate = '', late = ''] = blanks;
  const label = set === 'v3' && size === 1 ? '' : `(${position}) `;
  return `${label}${numberAndAmount}\nDated ${invoiceDate} · Due ${dueDate}\n${late}${set === 'v3' ? ' due' : ''}`;
}

/** The text of the approved template with its blanks filled in. Keep in step with the templates saved in MSG91. */
export function renderCombinedText(variables: string[], set: TemplateSet = env.COMBINED_TEMPLATE_SET): string {
  const [name = '', total = '', ...blanks] = variables;
  const each = blanksPerInvoice(set);
  const size = Math.ceil(blanks.length / each);
  const blocks = Array.from({ length: size }, (_, index) => invoiceBlock(index + 1, size, set, blanks.slice(index * each, (index + 1) * each)));
  return [
    `Hello ${name},`, '',
    'This is a payment reminder from Suryadev Alloys and Power Private Limited.', '',
    `Total due: ${total}`, '',
    blocks.join(set === 'v1' ? '\n' : '\n\n'), '',
    set === 'v1'
      ? 'Please arrange payment at your earliest convenience. If payment has already been made, please ignore this message.'
      : 'Please arrange payment at your earliest convenience. If payment has already been made, please ignore this message and share the payment details.', '',
    'Regards,', 'Suryadev Accounts Team',
  ].join('\n');
}

export function planCombinedReminders(input: {
  customerName: string;
  invoices: CombinedInvoice[];
  today: string;
  perMessage?: number;
  maxMessages?: number;
  templateSet?: TemplateSet;
}): CombinedPlan {
  const perMessage = Math.min(COMBINED_LINES_PER_MESSAGE, Math.max(1, input.perMessage ?? COMBINED_LINES_PER_MESSAGE));
  // Every invoice is listed unless a limit is asked for.
  const maxMessages = Math.max(1, input.maxMessages ?? Number.MAX_SAFE_INTEGER);
  // Oldest first, so the customer sees what has been waiting longest at the top.
  const sorted = [...input.invoices].sort((a, b) => a.dueDate.localeCompare(b.dueDate) || a.invoiceNumber.localeCompare(b.invoiceNumber));
  const included = maxMessages > sorted.length ? sorted : sorted.slice(0, perMessage * maxMessages);
  const totalAmount = Math.round(included.reduce((sum, invoice) => sum + invoice.amount, 0) * 100) / 100;
  const totalDue = formatRupees(totalAmount);
  const name = oneLine(input.customerName);
  const set = input.templateSet ?? env.COMBINED_TEMPLATE_SET;

  const filled = included.map((invoice, index) => set === 'v1'
    ? [oneLine(`${index + 1}) ${invoice.invoiceNumber} · ${formatRupees(invoice.amount)} · dated ${shortDate(invoice.invoiceDate, input.today)} · due ${shortDate(invoice.dueDate, input.today)} · ${lateText(invoice.dueDate, input.today, set)}`)]
    : [
      `${invoice.invoiceNumber} · ${formatRupees(invoice.amount)}`,
      shortDate(invoice.invoiceDate, input.today),
      shortDate(invoice.dueDate, input.today),
      lateText(invoice.dueDate, input.today, set),
    ].map(oneLine));

  // A message takes up to the line limit, and fewer when its filled text would be too long for WhatsApp.
  const sizes: number[] = [];
  for (let start = 0; start < included.length;) {
    let size = Math.min(perMessage, included.length - start);
    while (size > 1 && renderCombinedText([name, totalDue, ...filled.slice(start, start + size).flat()], set).length > WHATSAPP_BODY_LIMIT) size -= 1;
    sizes.push(size);
    start += size;
  }

  const messages: CombinedMessage[] = [];
  let start = 0;
  for (const size of sizes) {
    const chunk = filled.slice(start, start + size);
    const variables = [name, totalDue, ...chunk.flat()];
    messages.push({
      part: messages.length + 1, of: sizes.length, templateName: templateNameFor(chunk.length, set), lines: chunk.map((blanks, index) => invoiceBlock(index + 1, chunk.length, set, blanks)),
      invoiceNumbers: included.slice(start, start + size).map((invoice) => invoice.invoiceNumber),
      variables, text: renderCombinedText(variables, set),
    });
    start += size;
  }
  return { messages, included: included.length, notIncluded: sorted.length - included.length, totalDue, totalAmount };
}

/** The MSG91 request for one message. Building it sends nothing. */
export function buildMsg91CombinedReminderPayload(input: { recipient: string; message: Pick<CombinedMessage, 'templateName' | 'variables'> }): Record<string, unknown> {
  const components: Record<string, { type: 'text'; value: string }> = {};
  input.message.variables.forEach((value, index) => { components[`body_${index + 1}`] = { type: 'text', value }; });
  return {
    integrated_number: digitsOnly(env.MSG91_INTEGRATED_NUMBER),
    content_type: 'template',
    payload: {
      type: 'template',
      template: {
        name: input.message.templateName,
        language: { code: env.MSG91_PAYMENT_TEMPLATE_LANGUAGE, policy: 'deterministic' },
        to_and_components: [{ to: [digitsOnly(input.recipient)], components }],
      },
    },
  };
}
