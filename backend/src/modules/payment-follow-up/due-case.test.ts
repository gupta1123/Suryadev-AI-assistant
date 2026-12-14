import assert from 'node:assert/strict';
import test from 'node:test';
import { allRows, rowsForIds } from '../../lib/all-rows.js';
import { findDueCase } from './due-case.js';

type Row = Record<string, any>;
const NOW = new Date('2026-12-14T06:00:00.000Z');
const approved = (raw: unknown) => (raw as Row).ok === true;

/** A database that, like the real one, never returns more than 1,000 rows. */
function database(cases: Row[], records: Row[]) {
  const asked: number[] = [];
  const from = (table: string) => {
    let rows = table === 'payment_follow_up_cases' ? [...cases] : [...records];
    let start = 0;
    let end = 999;
    const query: Row = {
      select: () => query,
      eq: (key: string, value: unknown) => { rows = rows.filter((row) => row[key] === value); return query; },
      lte: (key: string, value: string) => { rows = rows.filter((row) => row[key] <= value); return query; },
      in: (key: string, values: unknown[]) => { asked.push(values.length); rows = rows.filter((row) => values.includes(row[key])); return query; },
      order: () => query,
      range: (a: number, b: number) => { start = a; end = b; return query; },
      then: (resolve: (value: unknown) => void) => {
        const sorted = table === 'payment_follow_up_cases' ? rows.sort((a, b) => a.next_action_at.localeCompare(b.next_action_at) || a.id - b.id) : rows;
        resolve({ data: sorted.slice(start, Math.min(end + 1, start + 1000)), error: null });
      },
    };
    return query;
  };
  return { client: { from } as never, asked };
}

const due = (id: number, minutesAgo: number, status = 'active') => ({ id, invoice_id: id, status, next_action_at: new Date(NOW.getTime() - minutesAgo * 60_000).toISOString() });
const record = (id: number, ok = true) => ({ invoice_id: id, raw_data: { ok } });
const ids = (count: number) => Array.from({ length: count }, (_, index) => index + 1);

test('finds the one due reminder even when its record is far past the first 1,000', async () => {
  const db = database([due(5000, 5)], ids(5000).map((id) => record(id)));
  assert.equal((await findDueCase(db.client, NOW, approved))?.id, 5000);
});

test('with thousands due at once it takes the oldest', async () => {
  const db = database(ids(3000).map((id) => due(id, id)), ids(3000).map((id) => record(id)));
  assert.equal((await findDueCase(db.client, NOW, approved))?.id, 3000);
});

test('reminders that may not be sent do not block the ones behind them', async () => {
  const cases = ids(2500).map((id) => due(id, 5000 - id));
  const db = database(cases, ids(2500).map((id) => record(id, id === 2500)));
  assert.equal((await findDueCase(db.client, NOW, approved))?.id, 2500);
  assert.ok(db.asked.every((size) => size <= 100), 'never asks for more than 100 ids at once');
});

test('nothing due, not yet due, stopped, or none allowed gives nothing', async () => {
  assert.equal(await findDueCase(database([], []).client, NOW, approved), null);
  assert.equal(await findDueCase(database([due(1, -5), due(2, 5, 'paused')], [record(1), record(2)]).client, NOW, approved), null);
  assert.equal(await findDueCase(database(ids(200).map((id) => due(id, id)), ids(200).map((id) => record(id, false))).client, NOW, approved), null);
});

test('long lists are read completely, by page and by id', async () => {
  const data = ids(2345);
  assert.equal((await allRows(async (a, b) => ({ data: data.slice(a, b + 1), error: null }), 'x')).length, 2345);
  assert.equal((await rowsForIds(data, async (chunk) => ({ data: chunk, error: null }), 'x')).length, 2345);
  await assert.rejects(allRows(async () => ({ data: null, error: { message: 'down' } }), 'Cannot read'), /Cannot read: down/);
});
