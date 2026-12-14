import test from 'node:test';
import assert from 'node:assert/strict';
import { changeHost, consent, day, recent, saveSummary, setHistory } from '../core/history.ts';
import { mergeDaily, readDaily, validTotals } from '../core/daily.ts';

const totals = { calls: 10, bytes: 120, dbBytes: 20, localBytes: 90, sessionBytes: 10, failures: 1, unknown: 2, durationMs: 200,
  indexedDB: 2, localStorage: 5, sessionStorage: 3, repeats: 3, candidateBytes: 50,
  adjusted: 0, lightSessions: 0, pilotSessions: 0, paused: 0, limited: 0 };
const first = crypto.randomUUID();
const second = crypto.randomUUID();
const save = (url, token, data, id = first, final = true) => saveSummary(url, token, data, id, day(), final);

test('legacy totals stay separate from partial v2 coverage and corrupt data is preserved', () => {
  const legacy = { calls: 3, bytes: 44, failures: 1, unknown: 1, sessions: 2 };
  assert.equal(readDaily(legacy).detail, null);
  const next = mergeDaily(legacy, first, totals, true);
  assert.equal(next.legacySessions, 2);
  assert.equal(next.calls, 13);
  assert.deepEqual(next.detail, totals);
  assert.equal(mergeDaily({ ...legacy, version: 7 }, first, totals, true), null);
});

test('v0.10 detail and pending checkpoints count as detailed sessions', () => {
  const row = mergeDaily(undefined, first, totals, false);
  delete row.detail.lightSessions;
  delete row.open[first].lightSessions;
  const closed = mergeDaily(row, first, totals, true);
  assert.equal(closed.detail.lightSessions, 0);
  assert.equal(closed.calls, totals.calls);
  const mixed = mergeDaily(closed, second, { ...totals, lightSessions: 1, repeats: 0, candidateBytes: 0 }, true);
  assert.equal(mixed.detail.lightSessions, 1);
  assert.equal(mixed.sessions, 2);
});

test('interleaved checkpoints, retries and late messages are idempotent', () => {
  const a = mergeDaily(undefined, first, totals, false);
  assert.equal(mergeDaily(a, first, totals, false), null);
  const b = mergeDaily(a, second, totals, true);
  const more = { ...totals, calls: 12, localStorage: 7, bytes: 130, localBytes: 100 };
  const c = mergeDaily(b, first, more, false);
  assert.equal(mergeDaily(c, first, totals, false), null);
  const d = mergeDaily(c, first, more, true);
  assert.equal(d.sessions, 2);
  assert.equal(d.calls, 22);
  assert.equal(d.bytes, 250);
  assert.equal(d.detail.localStorage, 12);
  assert.deepEqual(d.open, {});
  assert.equal(mergeDaily(d, first, totals, false), null);
  assert.equal(mergeDaily(d, first, totals, true), null);
});

test('checkpoint journal stays bounded and retired sessions cannot double count acknowledged totals', () => {
  let row = mergeDaily(undefined, first, totals, false);
  for (let i = 0; i < 100; i++) row = mergeDaily(row, crypto.randomUUID(), totals, false);
  assert.equal(row.calls, 1010);
  assert.equal(row.partial, 85);
  assert.equal(Object.keys(row.open).length, 16);
  assert.equal(row.closed.length, 32);
  assert.equal(mergeDaily(row, first, totals, true, true), null);
});

test('local calendar includes today and the last 29 days across a leap day', () => {
  const today = new Date(2024, 2, 29, 23);
  assert.equal(day(-29, today), '2024-02-29');
  assert.ok(recent('daily:2024-02-29:example.org', today));
  assert.ok(!recent('daily:2024-02-28:example.org', today));
  assert.ok(!recent('daily:2024-03-30:example.org', today));
});

test('only bounded numeric totals for nonempty sessions are accepted', () => {
  assert.ok(validTotals(totals));
  for (const item of [{ calls: 0, failures: 0, unknown: 0 }, { unknown: 11 }, { failures: -1 },
    { bytes: Infinity }, { bytes: 0.1 }, { bytes: 4e12 }, { content: 'private' }]) {
    assert.equal(validTotals({ ...totals, ...item }), false);
  }
});

test('history uses host totals and invalidates pending summaries on clear or disable', async t => {
  const data = { language: 'en' };
  const writes = [];
  globalThis.browser = { storage: { local: {
    get: async keys => keys === null ? { ...data } :
      Object.fromEntries([].concat(keys).map(k => [k, data[k]])),
    set: async values => { writes.push(values); Object.assign(data, values); },
    remove: async keys => { for (const k of [].concat(keys)) delete data[k]; },
  } } };
  t.after(() => { delete globalThis.browser; });
  const url = 'https://example.org:8443/private?query=test';
  assert.equal(await save(url, 'missing', totals), false);
  assert.equal(writes.length, 0);
  await setHistory('enable');
  const token = data[consent];
  const expired = 'daily:' + day(-30) + ':example.org';
  data[expired] = { ...totals, sessions: 1 };
  assert.ok(await save(url, token, totals));
  assert.ok(await save('http://example.org/', token, totals, second));
  assert.equal(writes.length, 3);
  const item = data['daily:' + day() + ':example.org'];
  assert.deepEqual([item.sessions, item.calls, item.bytes, item.failures, item.unknown], [2, 20, 240, 2, 4]);
  assert.equal(data[expired], undefined);
  assert.equal(await save(url, token, totals), false);
  assert.equal(writes.length, 3);
  const epochs = {};
  browser.storage.session = { get: async () => epochs, set: async values => Object.assign(epochs, values) };
  const other = 'https://other.org/';
  const old = crypto.randomUUID();
  assert.ok(await save(other, token, totals, old, false));
  assert.equal(await changeHost('other.org/path', 'delete'), false);
  assert.ok(await changeHost('other.org', 'delete'));
  assert.equal(await save(other, token, totals, old), false);
  assert.equal(await save(other, token, totals, crypto.randomUUID()), false);
  assert.ok(await save(url, token, totals, crypto.randomUUID()));
  assert.ok(await changeHost('other.org', 'exclude'));
  const fresh = token + '/' + epochs['epoch:other.org'];
  assert.equal(await save(other, fresh, totals), false);
  assert.ok(await changeHost('other.org', 'allow'));
  assert.equal(await save(other, token, totals), false);
  assert.ok(await save(other, fresh, totals));
  await setHistory('clear');
  assert.equal(await save(url, token, totals), false);
  const current = data[consent];
  assert.deepEqual(data, { language: 'en', [consent]: current });
  assert.ok(await save(url, current, totals));
  await setHistory('disable');
  assert.equal(await save(url, current, totals), false);
  assert.deepEqual(data, { language: 'en' });
});
