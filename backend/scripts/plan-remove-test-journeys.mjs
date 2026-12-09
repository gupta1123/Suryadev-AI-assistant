// Plan the removal of leftover TEST payment journeys. READ-ONLY: this script never
// writes to the database. It reads what exists, saves a backup, and writes a SQL
// file that you review and run yourself in the Supabase SQL editor.
//
//   SUPABASE_URL=... SUPABASE_SERVICE_ROLE_KEY=... \
//   node backend/scripts/plan-remove-test-journeys.mjs --customers=550004,510191,550071
//
// What the SQL removes (only for the journeys listed in the report):
//   payment_follow_up_cases, their payment_reminder jobs, the messages of those jobs
//   (and, automatically, message attempts / customer replies), and review tasks tied
//   to those cases or jobs.
// What it NEVER touches: invoices, invoice items, receivables, customers, contacts,
//   settings, audit logs, or any journey not listed.
import { mkdirSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';

const base = process.env.SUPABASE_URL;
const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
if (!base || !key) throw new Error('Set SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY in the environment first.');

const arg = (name) => process.argv.find((item) => item.startsWith(`--${name}=`))?.slice(name.length + 3);
const customerCodes = (arg('customers') ?? '').split(',').map((item) => item.trim()).filter(Boolean);
if (!customerCodes.length || customerCodes.some((code) => !/^\d+$/.test(code))) {
  throw new Error('Pass the SAP customer numbers to clean, e.g. --customers=550004,510191,550071');
}
const includeUnmarked = process.argv.includes('--include-unmarked');

async function read(table, select, filters = {}) {
  const url = new URL(`/rest/v1/${table}`, base);
  url.searchParams.set('select', select);
  url.searchParams.set('limit', '1000');
  for (const [name, value] of Object.entries(filters)) url.searchParams.set(name, value);
  const response = await fetch(url, { headers: { apikey: key, authorization: `Bearer ${key}` } });
  if (!response.ok) throw new Error(`Read failed: ${table} HTTP ${response.status}`);
  const rows = await response.json();
  if (!Array.isArray(rows)) throw new Error(`Unexpected answer for ${table}`);
  if (rows.length >= 1000) throw new Error(`Too many rows in ${table}; stopping so nothing is missed.`);
  return rows;
}
const inList = (values) => `in.(${[...new Set(values)].join(',')})`;
const none = (rows) => rows.length === 0;

// 1. The customers and every invoice they have.
const customers = await read('customers', 'id,sap_customer_number,name', { sap_customer_number: inList(customerCodes) });
const missing = customerCodes.filter((code) => !customers.some((row) => String(row.sap_customer_number) === code));
const customerById = new Map(customers.map((row) => [row.id, row]));
const invoices = none(customers) ? [] : await read('invoices', 'id,sap_billing_document,billing_document_date,sold_to_customer_id', { sold_to_customer_id: inList(customers.map((row) => row.id)) });

// 2. Their journeys (cases), and whether each one carries a test marker.
const cases = none(invoices) ? [] : await read('payment_follow_up_cases', 'id,invoice_id,status,created_at,resolved_at,last_reminder_at', { invoice_id: inList(invoices.map((row) => row.id)) });
const receivables = none(cases) ? [] : await read('invoice_receivables', 'invoice_id,payment_status,outstanding_amount,raw_data', { invoice_id: inList(cases.map((row) => row.invoice_id)) });
const receivableByInvoice = new Map(receivables.map((row) => [row.invoice_id, row]));
const invoiceById = new Map(invoices.map((row) => [row.id, row]));
const isMarked = (row) => {
  const raw = row?.raw_data && typeof row.raw_data === 'object' ? row.raw_data : {};
  return Boolean(raw.payment_test_cycle_id || raw.approved_recipient);
};

const selected = cases.filter((item) => includeUnmarked || isMarked(receivableByInvoice.get(item.invoice_id)));
const skipped = cases.filter((item) => !selected.includes(item));
const caseIds = selected.map((item) => item.id);

// 3. Everything hanging off those journeys.
const jobs = none(caseIds) ? [] : await read('communication_jobs', 'id,job_type,status,customer_id,primary_invoice_id,payment_follow_up_case_id,created_at', { payment_follow_up_case_id: inList(caseIds) });
const jobIds = jobs.map((row) => row.id);
const messages = none(jobIds) ? [] : await read('messages', 'id,communication_job_id,status,sent_at', { communication_job_id: inList(jobIds) });
const messageIds = messages.map((row) => row.id);
const attempts = none(messageIds) ? [] : await read('message_attempts', 'id,message_id', { message_id: inList(messageIds) });
const replies = none(messageIds) ? [] : await read('customer_response_details', 'id,message_id', { message_id: inList(messageIds) });
const jobInvoices = none(jobIds) ? [] : await read('communication_job_invoices', 'communication_job_id,invoice_id', { communication_job_id: inList(jobIds) });
const copies = none(jobIds) ? [] : await read('marketing_whatsapp_copies', 'id,source_job_id', { source_job_id: inList(jobIds) });
const tasksByCase = none(caseIds) ? [] : await read('review_tasks', 'id,payment_follow_up_case_id,communication_job_id,status', { payment_follow_up_case_id: inList(caseIds) });
const tasksByJob = none(jobIds) ? [] : await read('review_tasks', 'id,payment_follow_up_case_id,communication_job_id,status', { communication_job_id: inList(jobIds) });
const tasks = [...new Map([...tasksByCase, ...tasksByJob].map((row) => [row.id, row])).values()];

// Safety: a job must never point at an invoice outside the selected journeys.
const selectedInvoiceIds = new Set(selected.map((item) => item.invoice_id));
const strayJobs = jobs.filter((job) => job.primary_invoice_id && !selectedInvoiceIds.has(job.primary_invoice_id));
const strayJobInvoices = jobInvoices.filter((row) => !selectedInvoiceIds.has(row.invoice_id));
if (strayJobs.length || strayJobInvoices.length) {
  throw new Error('Some jobs of these journeys point at other invoices. Nothing was planned. Show this to the developer.');
}

// 4. Report.
const label = (item) => {
  const invoice = invoiceById.get(item.invoice_id);
  const customer = customerById.get(invoice?.sold_to_customer_id);
  return `case ${item.id}  invoice ${invoice?.sap_billing_document ?? item.invoice_id}  customer ${customer?.sap_customer_number} ${customer?.name ?? ''}  status ${item.status}`;
};
const lines = [];
lines.push(`Customers asked for: ${customerCodes.join(', ')}`);
if (missing.length) lines.push(`Not found in the database (nothing to clean): ${missing.join(', ')}`);
lines.push(`Invoices these customers have: ${invoices.length}  (these are NOT deleted)`);
lines.push('', `WILL REMOVE — ${selected.length} journey(s):`);
for (const item of selected) lines.push(`  ${label(item)}`);
if (skipped.length) {
  lines.push('', `LEFT ALONE — ${skipped.length} journey(s) with no test marker (pass --include-unmarked to include them):`);
  for (const item of skipped) lines.push(`  ${label(item)}`);
}
lines.push('', 'Rows that go with them:',
  `  reminder jobs: ${jobs.length}`, `  messages: ${messages.length}`, `  message attempts: ${attempts.length}`,
  `  customer replies: ${replies.length}`, `  job-invoice links: ${jobInvoices.length}`,
  `  manager copies: ${copies.length}`, `  review tasks: ${tasks.length}`);
console.log(lines.join('\n'));

if (!selected.length) {
  console.log('\nNothing to remove. No files written.');
  process.exit(0);
}

// 5. Backup + SQL, written outside the repository.
const stamp = new Date().toISOString().replace(/[:.]/g, '-');
const out = join(homedir(), `suryadev-test-journey-cleanup-${stamp}`);
mkdirSync(out, { recursive: true });
writeFileSync(join(out, 'backup.json'), JSON.stringify({ customers, invoices, cases: selected, receivables, jobs, jobInvoices, messages, attempts, replies, copies, tasks }, null, 2));
writeFileSync(join(out, 'report.txt'), lines.join('\n') + '\n');

const ids = (rows) => (rows.length ? rows.map((row) => row.id).join(',') : 'NULL');
const sql = `-- Remove leftover TEST payment journeys. Generated ${new Date().toISOString()}.
-- Review report.txt first. Run this whole file once in the Supabase SQL editor.
-- It is one transaction: if any count is different from expected, it stops and changes nothing.
begin;

do $$
begin
  if (select count(*) from public.payment_follow_up_cases where id in (${ids(selected)})) <> ${selected.length}
    or (select count(*) from public.communication_jobs where payment_follow_up_case_id in (${ids(selected)})) <> ${jobs.length}
    or (select count(*) from public.messages where communication_job_id in (${ids(jobs)})) <> ${messages.length}
  then
    raise exception 'The data has changed since the report was made. Nothing was deleted. Re-run the script.';
  end if;
end $$;

delete from public.review_tasks where id in (${ids(tasks)});
delete from public.messages where id in (${ids(messages)});            -- also removes attempts and replies
delete from public.communication_jobs where id in (${ids(jobs)});       -- also removes job-invoice links and manager copies
delete from public.payment_follow_up_cases where id in (${ids(selected)});

-- Must show 0 for all four, otherwise change 'commit' to 'rollback'.
select
  (select count(*) from public.payment_follow_up_cases where id in (${ids(selected)})) as cases_left,
  (select count(*) from public.communication_jobs where id in (${ids(jobs)})) as jobs_left,
  (select count(*) from public.messages where id in (${ids(messages)})) as messages_left,
  (select count(*) from public.invoices where id in (${[...selectedInvoiceIds].join(',')})) as invoices_still_there_should_be_${selectedInvoiceIds.size};

commit;
`;
writeFileSync(join(out, 'remove.sql'), sql);
console.log(`\nSaved to ${out}\n  report.txt   what will be removed\n  backup.json  copy of every row that will be removed\n  remove.sql   review it, then run it in the Supabase SQL editor\nNothing has been changed in the database.`);
