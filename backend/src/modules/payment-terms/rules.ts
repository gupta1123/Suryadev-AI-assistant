import { z } from 'zod';
import { updateSettingsSection } from '../../lib/settings-store.js';
import { getSupabaseServerClient } from '../../lib/supabase.js';
import { auditUserId } from '../payment-follow-up/settings.js';
import type { TermsRule } from './calc.js';

// Which customers have a discount and interest rule, and what it is. A customer with no rule is only shown with its
// payment timing. Stored in the single system_settings row under payment_terms_rules.
const KEY = 'payment_terms_rules';
export const MAX_BULK = 2000;

const twoDecimals = (value: number) => Math.round(value * 100) / 100;

export const ruleSchema = z.object({
  discountPercent: z.number().min(0).max(100).transform(twoDecimals),
  interestPercent: z.number().min(0).max(100).transform(twoDecimals),
  graceDays: z.number().int().min(0).max(365),
}).strict();

const customerList = z.array(z.string().regex(/^[A-Za-z0-9]{1,20}$/)).min(1).max(MAX_BULK);
export const assignSchema = z.object({ customers: customerList, rule: ruleSchema }).strict();
export const removeSchema = z.object({ customers: customerList }).strict();

export type StoredRule = TermsRule & { updatedAt: string };
export type RulesState = { customers: Record<string, StoredRule>; updatedAt: string | null };

const record = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value);

export function parseRules(stored: unknown): RulesState {
  const customers: Record<string, StoredRule> = {};
  if (record(stored) && record(stored.customers)) {
    for (const [number, value] of Object.entries(stored.customers)) {
      const parsed = ruleSchema.safeParse(record(value) ? { discountPercent: value.discountPercent, interestPercent: value.interestPercent, graceDays: value.graceDays } : value);
      if (parsed.success) customers[number] = { ...parsed.data, updatedAt: record(value) && typeof value.updatedAt === 'string' ? value.updatedAt : '' };
    }
  }
  return { customers, updatedAt: record(stored) && typeof stored.updatedAt === 'string' ? stored.updatedAt : null };
}

export async function getRules(): Promise<RulesState> {
  const { data, error } = await getSupabaseServerClient().from('system_settings').select('settings').eq('id', 1).maybeSingle();
  if (error) throw new Error('Unable to read the discount and interest settings');
  return parseRules(record(data?.settings) ? data.settings[KEY] : undefined);
}

async function change(build: (current: RulesState, now: string) => RulesState, summary: Record<string, unknown>, actor?: { id: string; username: string }) {
  const now = new Date().toISOString();
  const { after } = await updateSettingsSection(KEY, (previous) => build(parseRules(previous), now));
  const { error } = await getSupabaseServerClient().from('audit_logs').insert({
    actor_type: 'user', actor_user_id: auditUserId(actor?.id), action: 'payment_terms_rules_changed',
    entity_type: 'system_settings', entity_id: '1', before_data: null, after_data: summary, metadata: { username: actor?.username ?? null },
  });
  if (error) console.error('Could not write the audit log for discount and interest settings:', error.message);
  return parseRules(after);
}

/** Sets the same rule for many customers at once. Customers not listed are untouched. */
export function assignRule(customers: string[], rule: TermsRule, actor?: { id: string; username: string }) {
  const unique = [...new Set(customers)];
  return change((current, now) => {
    const next = { ...current.customers };
    for (const number of unique) next[number] = { ...rule, updatedAt: now };
    return { customers: next, updatedAt: now };
  }, { assigned: unique.length, rule }, actor);
}

/** Takes the rule away from these customers, so they go back to "add settings". */
export function removeRule(customers: string[], actor?: { id: string; username: string }) {
  const unique = new Set(customers);
  return change((current, now) => ({
    customers: Object.fromEntries(Object.entries(current.customers).filter(([number]) => !unique.has(number))), updatedAt: now,
  }), { removed: unique.size }, actor);
}
