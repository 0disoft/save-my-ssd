import test from 'node:test';
import assert from 'node:assert/strict';
import { decision,limitCache } from '../core/history-limits.ts';
import { dayKeys,originPrefix } from '../core/history-schema.ts';
import { regression } from '../core/impact.ts';
import { draftPolicy } from '../adapters/chatgpt.ts';
import { grant, cycleKey } from '../core/registry.ts';
import { adaptiveLimit, changeHost, consent, day, recent, persistBatch, persist, saveError, saveSummary, setHistory, pruneHistory } from '../core/history.ts';
import { mergeDaily, readDaily, validTotals, tracked, markCheckpoint } from '../core/daily.ts';

const totals = { calls: 10, bytes: 120, dbBytes: 20, localBytes: 90, sessionBytes: 10, failures: 1, unknown: 2, durationMs: 200,
  indexedDB: 2, localStorage: 5, sessionStorage: 3, repeats: 3, candidateBytes: 50,
  adjusted: 0, lightSessions: 0, pilotSessions: 0, paused: 0, limited: 0 };
const current = { ...totals, completed: 9, dbCompletedBytes: 15, localCompletedBytes: 80,
  completedUnknown: 1, equalityUnknown: 3, unchanged: 1 };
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
  assert.ok(validTotals(current));
  for (const item of [{ completed: 10 }, { dbCompletedBytes: 21 }, { completedUnknown: 3 }, { calls: 0, failures: 0, unknown: 0 }, { unknown: 11 }, { failures: -1 },
    { bytes: Infinity }, { bytes: 0.1 }, { bytes: 4e12 }, { content: 'private' }]) {
    assert.equal(validTotals({ ...current, ...item }), false);
  }
});

function fixture(t, data) {
  const epochs = {};
  function storage(values) {
    return {
      get: async keys => keys === null ? { ...values } :
        Object.fromEntries([].concat(keys).filter(k => Object.hasOwn(values, k)).map(k => [k, values[k]])),
      set: async entry => Object.assign(values, entry),
      remove: async keys => { for (const k of [].concat(keys)) delete values[k]; },
    };
  }
  globalThis.browser = { storage: { local: storage(data), session: storage(epochs) } };
  t.after(() => { delete globalThis.browser; });
  return epochs;
}

test('disable retries a partial deletion before re-enabling can expose old history', async t => {
  const data = { language: 'en' };
  fixture(t, data);
  await setHistory('enable');
  const token = data[consent] + '//';
  const url = 'https://example.org';
  assert.ok(await save(url, token, current));
  const local = browser.storage.local;
  const remove = local.remove;
  const states = [];
  local.remove = async keys => {
    if (Array.isArray(keys)) {
      states.push(data[consent]);
      if (states.length === 1) {
        await remove(keys[0]);
        throw Error('interrupted deletion');
      }
    }
    return remove(keys);
  };
  assert.equal(await setHistory('disable'), true);
  assert.deepEqual(states, [undefined, undefined]);
  assert.deepEqual(data, { language: 'en' });
  await setHistory('enable');
  assert.equal(await save(url, token, current, second), false);
});

test('persistent cleanup failure is reported after one retry with recording still off', async t => {
  const data = {};
  const session = fixture(t, data);
  await setHistory('enable');
  assert.ok(await save('https://example.org', data[consent] + '//', current));
  session[saveError] = true;
  let attempts = 0;
  browser.storage.local.getKeys = async () => {
    attempts++;
    throw Error('inventory unavailable');
  };
  await assert.rejects(setHistory('disable'), /inventory unavailable/);
  assert.equal(attempts, 2);
  assert.equal(data[consent], undefined);
  assert.equal(session[saveError], true);
});

test('failed host inventory preserves the active observation and exclusion state', async t => {
  const data = {};
  const session = fixture(t, data);
  await setHistory('enable');
  const token = data[consent] + '//';
  const local = browser.storage.local;
  const read = local.get;
  for (const action of ['delete', 'exclude']) {
    local.get = async keys => {
      if (keys !== null) throw Error('mapping read failed');
      return read(keys);
    };
    await assert.rejects(changeHost('example.org', action), /mapping read failed/);
    local.get = read;
    assert.equal(session['epoch:example.org'], undefined);
    assert.equal(data['exclude:example.org'], undefined);
  }
  assert.ok(await save('https://example.org', token, current));
});

test('origin totals are isolated and late reports cannot undo exact or host deletion', async t => {
  const data = { language: 'en' };
  const epochs = fixture(t, data);
  const origin = 'https://example.org:8443';
  const url = origin + '/private?query=test';
  const other = 'http://example.org';
  assert.equal(await save(url, 'missing', current), false);
  await setHistory('enable');
  const token = data[consent] + '//';
  const expired = 'daily:' + day(-30) + ':example.org';
  const legacy = 'daily:' + day() + ':example.org';
  data[legacy] = data[expired] = { sessions: 1, bytes: 44, calls: 2, unknown: 0, failures: 0 };
  await pruneHistory();
  assert.equal(data[expired], undefined);
  assert.ok(await save(url, token, current));
  assert.ok(await save(other, token, current, second));
  assert.equal(await save(url, token, current), false);
  const mapping = address => data['v1:origin:' + address];
  const row = address => data['v1:daily:' + day() + ':' + mapping(address)];
  assert.notEqual(mapping(origin), mapping(other));
  assert.equal(row(origin).calls, 10);
  assert.equal(row(other).version, 3);
  assert.doesNotMatch(JSON.stringify(data), /private|query/);
  assert.equal(await changeHost(url, 'delete'), false);
  assert.ok(await changeHost(origin, 'exclude'));
  assert.equal(mapping(origin), undefined);
  assert.ok(row(other));
  assert.ok(data[legacy]);
  assert.ok(await changeHost(origin, 'allow'));
  assert.equal(await save(url, token, current), false);
  const fresh = token + epochs['epoch:' + origin];
  assert.ok(await save(url, fresh, current));
  assert.ok(await changeHost('example.org', 'exclude'));
  assert.equal(data[legacy], undefined);
  assert.equal(mapping(other), undefined);
  assert.equal(mapping(origin), undefined);
  assert.equal(await save(url, fresh, current), false);
  assert.ok(await changeHost('example.org', 'allow'));
  assert.equal(await save(other, token, current), false);
  const renewed = data[consent] + '/' + epochs['epoch:example.org'] + '/';
  assert.ok(await save(other, renewed, current));
  await setHistory('clear');
  assert.equal(await save(other, renewed, current), false);
  await setHistory('disable');
  assert.deepEqual(data, { language: 'en' });
});

test('migration resumes each interrupted stage and recovery never restores old grants or consent', async t => {
  const { migrate } = await import('../core/migration.ts');
  const key = 'auto:https://chatgpt.com';
  for (const stop of [1, 2, 3, 4]) {
    const data = { [key]: 'optimize@draft-pilot/2', 'paused:https://chatgpt.com': true,
      'exclude:example.org': true, historyConsent: crypto.randomUUID(), language: 'en' };
    fixture(t, data);
    const local = browser.storage.local;
    let writes = 0;
    for (const method of ['set', 'remove']) {
      const original = local[method];
      local[method] = async value => {
        await original(value);
        if (++writes === stop) throw Error('worker suspended');
      };
    }
    await assert.rejects(migrate());
    await migrate();
    assert.equal(data.historyConsent, undefined);
    assert.equal(data[consent], undefined);
    assert.deepEqual(data[key], { monitoring: 'detailed', grants: [], review: true });
    assert.equal(data['paused:https://chatgpt.com'], true);
    assert.equal(data['exclude:example.org'], true);
    await setHistory('enable');
    data[key].grants.push('draft-pilot/2/new-chat/delay-draft');
    await migrate(true);
    assert.equal(data[consent], undefined);
    assert.deepEqual(data[key].grants, []);
  }
});

test('only repeated paired days lock the grant, revoking timing but retaining monitoring and surviving clear', async t => {
  const approval = 'draft-pilot/2/new-chat/delay-draft', lock = 'v1:block:' + approval;
  const origin = 'https://chatgpt.com', auto = 'auto:' + origin;
  const data = { [auto]: { monitoring: 'detailed', grants: [approval] } };
  fixture(t, data);
  await setHistory('enable');
  const send = async (offset, timing, failures, engine = 'chrome', cycle = '', other = 0) => {
    const values = { ...current, calls: 28, indexedDB: 20, failures: failures + other, completed: 28 - failures - other,
      pilotSessions: +timing, adjusted: +timing };
    assert.equal(await saveSummary(origin + '/', data[consent] + '//', values, crypto.randomUUID(),
      day(offset), true, false, { inputs: 0, writes: 20 - failures, idle: 0, requests: 20,
        failed: failures, targetBytes: 10, missing: 0 }, engine, undefined, approval + '@' + cycle), true);
  };
  await send(-3, false, 0);
  await send(-3, true, 2, 'firefox');
  await send(-2, false, 2);
  await send(-2, true, 2);
  await send(-1, false, 0);
  await send(-1, true, 2);
  await send(-1, true, 3);
  await send(0, true, 2);
  assert.equal(data[lock], undefined);
  await send(0, false, 0);
  assert.equal(data[lock], 'target');
  const cycle = data['v1:cycle:' + approval] = crypto.randomUUID();
  delete data[lock];
  await send(-3, false, 0, 'chrome', cycle);
  await send(-3, true, 3, 'chrome', cycle);
  await send(-2, false, 0, 'chrome', cycle);
  await send(-2, true, 0, 'chrome', cycle, 4);
  await send(-2, true, 4); // late report from before unlock
  assert.equal(data[lock], undefined);
  await send(-2, true, 4, 'chrome', cycle);
  assert.equal(data[lock], 'target');
  assert.deepEqual(data[auto], { monitoring: 'detailed', grants: [] });
  await setHistory('clear');
  assert.equal(data[lock], 'target');
});

test('a second regression day locks timing even when later receipts dilute the same batch', async t => {
  const approval = 'draft-pilot/2/new-chat/delay-draft', identity = approval + '@';
  const origin = 'https://chatgpt.com', auto = 'auto:' + origin, lock = 'v1:block:' + approval;
  const data = { [auto]: { monitoring: 'detailed', grants: [approval] } };
  fixture(t, data);
  await setHistory('enable');
  const now = new Date();
  function receipt(timing, failures) {
    return { id: crypto.randomUUID(),
      totals: { ...current, calls: 28, indexedDB: 20, failures, completed: 28 - failures,
        pilotSessions: +timing, adjusted: +timing },
      extra: { inputs: 0, writes: 20 - failures, idle: 0, requests: 20, failed: failures,
        targetBytes: 10, missing: 0 } };
  }
  async function send(offset, reports) {
    const date = day(offset, now);
    assert.ok(await persistBatch(origin + '/', data[consent] + '//', date, true, 'chrome', 1, identity, reports));
    for (const report of reports) assert.equal(report.accepted, true);
    return data['v1:daily:' + date + ':' + data['v1:origin:' + origin]].insight;
  }
  const pair = () => [receipt(false, 0), receipt(true, 2)];
  assert.equal(regression(await send(-1, pair()), identity), true);
  assert.equal(data[lock], undefined);
  // The same pair crosses the threshold, then both groups finish at 10% failures.
  const final = await send(0, [...pair(), receipt(false, 4)]);
  assert.equal(regression(final, identity), false);
  assert.equal(data[lock], 'target');
  assert.deepEqual(data[auto], { monitoring: 'detailed', grants: [] });
});

test('retry commits the second warning day, lock and revocation together exactly once', async t => {
  const origin = 'https://chatgpt.com', approval = grant(draftPolicy);
  const auto = 'auto:' + origin, lock = 'v1:block:' + approval;
  const data = { [auto]: { monitoring: 'detailed', grants: [approval] } };
  const session = fixture(t, data);
  await setHistory('enable');
  const now = new Date(), today = day(0, now);
  const pair = () => [0, 1].map(timing => ({
    id: crypto.randomUUID(),
    totals: { ...current, calls: 28, indexedDB: 20, completed: 28 - 2 * timing,
      failures: 2 * timing, pilotSessions: timing, adjusted: timing },
    extra: { inputs: 20, idle: 0, requests: 20, writes: 20 - 2 * timing,
      failed: 2 * timing, targetBytes: 10, missing: 0 },
  }));
  const send = (date, reports) => persistBatch(origin + '/', data[consent] + '//', date,
    true, 'chrome', 1, approval + '@', reports);
  assert.equal(await send(day(-1, now), pair()), true);
  assert.equal(data[lock], undefined);
  const key = 'v1:daily:' + today + ':' + data['v1:origin:' + origin];
  const local = browser.storage.local, write = local.set;
  const attempts = [];
  local.set = async changes => {
    attempts.push(structuredClone(changes));
    if (attempts.length === 1) throw Error('quota');
    return write(changes);
  };
  const reports = pair();
  assert.equal(await send(today, reports), true);
  assert.equal(attempts.length, 2);
  assert.deepEqual(attempts[1], attempts[0]);
  assert.deepEqual(Object.keys(attempts[1]).sort(), [key, lock, auto].sort());
  assert.equal(data[lock], 'target');
  assert.deepEqual(data[auto], { monitoring: 'detailed', grants: [] });
  assert.equal(data[key].sessions, 2);
  assert.equal(data[key].calls, 56);
  assert.equal(data[key].failures, 2);
  assert.deepEqual(data[key].closed, reports.map(r => r.id));
  assert.equal(session[saveError], undefined);
  assert.equal(await send(today, reports), false);
  assert.deepEqual(reports.map(r => r.accepted), [false, false]);
  assert.equal(attempts.length, 2);
  assert.deepEqual(data[key], attempts[1][key]);
});

test('checkpoint metadata is bounded, independent of v3 counters and safe across session restart', async t => {
  const data = {};
  const session = fixture(t, data);
  await setHistory('enable');
  const send = (id, final) => persist('https://notes.example/', data[consent] + '//', current,
    id, day(), final, false, { inputs: 20, writes: 1, idle: 1 }, 'chrome', 1234567);
  const ids = Array.from({ length: 17 }, () => crypto.randomUUID());
  for (const id of ids) assert.equal(await send(id, false), true);
  const key = Object.keys(data).find(k => k.startsWith('v1:daily:'));
  assert.equal(data[key].partial, 1);
  assert.equal(data[key].insight.sessions, 0);
  assert.deepEqual(tracked(data[key]), ids.slice(1));
  assert.deepEqual(Object.keys(session[key]), ids.slice(1));
  assert.equal(JSON.stringify(data).includes('1234567'), false);
  const last = ids.at(-1);
  assert.equal(await send(last, true), true);
  assert.equal(await send(last, true), false);
  assert.equal(data[key].insight.sessions, 1);
  assert.equal(data[key].calls, 170);
  assert.equal(session[key][last], undefined);
  const snapshot = structuredClone(data[key]);
  delete session[key];
  await pruneHistory();
  assert.deepEqual(data[key], snapshot);
  assert.equal(tracked(snapshot).length, 15);
  assert.ok(await changeHost('notes.example', 'delete'));
  assert.equal(data[key], undefined);
});

test('site deletion and exclusion remove only the matching session checkpoint mappings', async t => {
  const data = {};
  const session = fixture(t, data);
  await setHistory('enable');
  const checkpoint = async (origin, tab) => {
    const id = crypto.randomUUID();
    assert.ok(await persist(origin + '/', data[consent] + '//', current, id, day(), false,
      false, undefined, 'chrome', tab));
    const key = 'v1:daily:' + day() + ':' + data['v1:origin:' + origin];
    assert.deepEqual(session[key], { [id]: tab });
    return key;
  };
  const one = await checkpoint('https://notes.example', 1);
  const two = await checkpoint('https://notes.example:8443', 2);
  const other = await checkpoint('https://other.example', 3);
  const keep = structuredClone(session[other]);
  assert.ok(await changeHost('https://notes.example', 'delete'));
  assert.equal(data[one], undefined);
  assert.equal(session[one], undefined);
  assert.ok(session[two]);
  assert.ok(await changeHost('notes.example', 'exclude'));
  assert.equal(data[two], undefined);
  assert.equal(session[two], undefined);
  assert.deepEqual(session[other], keep);
  assert.ok(data[other]);
  assert.ok(session['epoch:notes.example']);
  assert.ok(session['epoch:https://notes.example']);
});

test('old and unknown optional extensions never manufacture tracking or invalidate core totals', () => {
  const old = mergeDaily(undefined, first, current, false);
  assert.equal(tracked(old), undefined);
  markCheckpoint(old, first, true);
  assert.deepEqual(tracked(old), [first]);
  for (const x of [{ version: 2, ids: [first] }, { version: 1, ids: [first, first] }, { version: 1, ids: ['invalid'] }]) {
    old.insight.extensions = { checkpoints: x, future: { version: 7 } };
    assert.ok(readDaily(old));
    assert.equal(tracked(old), undefined);
    markCheckpoint(old, first, false);
    assert.deepEqual(old.insight.extensions, { checkpoints: x, future: { version: 7 } });
  }
});

test('checkpoint and final each need only two local reads including origin lookup', async t => {
  const data = {};
  fixture(t, data);
  await setHistory('enable');
  const local = browser.storage.local, read = local.get;
  const date = day();
  for (const final of [false, true]) {
    const reads = [];
    local.get = async keys => {
      reads.push(keys);
      return read(keys);
    };
    assert.ok(await persist('https://notes.example/', data[consent] + '//', current, first,
      date, final, final, undefined, 'chrome', 1));
    assert.equal(reads.length, 2);
    assert.ok(reads[0].includes(consent));
    assert.ok(reads[0].includes('v1:origin:https://notes.example'));
    assert.equal(reads[1], 'v1:daily:' + date + ':' + data['v1:origin:https://notes.example']);
  }
});

test('a failed final retries once after expiry cleanup and preserves partial evidence on permanent failure', async t => {
  const data = {};
  const session = fixture(t, data);
  await setHistory('enable');
  const token = data[consent] + '//';
  const submit = (id, final) => persist('https://notes.example/', token, current, id,
    day(), final, false, { inputs: 10, idle: 1, writes: 1 }, 'chrome', 9);
  const expired = 'daily:' + day(-30) + ':notes.example';
  const recentKey = 'daily:' + day(-29) + ':notes.example';
  data[expired] = data[recentKey] = { calls: 1, sessions: 1, bytes: 0, failures: 0, unknown: 0 };
  const local = browser.storage.local;
  const write = local.set;
  let attempts = 0;
  local.set = async changes => {
    attempts++;
    if (data[expired]) throw Error('QUOTA_BYTES');
    await write(changes);
  };
  assert.equal(await submit(first, true), true);
  assert.equal(attempts, 2);
  assert.ok(data[recentKey]);
  assert.equal(data[expired], undefined);
  assert.equal(session[saveError], undefined);
  assert.equal(await submit(second, false), true);
  const key = Object.keys(data).find(k => k.startsWith('v1:daily:'));
  const before = structuredClone(data);
  attempts = 0;
  local.set = async () => { attempts++; throw Error('storage full'); };
  assert.equal(await submit(second, true), false);
  assert.equal(attempts, 2);
  assert.deepEqual(data, before);
  assert.equal(data[key].insight.sessions, 1);
  assert.equal(session[saveError], true);
  local.set = write;
  await setHistory('clear');
  assert.equal(session[saveError], undefined);
  assert.equal(session[key], undefined);
  assert.equal(await submit(second, true), false);
  assert.equal(data[key], undefined);
});

test('failed checkpoints leave no tab mapping and a session quota failure keeps ordinary partial totals', async t => {
  const data = {};
  const session = fixture(t, data);
  await setHistory('enable');
  const token = data[consent] + '//';
  const send = () => persist('https://notes.example/', token, current, first, day(), false, false, undefined, 'chrome', 42);
  const local = browser.storage.local;
  const write = local.set;
  local.set = async () => { throw Error('quota'); };
  assert.equal(await send(), false);
  assert.deepEqual(session, { [saveError]: true });
  local.set = write;
  browser.storage.session.set = async () => { throw Error('session quota'); };
  assert.ok(await send());
  const row = data[Object.keys(data).find(k => k.startsWith('v1:daily:'))];
  assert.equal(tracked(row), undefined);
  assert.deepEqual(row.open[first], current);
  assert.equal(row.insight, undefined);
});

test('a failed second tab checkpoint restores the first tab and retry counts each once', async t => {
  const data = {}, session = fixture(t, data);
  await setHistory('enable');
  const date = day(), token = data[consent] + '//';
  const checkpoint = (id, tab) => persist('https://notes.example/', token, current,
    id, date, false, false, undefined, 'chrome', tab);
  assert.ok(await checkpoint(first, 41));
  const key = Object.keys(data).find(k => k.startsWith('v1:daily:'));
  const before = structuredClone(data);
  const local = browser.storage.local, write = local.set;
  let staged;
  local.set = async () => {
    staged = structuredClone(session[key]);
    throw Error('quota');
  };
  assert.equal(await checkpoint(second, 42), false);
  local.set = write;
  assert.deepEqual(staged, { [first]: 41, [second]: 42 });
  assert.deepEqual(session[key], { [first]: 41 });
  assert.deepEqual(data, before);
  assert.ok(await checkpoint(second, 42));
  assert.deepEqual(session[key], { [first]: 41, [second]: 42 });
  assert.deepEqual(tracked(data[key]), [first, second]);
  assert.equal(data[key].calls, current.calls * 2);
});

test('a failed final batch retries as one write and retires only the accepted checkpoints', async t => {
  const data = {}, session = fixture(t, data);
  await setHistory('enable');
  const url = 'https://notes.example', token = data[consent] + '//';
  for (const id of [first, second]) assert.ok(await persist(url, token, current, id, day(), false, false, undefined, 'chrome', 1));
  const key = Object.keys(data).find(k => k.startsWith('v1:daily:'));
  const local = browser.storage.local, write = local.set;
  let attempts = 0;
  local.set = async changes => {
    if (++attempts === 1) throw Error('quota');
    return write(changes);
  };
  const reports = [first, first, second].map(id => ({ id, totals: current, acknowledged: true }));
  reports[2].totals = { ...current, calls: -1 };
  assert.equal(await persistBatch(url, token, day(), true, 'chrome', 1, null, reports), true);
  assert.equal(attempts, 2);
  assert.deepEqual(reports.map(r => r.accepted), [true, false, false]);
  assert.equal(data[key].calls, 20);
  assert.deepEqual(tracked(data[key]), [second]);
  assert.deepEqual(session[key], { [second]: 1 });
  assert.ok(await persist(url, token, current, second, day(), true, true, undefined, 'chrome', 1));
  assert.equal(session[key], undefined);
  assert.equal(data[key].calls, 20);
});

test('an unrelated checkpoint cannot cancel a finalized draft failure warning', async t => {
  const data = {};
  fixture(t, data);
  await setHistory('enable');
  const origin = 'https://chatgpt.com', date = day(), token = data[consent] + '//';
  const identity = grant(draftPolicy) + '@';
  for (const timing of [0, 1]) {
    const failures = timing * 2;
    const sample = { ...current, calls:28, indexedDB:20, failures, completed:28 - failures,
      pilotSessions:timing, adjusted:timing };
    const extra = { inputs:0, writes:20 - failures, idle:0, requests:20, failed:failures,
      targetBytes:10, missing:0 };
    assert.ok(await saveSummary(origin+'/', token, sample, crypto.randomUUID(), date, true,
      false, extra, 'chrome', 1, identity));
  }
  assert.equal(await adaptiveLimit(origin, draftPolicy), 0);
  const key = 'v1:daily:' + date + ':' + data['v1:origin:' + origin];
  for (let i = 0; i < 17; i++) {
    assert.ok(await saveSummary(origin+'/', token, current, crypto.randomUUID(), date, false));
    assert.equal(regression(data[key].insight, identity), true);
    assert.equal(await adaptiveLimit(origin, draftPolicy), 0);
  }
  assert.equal(data[key].partial, 1);
  for (const id of Object.keys(data[key].open)) {
    assert.ok(await saveSummary(origin+'/', token, current, id, date, true, true));
  }
  assert.equal(await adaptiveLimit(origin, draftPolicy), 0);
  data[cycleKey(grant(draftPolicy))] = crypto.randomUUID();
  assert.equal(await adaptiveLimit(origin, draftPolicy), 1000);
});

test('stored adaptive decisions use finalized rows only and disappear on reset or deletion', async t => {
  const data = {};
  fixture(t,data);
  await setHistory('enable');
  const origin = 'https://chatgpt.com';
  const totals = {...current, indexedDB:20, calls:28, completed:28, durationMs:20000, failures:0,
    repeats:0,candidateBytes:0,unknown:0,completedUnknown:0};
  const extra = {inputs:20,idle:0,writes:20,requests:20,failed:0,targetBytes:10,missing:0};
  for (const d of [-2,-1,0]) for (let i=0;i<4;i++) for (const flag of [0,1]) {
    const receipt = {...totals,lightSessions:flag,pilotSessions:flag,adjusted:flag};
    assert.equal(await saveSummary(origin+'/',data[consent]+'//',receipt,crypto.randomUUID(),day(d),
      true,false,extra,'chrome',undefined,grant(draftPolicy)+'@'),true);
  }
  const before = structuredClone(data);
  assert.equal(await adaptiveLimit(origin,draftPolicy),0);
  assert.deepEqual(data,before);
  data[cycleKey(grant(draftPolicy))]=crypto.randomUUID();
  assert.equal(await adaptiveLimit(origin,draftPolicy),1000);
  delete data[cycleKey(grant(draftPolicy))];
  await changeHost(origin,'delete');
  assert.equal(await adaptiveLimit(origin,draftPolicy),1000);
});

test('adaptive limits coalesce concurrent reads, expire selectively and evict failed or old entries',async()=>{
 const {limitCache}=await import('../core/history.ts');
 const {draftPolicy}=await import('../adapters/chatgpt.ts');
 let reads=0;
 const c=limitCache(async(origin,p,keys)=>{
   reads++;
   keys.push('origin:'+origin,'daily:'+origin);
   if(origin==='bad') throw Error('unavailable');
   return 500;
 });
 const get=x=>c.limitFor(x,draftPolicy);
 assert.equal(get('a'),get('a'));
 await get('b');
 c.invalidate({other:1});
 await get('a');
 assert.equal(reads,2);
 c.invalidate({'daily:b':1});
 await get('a');await get('b');
 assert.equal(reads,3);
 await assert.rejects(get('bad'));await assert.rejects(get('bad'));
 assert.equal(reads,5);
 for(let i=0;i<8;i++)await get(String(i));
 await get('a');assert.equal(reads,14);
});

test('recent benefit limits expire separately from failure evidence and persistent mismatch blocks',async t=>{
  const data={};
  fixture(t,data);
  await setHistory('enable');
  const origin='https://chatgpt.com';
  const policy={...draftPolicy,benefit:25,ceiling:2100};
  const totals={...current,indexedDB:20,calls:28,completed:28,durationMs:20000,failures:0,
    repeats:0,candidateBytes:0,unknown:0,completedUnknown:0};
  const extra={inputs:20,idle:0,writes:20,requests:20,failed:0,targetBytes:10,missing:0};
  for(const d of [-9,-8,-7])for(let i=0;i<4;i++)for(const flag of [0,1]){
    const receipt={...totals,lightSessions:flag,pilotSessions:flag,adjusted:flag};
    assert.ok(await saveSummary(origin+'/',data[consent]+'//',receipt,crypto.randomUUID(),day(d),
      true,false,extra,'chrome',undefined,grant(policy)+'@'));
  }
  const block='v1:block:'+grant(policy);
  data[block]='mismatch';
  assert.equal(await adaptiveLimit(origin,draftPolicy),0);
  assert.equal(await adaptiveLimit(origin,policy),2100);
  const keys=dayKeys(data[originPrefix+origin]);
  assert.deepEqual(decision(keys,data,draftPolicy,''),[0,'stop',30,3]);
  assert.deepEqual(decision(keys,data,policy,''),[2100,'sparse',7,0]);
  assert.equal(data[block],'mismatch');
  const failed={...totals,lightSessions:1,pilotSessions:1,adjusted:1,completed:26,failures:2};
  assert.ok(await saveSummary(origin+'/',data[consent]+'//',failed,crypto.randomUUID(),day(-8),
    true,false,{...extra,failed:2,writes:18},'chrome',undefined,grant(policy)+'@'));
  assert.equal(await adaptiveLimit(origin,policy),0);
  assert.deepEqual(decision(keys,data,policy,''),[0,'warning',30,day(-8)]);
  assert.deepEqual(decision(keys,data,policy,crypto.randomUUID()),[2100,'sparse',7,0]);
  assert.equal(data[block],'mismatch');
});

test('adaptive explanation uses the same seven days and invalidates without writing',async t=>{
  const data={};
  fixture(t,data);
  await setHistory('enable');
  const origin='https://chatgpt.com', policy={...draftPolicy,benefit:25,ceiling:2100};
  const totals={...current,indexedDB:20,calls:28,completed:28,durationMs:20000,failures:0,
    repeats:0,candidateBytes:0,unknown:0,completedUnknown:0};
  for(const offset of [-7,-6,-1,0]) for(let i=0;i<4;i++) for(const active of [0,1]){
    const writes=active?17:20;
    assert.ok(await saveSummary(origin+'/',data[consent]+'//',
      {...totals,lightSessions:active,pilotSessions:active,adjusted:active},
      crypto.randomUUID(),day(offset),true,false,
      {inputs:20,idle:0,writes,requests:writes,failed:0,targetBytes:10,missing:0},
      'chrome',undefined,grant(policy)+'@'));
  }
  const keys=dayKeys(data[originPrefix+origin]);
  const cache=limitCache();
  const local=browser.storage.local;
  local.set=local.remove=()=>assert.fail('decision wrote storage');
  const check=async(expected,cycle='')=>{
    assert.deepEqual(decision(keys,data,policy,cycle),expected);
    assert.equal(await cache.limitFor(origin,policy),expected[0]);
  };
  await check([500,'weak',7,3]);
  const key=keys[6], complete=data[key];
  data[key]={...complete,partial:1};
  assert.equal(await cache.limitFor(origin,policy),500);
  cache.invalidate({[key]:{}});
  await check([2100,'sparse',7,2]);
  data[key]=complete;
  cache.invalidate({[key]:{}});
  await check([500,'weak',7,3]);
  const cycle=cycleKey(grant(policy));
  data[cycle]=crypto.randomUUID();
  cache.invalidate({[cycle]:{}});
  await check([2100,'sparse',7,0],data[cycle]);
});
