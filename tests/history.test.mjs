import test from 'node:test';
import assert from 'node:assert/strict';
import { consent, day, recent, saveSummary, setHistory, validTotals } from '../core/history.ts';

const totals = { calls: 10, bytes: 120, failures: 1, unknown: 2 };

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
  assert.equal(await saveSummary(url, 'missing', totals), false);
  assert.equal(writes.length, 0);
  await setHistory('enable');
  const token = data[consent];
  const expired = 'daily:' + day(-30) + ':example.org';
  data[expired] = { ...totals, sessions: 1 };
  assert.ok(await saveSummary(url, token, totals));
  assert.ok(await saveSummary('http://example.org/', token, totals));
  assert.equal(writes.length, 3);
  assert.deepEqual(data, { language: 'en', [consent]: token,
    ['daily:' + day() + ':example.org']: { sessions: 2, calls: 20, bytes: 240, failures: 2, unknown: 4 } });
  await setHistory('clear');
  assert.equal(await saveSummary(url, token, totals), false);
  const current = data[consent];
  assert.deepEqual(data, { language: 'en', [consent]: current });
  assert.ok(await saveSummary(url, current, totals));
  await setHistory('disable');
  assert.equal(await saveSummary(url, current, totals), false);
  assert.deepEqual(data, { language: 'en' });
});
