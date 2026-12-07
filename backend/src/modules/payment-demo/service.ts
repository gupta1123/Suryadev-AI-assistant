// Switching test reminders on and off, and the 15-minute sending loop. Everything it touches is passed in,
// so it can be tested without SAP, the database or WhatsApp. It never writes to the live customer,
// invoice or journey tables: its only storage is the small state object behind `store`.
import { randomUUID } from 'node:crypto';
import { HttpError } from '../../lib/http.js';
import type { Msg91PaymentReminderInput, Msg91SendResult } from '../invoice-delivery/msg91-client.js';
import { formatInvoiceAmount, formatInvoiceDate, formatPhone } from '../invoice-delivery/policy.js';
import {
  DEMO_CLAIM_STALE_MS, DEMO_EARLIEST_START, DEMO_INTERVAL_MS, DEMO_LIMIT_RANGE, DEMO_WATCH_MS, headerStop, judge, stoppedRun, withLog,
  type DemoAccounting, type DemoHeader, type DemoRun, type DemoSettings, type DemoState,
} from './domain.js';
import { DEMO_DOCUMENT_TYPE, type DemoCustomer, type DemoSap } from './sap.js';

export type DemoStore = {
  read(): Promise<DemoState>;
  /** Applies the change atomically and returns the saved state. The change may be applied more than once. */
  update(change: (state: DemoState) => DemoState): Promise<DemoState>;
};

export type DemoSettingsStore = {
  read(): Promise<DemoSettings>;
  update(change: (settings: DemoSettings) => DemoSettings): Promise<DemoSettings>;
};

export type DemoSender = (input: Msg91PaymentReminderInput, beforeSend: () => Promise<void>) => Promise<Msg91SendResult>;

export type DemoDependencies = {
  /** Reasons the demo cannot be used yet, in plain words. Empty means ready. */
  problems(): string[];
  /** Used until someone chooses a start date: invoices created within this many days are listed. */
  recentDays: number;
  /** Used until someone chooses a limit: the most recent invoices listed. Anything switched on stays listed regardless. */
  maxListed: number;
  settings: DemoSettingsStore;
  /** Invoices always listed, even when older than the window. */
  alwaysListed: string[];
  /** Team numbers (digits with country code). A number from test SAP is used only if it is one of these. */
  recipients: string[];
  teamName: string;
  sap(): DemoSap;
  store: DemoStore;
  send: DemoSender;
  now?: () => number;
  audit?: (action: string, invoice: string, username: string | null) => Promise<void>;
};

export type DemoActor = { id: string; username: string } | undefined;

export function createDemoService(deps: DemoDependencies) {
  const now = deps.now ?? Date.now;
  const iso = (at = now()) => new Date(at).toISOString();
  const watchedAt = new Map<string, number>();
  let ticking = false;

  function assertReady() {
    const problems = deps.problems();
    if (problems.length) throw new HttpError(409, problems.join(' '));
  }
  const defaultStart = () => new Date(now() - deps.recentDays * 86_400_000 + 19_800_000).toISOString().slice(0, 10);
  const today = () => new Date(now() + 19_800_000).toISOString().slice(0, 10);
  async function window() {
    const chosen = await deps.settings.read();
    return { since: chosen.startDate ?? defaultStart(), limit: chosen.maxListed ?? deps.maxListed, chosen };
  }
  /** An invoice is offered if it is a recent ordinary invoice, or one the demo has already handled or been told to keep. */
  function isListed(header: DemoHeader, state: DemoState, since: string): boolean {
    if (state[header.billingDocument] || deps.alwaysListed.includes(header.billingDocument)) return true;
    return header.billingDocumentType === DEMO_DOCUMENT_TYPE && header.creationDate >= since;
  }

  async function look(invoice: string, header?: DemoHeader | null) {
    const sap = deps.sap();
    const found = header === undefined ? (await sap.headers([invoice])).get(invoice) ?? null : header;
    const accounting: DemoAccounting = found && !headerStop(found)
      ? await sap.accounting(found)
      : { ok: false, reason: 'not needed' };
    return { sap, header: found, accounting };
  }

  /** The number reminders go to is the customer's own number in test SAP. Nobody picks it. */
  function numberFor(customer: DemoCustomer): { to: string } | { to: null; why: string } {
    const to = customer.phones.find((phone) => deps.recipients.includes(phone));
    if (to) return { to };
    return { to: null, why: customer.phones.length ? 'The phone number in test SAP is not a team number' : 'Test SAP has no phone number for this customer' };
  }

  /** Sends the reminder that is due for one invoice, if it should still go out. */
  async function sendDue(invoice: string): Promise<void> {
    const claim = randomUUID();
    const claimedAt = now();
    const claimed = await deps.store.update((state) => {
      const run = state[invoice];
      if (!run?.enabled || !run.nextAt || Date.parse(run.nextAt) > claimedAt) return state;
      if (run.claim && claimedAt - Date.parse(run.claim.at) < DEMO_CLAIM_STALE_MS) return state;
      const interrupted = run.claim
        ? withLog(run, { at: iso(claimedAt), kind: 'unknown', detail: 'The previous send was interrupted; check the phone' })
        : run;
      // The next time is saved before anything is sent, so a restart can never cause a burst of repeats.
      return { ...state, [invoice]: { ...interrupted, claim: { id: claim, at: iso(claimedAt) }, nextAt: iso(claimedAt + DEMO_INTERVAL_MS) } };
    });
    const run = claimed[invoice];
    if (run?.claim?.id !== claim) return;

    const finish = (change: (current: DemoRun) => DemoRun) => deps.store.update((state) => {
      const current = state[invoice];
      return current ? { ...state, [invoice]: change(current) } : state;
    });
    // Only the holder of the claim may release it or stop the run; a manual stop or restart wins.
    const mine = (change: (current: DemoRun) => DemoRun) => finish((current) => (current.claim?.id === claim ? change(current) : current));
    const hold = (detail: string) => mine((current) => withLog({ ...current, claim: null }, { at: iso(), kind: 'held', detail }));

    try {
      const { sap, header, accounting } = await look(invoice);
      if (header && header.soldToParty !== run.customerNumber) {
        return void await hold('SAP now shows a different customer for this invoice number');
      }
      const verdict = judge(header, accounting, run.unlinkedBaseline);
      if (verdict.action === 'stop') {
        return void await mine((current) => stoppedRun(current, verdict.reason, iso(), null, verdict.note));
      }
      if (verdict.action === 'wait') return void await hold(verdict.note);

      const customer = await sap.customer(header!.soldToParty);
      const number = numberFor(customer);
      if (number.to === null) return void await hold(number.why);
      const result = await deps.send({
        recipient: number.to,
        customerName: customer.name,
        outstandingAmount: formatInvoiceAmount(verdict.amount),
        billingDocument: invoice,
        billingDocumentDate: formatInvoiceDate(header!.billingDocumentDate),
        teamName: deps.teamName,
      }, async () => {
        const latest = (await deps.store.read())[invoice];
        if (!latest?.enabled || latest.claim?.id !== claim) throw new Error('Reminders were stopped before this message left');
        if (deps.problems().length) throw new Error('The test demo was switched off before this message left');
      });
      const at = iso();
      const to = formatPhone(number.to);
      await finish((current) => {
        const sameRun = current.enabledAt === run.enabledAt;
        if (!sameRun) return current;
        const logged = withLog(current, result.ok
          ? { at, kind: 'sent', amount: verdict.amount, detail: `Sent to ${to}`, ...(result.providerRequestId ? { requestId: result.providerRequestId } : {}) }
          : result.ambiguous
            ? { at, kind: 'unknown', amount: verdict.amount, detail: `No answer from WhatsApp provider for ${to}; check the phone` }
            : { at, kind: 'failed', amount: verdict.amount, detail: `WhatsApp provider refused the message (HTTP ${result.statusCode})` });
        return { ...logged, recipient: number.to, sentCount: logged.sentCount + (result.ok ? 1 : 0), claim: logged.claim?.id === claim ? null : logged.claim };
      });
    } catch (error) {
      await hold(error instanceof Error ? error.message : 'Unknown error');
    }
  }

  /** Stops running invoices that SAP now shows as paid or cancelled, without waiting for the next message. */
  async function watchPayments(state: DemoState): Promise<void> {
    const at = now();
    const running = Object.keys(state).filter((invoice) => state[invoice]?.enabled && at - (watchedAt.get(invoice) ?? 0) >= DEMO_WATCH_MS);
    if (!running.length) return;
    running.forEach((invoice) => watchedAt.set(invoice, at));
    const headers = await deps.sap().headers(running);
    for (const invoice of running) {
      const header = headers.get(invoice);
      if (!header || header.soldToParty !== state[invoice]!.customerNumber) continue;
      let stop = headerStop(header);
      if (!stop) {
        const verdict = judge(header, await deps.sap().accounting(header));
        stop = verdict.action === 'stop' ? verdict : null;
      }
      if (!stop) continue;
      const found = stop;
      await deps.store.update((latest) => {
        const run = latest[invoice];
        return run?.enabled ? { ...latest, [invoice]: stoppedRun(run, found.reason, iso(), null, found.note) } : latest;
      });
    }
  }

  async function tick(): Promise<void> {
    if (ticking || deps.problems().length) return;
    ticking = true;
    try {
      const state = await deps.store.read();
      if (!Object.values(state).some((run) => run.enabled)) return;
      await watchPayments(state).catch((error) => console.error('Test demo payment check failed', error));
      const latest = await deps.store.read();
      for (const invoice of Object.keys(latest)) {
        const run = latest[invoice];
        if (run?.enabled && run.nextAt && Date.parse(run.nextAt) <= now()) await sendDue(invoice);
      }
    } finally {
      ticking = false;
    }
  }

  async function enable(invoice: string, actor: DemoActor) {
    assertReady();
    const state = await deps.store.read();
    if (state[invoice]?.enabled) throw new HttpError(409, 'Reminders are already running for this invoice');
    const { sap, header, accounting } = await look(invoice);
    if (!header || !isListed(header, state, (await window()).since)) throw new HttpError(404, 'This invoice is not one of the recent test invoices');
    const verdict = judge(header, accounting);
    if (verdict.action !== 'send') throw new HttpError(409, `No reminder can start: ${verdict.note}`);
    const number = numberFor(await sap.customer(header!.soldToParty));
    if (number.to === null) throw new HttpError(409, `No reminder can start: ${number.why}`);
    const recipient = number.to;
    const at = iso();
    const by = actor?.username ?? null;
    let started = false;
    await deps.store.update((state) => {
      const previous = state[invoice];
      started = !previous?.enabled;
      if (!started) return state;
      const run: DemoRun = {
        enabled: true, recipient, customerNumber: header!.soldToParty, enabledAt: at, enabledBy: by, nextAt: at,
        sentCount: 0, unlinkedBaseline: accounting.ok ? accounting.unlinkedCredit : 0, stopped: null, claim: null,
        log: previous?.log ?? [],
      };
      return { ...state, [invoice]: withLog(run, { at, kind: 'started', detail: `Switched on, sending to ${formatPhone(recipient)}` }) };
    });
    if (!started) throw new HttpError(409, 'Reminders are already running for this invoice');
    watchedAt.set(invoice, now());
    await deps.audit?.('payment_demo_enabled', invoice, by);
    // The first message goes straight away; later ones follow every 15 minutes.
    await sendDue(invoice);
    return (await deps.store.read())[invoice]!;
  }

  /** Stopping always works, even if the demo or sending has since been switched off. */
  async function stop(invoices: string[] | 'all', actor: DemoActor): Promise<string[]> {
    const by = actor?.username ?? null;
    const at = iso();
    let stopped: string[] = [];
    await deps.store.update((state) => {
      stopped = [];
      const next = { ...state };
      for (const [invoice, run] of Object.entries(state)) {
        if (!run.enabled || (invoices !== 'all' && !invoices.includes(invoice))) continue;
        next[invoice] = stoppedRun(run, 'manual', at, by, `Stopped by ${by ?? 'a user'}`);
        stopped.push(invoice);
      }
      return stopped.length ? next : state;
    });
    for (const invoice of stopped) await deps.audit?.('payment_demo_stopped', invoice, by);
    return stopped;
  }

  async function overview() {
    const state = await deps.store.read();
    const problems = deps.problems();
    let sapError: string | null = null;
    const listed = new Map<string, DemoHeader>();
    let sap: DemoSap | null = null;
    let truncated = false;
    const view = await window();
    const owed = new Map<string, DemoAccounting>();
    try {
      sap = deps.sap();
      // New invoices show up by themselves: whatever SAP created recently, plus anything already in use.
      // One extra is asked for only to learn whether the limit cut something off.
      const found = await sap.recent(view.since, view.limit + 1);
      truncated = found.length > view.limit;
      for (const header of found.slice(0, view.limit)) listed.set(header.billingDocument, header);
      const extra = [...new Set([...Object.keys(state), ...deps.alwaysListed])].filter((invoice) => !listed.has(invoice));
      for (const [invoice, header] of await sap.headers(extra)) listed.set(invoice, header);
      for (const invoice of extra) if (!listed.has(invoice)) listed.set(invoice, null as never);
      // Paid and cancelled invoices are read too, for their due date. `judge` stops them before looking at amounts.
      for (const [invoice, answer] of await sap.accountingMany([...listed.values()].filter(Boolean))) owed.set(invoice, answer);
    } catch (error) {
      sapError = error instanceof Error ? error.message : 'Test SAP could not be read';
    }
    const order = [...listed.entries()].sort(([an, a], [bn, b]) => (b?.creationDate ?? '').localeCompare(a?.creationDate ?? '') || bn.localeCompare(an));
    const invoices = await Promise.all(order.map(async ([invoice, found]) => {
      const run = state[invoice] ?? null;
      const header = found ?? null;
      let customer = { name: '', phones: [] as string[] };
      const accounting: DemoAccounting = owed.get(invoice) ?? { ok: false, reason: 'not read' };
      if (sap && header) customer = await sap.customer(header.soldToParty).catch(() => ({ name: header.soldToParty, phones: [] }));
      const verdict = sapError
        ? { action: 'wait' as const, payment: 'unknown' as const, note: sapError }
        : judge(header, accounting, run?.enabled ? run.unlinkedBaseline : undefined);
      const number = header && customer.name ? numberFor(customer) : null;
      return {
        invoiceNumber: invoice,
        invoiceDate: header?.billingDocumentDate ?? null,
        customerNumber: header?.soldToParty ?? null,
        customerName: customer.name || null,
        amount: header?.gross ?? null,
        payment: verdict.payment,
        action: verdict.action,
        note: verdict.note,
        owed: verdict.action === 'send' ? verdict.amount : verdict.action === 'stop' ? 0 : null,
        dueDate: accounting.ok ? accounting.dueDate : null,
        paymentTerms: header?.paymentTerms || null,
        // Days from the invoice date to SAP's due date: what the payment terms allow.
        termDays: header && accounting.ok && accounting.dueDate
          ? Math.round((Date.parse(accounting.dueDate) - Date.parse(header.billingDocumentDate)) / 86_400_000)
          : null,
        unlinkedCredit: accounting.ok && verdict.action !== 'stop' ? accounting.unlinkedCredit : 0,
        recipient: number?.to ? formatPhone(number.to) : null,
        recipientProblem: number && number.to === null ? number.why : null,
        run: run && {
          enabled: run.enabled, recipient: formatPhone(run.recipient), nextAt: run.nextAt, sentCount: run.sentCount,
          enabledAt: run.enabledAt, stopped: run.stopped, log: [...run.log].reverse(),
        },
      };
    }));
    return {
      ready: problems.length === 0,
      problems,
      sapError,
      intervalMinutes: DEMO_INTERVAL_MS / 60_000,
      truncated,
      settings: {
        startDate: view.since,
        startDateChosen: view.chosen.startDate !== null,
        defaultStartDate: defaultStart(),
        maxListed: view.limit,
        maxListedChosen: view.chosen.maxListed !== null,
        defaultMaxListed: deps.maxListed,
        limitRange: DEMO_LIMIT_RANGE,
        earliestStartDate: DEMO_EARLIEST_START,
        today: today(),
      },
      invoices,
    };
  }

  /** `null` puts a choice back to the server's default. Only these two things can be changed. */
  async function saveSettings(change: { startDate: string | null; maxListed: number | null }, actor: DemoActor) {
    const { startDate, maxListed } = change;
    if (startDate !== null) {
      if (!/^\d{4}-\d{2}-\d{2}$/.test(startDate) || Number.isNaN(Date.parse(`${startDate}T00:00:00Z`))) throw new HttpError(400, 'Choose a real date');
      if (startDate < DEMO_EARLIEST_START) throw new HttpError(400, `The earliest date allowed is ${DEMO_EARLIEST_START}`);
      if (startDate > today()) throw new HttpError(400, 'The date cannot be in the future');
    }
    if (maxListed !== null && (!Number.isInteger(maxListed) || maxListed < DEMO_LIMIT_RANGE.min || maxListed > DEMO_LIMIT_RANGE.max)) {
      throw new HttpError(400, `Choose a number from ${DEMO_LIMIT_RANGE.min} to ${DEMO_LIMIT_RANGE.max}`);
    }
    await deps.settings.update(() => ({ startDate, maxListed }));
    await deps.audit?.('payment_demo_settings_changed', `${startDate ?? 'default'} / ${maxListed ?? 'default'}`, actor?.username ?? null);
    return overview();
  }

  return { overview, enable, stop, tick, saveSettings };
}
