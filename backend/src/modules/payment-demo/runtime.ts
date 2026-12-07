// Connects the test demo to server settings, the TEST SAP logins, WhatsApp and its own stored state.
import { env, isMsg91Configured, isSupabaseServiceConfigured, whatsappTestRecipients } from '../../config/env.js';
import { updateSettingsSection } from '../../lib/settings-store.js';
import { getSupabaseServerClient } from '../../lib/supabase.js';
import { sendPaymentReminderTemplate } from '../invoice-delivery/msg91-client.js';
import { SapODataClient } from '../invoice-delivery/sap-client.js';
import { parseDemoSettings, parseDemoState } from './domain.js';
import { guardedReader } from './guarded-reader.js';
import { createDemoSap } from './sap.js';
import { createDemoService, type DemoSettingsStore, type DemoStore } from './service.js';

const KEY = 'payment_demo';
const SETTINGS_KEY = 'payment_demo_settings';
const TICK_MS = 20_000;

const host = (url: string | undefined) => {
  try { return new URL(url ?? '').host; } catch { return ''; }
};

export function demoProblems(): string[] {
  const problems: string[] = [];
  if (!env.PAYMENT_DEMO_ENABLED) problems.push('The test demo is switched off on the server.');
  if (!isSupabaseServiceConfigured) problems.push('The database is not set up.');
  if (!host(env.PAYMENT_DEMO_SAP_BASE_URL) || !env.PAYMENT_DEMO_SAP_USERNAME || !env.PAYMENT_DEMO_SAP_PASSWORD) {
    problems.push('The test SAP invoice login is not set.');
  }
  if (!env.PAYMENT_DEMO_ACCOUNTING_USERNAME || !env.PAYMENT_DEMO_ACCOUNTING_PASSWORD) {
    problems.push('The test SAP accounting login is not set.');
  }
  // On the live deployment the demo must never point at the system the live app reads.
  if (env.DELIVERY_MODE === 'production' && host(env.PAYMENT_DEMO_SAP_BASE_URL) === host(env.SAP_API_BASE_URL)) {
    problems.push('The test demo is pointing at the live SAP system.');
  }
  if (!isMsg91Configured || !env.MSG91_SEND_ENABLED || !env.PAYMENT_FOLLOW_UP_SEND_ENABLED) {
    problems.push('WhatsApp reminder sending is off on the server.');
  }
  if (!whatsappTestRecipients.size) problems.push('No team phone numbers are set.');
  return problems;
}

const store: DemoStore = {
  async read() {
    const { data, error } = await getSupabaseServerClient().from('system_settings').select('settings').eq('id', 1).maybeSingle();
    if (error) throw new Error('Unable to read the test demo state');
    const settings = data?.settings as Record<string, unknown> | undefined;
    return parseDemoState(settings?.[KEY]);
  },
  async update(change) {
    const saved = await updateSettingsSection(KEY, (previous) => change(parseDemoState(previous)));
    return parseDemoState(saved.after);
  },
};

const settings: DemoSettingsStore = {
  async read() {
    const { data, error } = await getSupabaseServerClient().from('system_settings').select('settings').eq('id', 1).maybeSingle();
    if (error) throw new Error('Unable to read the test demo settings');
    return parseDemoSettings((data?.settings as Record<string, unknown> | undefined)?.[SETTINGS_KEY]);
  },
  async update(change) {
    const saved = await updateSettingsSection(SETTINGS_KEY, (previous) => change(parseDemoSettings(previous)));
    return parseDemoSettings(saved.after);
  },
};

const billing = guardedReader('test invoice login', () => new SapODataClient(
  env.PAYMENT_DEMO_SAP_BASE_URL, env.PAYMENT_DEMO_SAP_USERNAME, env.PAYMENT_DEMO_SAP_PASSWORD));
const accounting = guardedReader('test accounting login', () => new SapODataClient(
  env.PAYMENT_DEMO_SAP_BASE_URL, env.PAYMENT_DEMO_ACCOUNTING_USERNAME, env.PAYMENT_DEMO_ACCOUNTING_PASSWORD));
let sap: ReturnType<typeof createDemoSap> | undefined;

export const demoService = createDemoService({
  problems: demoProblems,
  recentDays: env.PAYMENT_DEMO_RECENT_DAYS,
  maxListed: env.PAYMENT_DEMO_MAX_LISTED,
  settings,
  alwaysListed: env.PAYMENT_DEMO_INVOICES.split(',').map((value) => value.trim()).filter((value) => /^[A-Za-z0-9]{1,20}$/.test(value)),
  recipients: [...whatsappTestRecipients],
  teamName: env.MSG91_TEMPLATE_TEAM_NAME,
  sap() {
    if (!host(env.PAYMENT_DEMO_SAP_BASE_URL) || !env.PAYMENT_DEMO_SAP_USERNAME || !env.PAYMENT_DEMO_SAP_PASSWORD) {
      throw new Error('The test SAP invoice login is not set.');
    }
    sap ??= createDemoSap(billing, accounting);
    return sap;
  },
  store,
  send: sendPaymentReminderTemplate,
  async audit(action, invoice, username) {
    await getSupabaseServerClient().from('audit_logs').insert({
      actor_type: 'user', actor_user_id: null, action, entity_type: 'system_settings', entity_id: '1',
      metadata: { username, test_invoice: invoice },
    });
  },
});

let timer: NodeJS.Timeout | undefined;

export function startPaymentDemoScheduler(): void {
  if (timer || !env.PAYMENT_DEMO_ENABLED) return;
  const run = () => { void demoService.tick().catch((error) => console.error('Test demo reminder run failed', error)); };
  timer = setInterval(run, TICK_MS);
  timer.unref();
  run();
}

export function stopPaymentDemoScheduler(): void {
  if (timer) clearInterval(timer);
  timer = undefined;
}
