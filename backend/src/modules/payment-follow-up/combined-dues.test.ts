import assert from 'node:assert/strict';
import test from 'node:test';
import { applyUnmatched, inSendingWindow, isDue, stillToRemind } from './combined-dues.js';
import { DEFAULT_COMBINED_SETTINGS, isBelowMinimum, isNeverRemind, parseCombinedSettings } from './combined-settings.js';

const invoice = (number: string, amount: number, dueDate: string) => ({ invoiceNumber: number, amount, invoiceDate: '2025-04-01', dueDate });
const owed = [invoice('B', 200, '2026-02-01'), invoice('A', 100, '2026-01-01'), invoice('C', 300, '2026-03-01')];

test('with no unmatched money every invoice stays, oldest first', () => {
  assert.deepEqual(applyUnmatched(owed, 0, true).invoices.map((row) => row.invoiceNumber), ['A', 'B', 'C']);
});

test('by default any unmatched money holds the whole customer', () => {
  const result = applyUnmatched(owed, 50, true);
  assert.deepEqual(result.invoices, []);
  assert.match(result.holdReason!, /₹50 received from this customer/);
});

test('with holding off, unmatched money comes off the oldest invoices', () => {
  const result = applyUnmatched(owed, 150, false);
  assert.deepEqual(result.invoices.map((row) => [row.invoiceNumber, row.amount]), [['B', 150], ['C', 300]]);
  assert.equal(result.holdReason, null);
});

test('unmatched money that covers everything sends nothing', () => {
  const result = applyUnmatched(owed, 1000, false);
  assert.deepEqual(result.invoices, []);
  assert.match(result.holdReason!, /covers everything/);
});

test('invoices handled elsewhere are left out', () => {
  assert.deepEqual(stillToRemind(owed, new Set(['C', 'A'])).map((row) => row.invoiceNumber), ['B']);
});

test('sending hours are 10 am to 7 pm in India', () => {
  assert.equal(inSendingWindow(Date.parse('2026-12-14T04:29:00.000Z')), false);
  assert.equal(inSendingWindow(Date.parse('2026-12-14T04:30:00.000Z')), true);
  assert.equal(inSendingWindow(Date.parse('2026-12-14T13:30:00.000Z')), false);
});

test('the first round waits after switching on; later ones count calendar days, at least one', () => {
  const base = { switchedOnAt: '2026-12-14T05:00:00.000Z', firstDelaySeconds: 120, repeatDelaySeconds: 86_400 };
  const at = (value: string, lastAttemptAt: string | null = null, extra = {}) => isDue({ ...base, ...extra, now: Date.parse(value), lastAttemptAt });
  assert.equal(at('2026-12-14T05:01:00.000Z'), false);
  assert.equal(at('2026-12-14T05:02:00.000Z'), true);
  assert.equal(at('2026-12-15T04:30:00.000Z', '2026-12-14T09:00:00.000Z'), true);
  assert.equal(at('2026-12-14T12:00:00.000Z', '2026-12-14T05:00:00.000Z', { repeatDelaySeconds: 60 }), false);
  assert.equal(at('2026-12-20T05:00:00.000Z', '2026-12-14T05:00:00.000Z', { repeatDelaySeconds: 7 * 86_400 }), false);
  assert.equal(at('2026-12-21T05:00:00.000Z', '2026-12-14T05:00:00.000Z', { repeatDelaySeconds: 7 * 86_400 }), true);
  assert.equal(at('2026-12-14T06:00:00.000Z', null, { switchedOnAt: '' }), false);
});

test('nothing stored means off, holding and no manager copy; the company account is always excluded', () => {
  assert.deepEqual(parseCombinedSettings(undefined), DEFAULT_COMBINED_SETTINGS);
  assert.deepEqual(DEFAULT_COMBINED_SETTINGS, { enabled: false, holdUnmatched: true, managerCopy: false, minimumAmount: 10_000, excludedCustomers: [], stoppedReason: null });
  assert.equal(isNeverRemind('0000004012'), true);
  assert.equal(parseCombinedSettings({ enabled: 'yes', holdUnmatched: 'no' }).enabled, false);
  assert.equal(parseCombinedSettings({ enabled: 'yes', holdUnmatched: 'no' }).holdUnmatched, true);
});

test('the minimum is 10,000 unless saved, 0 means none, and exactly the minimum is allowed', () => {
  assert.equal(parseCombinedSettings({ enabled: true }).minimumAmount, 10_000);
  assert.equal(parseCombinedSettings({ minimumAmount: 20_000 }).minimumAmount, 20_000);
  assert.equal(parseCombinedSettings({ minimumAmount: 0 }).minimumAmount, 0);
  assert.equal(parseCombinedSettings({ minimumAmount: 'lots' }).minimumAmount, 10_000);
  assert.equal(parseCombinedSettings({ minimumAmount: -5 }).minimumAmount, 10_000);
  assert.equal(isBelowMinimum(9_999.99, 10_000), true);
  assert.equal(isBelowMinimum(10_000, 10_000), false);
  assert.equal(isBelowMinimum(1, 0), false);
});
