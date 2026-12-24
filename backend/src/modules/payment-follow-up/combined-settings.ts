import { z } from 'zod';
import { auditUserId } from './settings.js';
import { updateSettingsSection } from '../../lib/settings-store.js';
import { getSupabaseServerClient } from '../../lib/supabase.js';

// Settings for combined reminders (one statement per customer). Everything that sends starts OFF.
// Which customers get them is the existing per-customer payment reminder switch; timing and the maximum are the
// existing reminder timing settings.
const KEY = 'combined_reminders';

/** The company's own account. It is never reminded, by either kind of reminder, whatever the settings say. */
const ALWAYS_EXCLUDED = ['4012'];

export const combinedSettingsSchema = z.object({
  enabled: z.boolean(),
  // True: a customer with money SAP has not matched to an invoice is not reminded at all.
  // False: that money is taken off the oldest invoices and the rest is reminded.
  holdUnmatched: z.boolean(),
  managerCopy: z.boolean(),
  // An invoice owing less than this many rupees is never reminded, by either kind of reminder. 0 means no minimum.
  minimumAmount: z.number().int().min(0).max(100_000_000),
  // Further customers that must never be reminded.
  excludedCustomers: z.array(z.string().regex(/^[A-Za-z0-9]{1,20}$/)).max(500),
}).strict();

/** A save carries only what changed, so a page left open for hours cannot put old values back. */
export const combinedChangeSchema = combinedSettingsSchema.partial();

/** stoppedReason: why the server switched sending off by itself, or null. */
export type CombinedSettings = z.infer<typeof combinedSettingsSchema> & { stoppedReason: string | null };

export const DEFAULT_COMBINED_SETTINGS: CombinedSettings = { enabled: false, holdUnmatched: true, managerCopy: false, minimumAmount: 10_000, excludedCustomers: [], stoppedReason: null };

/** True when an invoice owes less than the minimum and so is not eligible for a reminder. */
export function isBelowMinimum(amount: number, minimum: number): boolean {
  return minimum > 0 && amount < minimum - 0.005;
}

const record = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value);
const bare = (value: string) => value.replace(/^0+(?=\d)/, '');

export function isNeverRemind(customerNumber: string, excluded: string[] = []): boolean {
  return [...ALWAYS_EXCLUDED, ...excluded].some((item) => bare(item) === bare(customerNumber));
}

export function parseCombinedSettings(stored: unknown): CombinedSettings {
  if (!record(stored)) return { ...DEFAULT_COMBINED_SETTINGS };
  return {
    enabled: stored.enabled === true,
    // Anything other than an explicit "false" keeps the cautious choice.
    holdUnmatched: stored.holdUnmatched !== false,
    managerCopy: stored.managerCopy === true,
    // Missing or unreadable keeps the standard minimum, so an old saved record is not left without one.
    minimumAmount: typeof stored.minimumAmount === 'number' && Number.isFinite(stored.minimumAmount) && stored.minimumAmount >= 0
      ? Math.round(stored.minimumAmount) : DEFAULT_COMBINED_SETTINGS.minimumAmount,
    excludedCustomers: Array.isArray(stored.excludedCustomers) ? stored.excludedCustomers.map(String) : [],
    stoppedReason: typeof stored.stoppedReason === 'string' ? stored.stoppedReason : null,
  };
}

export async function getCombinedSettings(): Promise<CombinedSettings> {
  const { data, error } = await getSupabaseServerClient().from('system_settings').select('settings').eq('id', 1).maybeSingle();
  if (error) throw new Error('Unable to read combined reminder settings');
  return parseCombinedSettings(record(data?.settings) ? data.settings[KEY] : undefined);
}

export async function saveCombinedSettings(change: Partial<CombinedSettings>, actor?: { id: string; username: string }): Promise<CombinedSettings> {
  const { before, after } = await updateSettingsSection(KEY, (previous) => {
    const next = { ...parseCombinedSettings(previous), ...change };
    if (change.enabled === true) next.stoppedReason = null;
    return next;
  });
  const saved = parseCombinedSettings(after);
  console.log(`Combined reminder settings changed by ${actor?.username ?? 'the server'}: ${JSON.stringify(change)}`);
  const { error } = await getSupabaseServerClient().from('audit_logs').insert({
    actor_type: actor ? 'user' : 'system', actor_user_id: actor ? auditUserId(actor.id) : null, action: 'combined_reminder_settings_changed',
    entity_type: 'system_settings', entity_id: '1', before_data: parseCombinedSettings(before), after_data: saved,
    metadata: actor ? { username: actor.username } : {},
  });
  if (error) console.error('Could not write the audit log for combined reminder settings:', error.message);
  return saved;
}
