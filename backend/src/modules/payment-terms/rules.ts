import { z } from 'zod';
import { getSupabaseServerClient } from '../../lib/supabase.js';
import { auditUserId } from '../payment-follow-up/settings.js';
import type { TermsRule } from './calc.js';

// Which customers have a cash discount and/or late-payment interest, and what they are. They are separate settings: a
// customer can have either, both or neither. A customer with none is only shown with its payment timing.
// Stored in the customer_payment_terms table, one row per customer.
const TABLE = 'customer_payment_terms';
export const MAX_BULK = 2000;
const PAGE = 1000;

const twoDecimals = (value: number) => Math.round(value * 100) / 100;
const percent = z.number().min(0).max(100).transform(twoDecimals);

export const discountSchema = z.object({ percent }).strict();
export const interestSchema = z.object({ percent, graceDays: z.number().int().min(0).max(365) }).strict();

const customerList = z.array(z.string().regex(/^[A-Za-z0-9]{1,20}$/)).min(1).max(MAX_BULK);
export const assignSchema = z.object({ customers: customerList, discount: discountSchema.optional(), interest: interestSchema.optional() }).strict()
  .refine((value) => value.discount !== undefined || value.interest !== undefined);
export const removeSchema = z.object({ customers: customerList, sections: z.array(z.enum(['discount', 'interest'])).min(1).max(2) }).strict();

export type Section = 'discount' | 'interest';
type Row = { sap_customer_number: string; discount_percent: number | string | null; interest_percent: number | string | null; interest_grace_days: number | null };

const numberOrNull = (value: number | string | null): number | null => (value === null || value === undefined ? null : Number(value));

/** Turns stored rows into rules by customer number. A customer with neither setting is left out. */
export function rowsToRules(rows: Row[]): Record<string, TermsRule> {
  const rules: Record<string, TermsRule> = {};
  for (const row of rows) {
    const discountPercent = numberOrNull(row.discount_percent);
    const interestPercent = numberOrNull(row.interest_percent);
    if (discountPercent === null && interestPercent === null) continue;
    rules[row.sap_customer_number] = { discountPercent, interestPercent, graceDays: interestPercent === null ? null : (row.interest_grace_days ?? 0) };
  }
  return rules;
}

export async function getRules(): Promise<Record<string, TermsRule>> {
  const client = getSupabaseServerClient();
  const rows: Row[] = [];
  for (let from = 0; ; from += PAGE) {
    if (from >= 50_000) throw new Error('Too many customers with settings to read safely');
    const { data, error } = await client.from(TABLE).select('sap_customer_number,discount_percent,interest_percent,interest_grace_days')
      .order('sap_customer_number').range(from, from + PAGE - 1);
    if (error) throw new Error('Unable to read the discount and interest settings');
    rows.push(...((data ?? []) as Row[]));
    if ((data?.length ?? 0) < PAGE) break;
  }
  return rowsToRules(rows);
}

async function audit(action: string, summary: Record<string, unknown>, actor?: { id: string; username: string }) {
  const { error } = await getSupabaseServerClient().from('audit_logs').insert({
    actor_type: 'user', actor_user_id: auditUserId(actor?.id), action, entity_type: TABLE, entity_id: '*',
    before_data: null, after_data: summary, metadata: { username: actor?.username ?? null },
  });
  if (error) console.error('Could not write the audit log for discount and interest settings:', error.message);
}

/** Sets the discount and/or the interest for many customers at once. A section not given is left as it was. */
export async function assignRules(customers: string[], change: { discount?: { percent: number }; interest?: { percent: number; graceDays: number } }, actor?: { id: string; username: string }) {
  const unique = [...new Set(customers)];
  const now = new Date().toISOString();
  const rows = unique.map((number) => ({
    sap_customer_number: number, updated_at: now, updated_by: actor?.username ?? null,
    ...(change.discount ? { discount_percent: change.discount.percent, discount_updated_at: now } : {}),
    ...(change.interest ? { interest_percent: change.interest.percent, interest_grace_days: change.interest.graceDays, interest_updated_at: now } : {}),
  }));
  const client = getSupabaseServerClient();
  for (let start = 0; start < rows.length; start += 500) {
    const { error } = await client.from(TABLE).upsert(rows.slice(start, start + 500), { onConflict: 'sap_customer_number' });
    if (error) throw new Error('Unable to save the discount and interest settings');
  }
  await audit('payment_terms_assigned', { customers: unique.length, ...change }, actor);
}

/** Takes the discount and/or the interest away from these customers, so they show "Add settings" again. */
export async function removeRules(customers: string[], sections: Section[], actor?: { id: string; username: string }) {
  const unique = [...new Set(customers)];
  const now = new Date().toISOString();
  const patch = {
    updated_at: now, updated_by: actor?.username ?? null,
    ...(sections.includes('discount') ? { discount_percent: null, discount_updated_at: null } : {}),
    ...(sections.includes('interest') ? { interest_percent: null, interest_grace_days: null, interest_updated_at: null } : {}),
  };
  const client = getSupabaseServerClient();
  for (let start = 0; start < unique.length; start += 200) {
    const { error } = await client.from(TABLE).update(patch).in('sap_customer_number', unique.slice(start, start + 200));
    if (error) throw new Error('Unable to remove the discount and interest settings');
  }
  await audit('payment_terms_removed', { customers: unique.length, sections }, actor);
}
