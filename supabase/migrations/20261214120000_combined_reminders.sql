-- Record of combined payment reminders: one row per WhatsApp message. It is what stops a message going twice and what
-- counts how many times each invoice has been reminded.
create table if not exists public.combined_reminder_sends (
  id bigint generated always as identity primary key,
  customer_number text not null,
  cycle integer not null check (cycle > 0),
  part integer not null check (part > 0),
  parts integer not null check (parts >= part),
  template_name text not null,
  recipient text not null,
  invoice_numbers text[] not null,
  total_due numeric not null,
  status text not null default 'pending' check (status in ('pending', 'claimed', 'accepted', 'unknown', 'failed', 'cancelled')),
  provider_response jsonb,
  manager_copies integer not null default 0,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  -- Two servers, or two ticks, cannot both send the same round to a customer.
  unique (customer_number, cycle, part)
);

create index if not exists combined_reminder_sends_recent_idx on public.combined_reminder_sends (customer_number, created_at desc);

-- Only the server (service role) reads or writes this table.
alter table public.combined_reminder_sends enable row level security;
revoke all on public.combined_reminder_sends from anon, authenticated;
grant select, insert, update on public.combined_reminder_sends to service_role;
grant usage, select on sequence public.combined_reminder_sends_id_seq to service_role;
