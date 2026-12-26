-- Discount and interest rates for each customer. The cash discount and the late-payment interest are separate
-- settings: a customer can have one, both or neither (a null column means "not set yet").
create table if not exists public.customer_payment_terms (
  sap_customer_number text primary key,
  discount_percent numeric(5, 2) check (discount_percent is null or (discount_percent >= 0 and discount_percent <= 100)),
  discount_updated_at timestamptz,
  interest_percent numeric(5, 2) check (interest_percent is null or (interest_percent >= 0 and interest_percent <= 100)),
  -- Days after the due date with no interest. Only meaningful when interest_percent is set.
  interest_grace_days integer check (interest_grace_days is null or (interest_grace_days >= 0 and interest_grace_days <= 365)),
  interest_updated_at timestamptz,
  updated_by text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

-- Only the server (service role) reads or writes this table.
alter table public.customer_payment_terms enable row level security;
revoke all on public.customer_payment_terms from anon, authenticated;
grant select, insert, update, delete on public.customer_payment_terms to service_role;

-- Bring over anything already saved from the first version, which kept one rule per customer in the settings row.
insert into public.customer_payment_terms (sap_customer_number, discount_percent, discount_updated_at, interest_percent, interest_grace_days, interest_updated_at, updated_by)
select entry.key,
       (entry.value ->> 'discountPercent')::numeric,
       nullif(entry.value ->> 'updatedAt', '')::timestamptz,
       (entry.value ->> 'interestPercent')::numeric,
       coalesce((entry.value ->> 'graceDays')::integer, 0),
       nullif(entry.value ->> 'updatedAt', '')::timestamptz,
       'migrated from settings'
from public.system_settings s,
     lateral jsonb_each(coalesce(s.settings -> 'payment_terms_rules' -> 'customers', '{}'::jsonb)) as entry
where s.id = 1
  and (entry.value ->> 'discountPercent') is not null
  and (entry.value ->> 'interestPercent') is not null
on conflict (sap_customer_number) do nothing;
