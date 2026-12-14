import { draftPolicy } from '../adapters/chatgpt.ts';
import test from 'node:test';
import assert from 'node:assert/strict';
import { compare as comparePolicy, include, validExtra } from '../core/impact.ts';
import { rank } from '../core/ranking.ts';
import { day } from '../core/history.ts';

const compare = rows => comparePolicy(rows, draftPolicy);
const monitor = { calls: 30, completed: 30, paused: 0, indexedDB: 30, dbCompletedBytes: 2000, completedUnknown: 0, durationMs: 20000, failures: 0,
  pilotSessions: 0, adjusted: 0, repeats: 5, unknown: 0 };
const pilot = { ...monitor, pilotSessions: 1, adjusted: 3 };
const normal = { inputs: 20, writes: 15, idle: 2 };
const extra = { ...normal, writes: 10 };

test('only completed comparable cohorts contribute, never invent a zero or force a decrease', () => {
  const a = include(undefined, monitor, normal, draftPolicy);
  const b = include(undefined, pilot, extra, draftPolicy);
  assert.equal(compare([a, a, b, b]).result, null);
  assert.equal(compare([a, a, a, b, b, b]).matched, 0);
  const pair = include(a, pilot, extra, draftPolicy);
  assert.equal(compare([pair, pair]).result, null);
  const result = compare([pair, pair, pair]).result;
  assert.equal(result.monitor, 0.75);
  assert.equal(result.adjusted, 0.5);
  assert.equal(result.difference.toFixed(1), '-33.3');
  assert.deepEqual(result.perMinute, [6000, 6000]);
  const more = include(a, { ...pilot, completedUnknown: 1 }, { ...normal, writes: 18 }, draftPolicy);
  const { result: increase, days, lower } = compare([more, more, more]);
  assert.deepEqual([days, lower], [3, 0]);
  assert.equal(increase.difference.toFixed(), '20');
  assert.equal(increase.perMinute, null);
  for (const patch of [{ durationMs: 5000 }, { durationMs: 180000 }, { paused: 1 },
    { limited: 1 }, { failures: 1 }, { adjusted: 0 }, { lightSessions: 1 }]) {
    const x = include(a, { ...pilot, ...patch }, extra, draftPolicy);
    assert.equal(compare([x, x, x]).matched, 0);
  }
  assert.equal(compare([a, { ...b, groups: { 'old/1/5': Object.values(b.groups)[0] } }]).matched, 0);
  assert.equal(compare([include(a, pilot, extra, undefined)]).matched, 0);
  assert.equal(compare([include(a, pilot, { ...extra, inputs: 80 }, draftPolicy)]).matched, 0);
  assert.equal(validExtra({ ...extra, text: 'draft' }, pilot), false);
  assert.equal(validExtra({ ...extra, writes: 31 }, pilot), false);
});

test('host ranking handles partial coverage, missing measurements and date filters', () => {
  const date = day();
  const item = { bytes: 500, legacySessions: 0, detail: { durationMs: 60000, dbCompletedBytes: 500 },
    insight: include(undefined, monitor, normal, undefined) };
  const rows = [{ date, host: 'notes.example', item },
    { date, host: 'older.example', item: { bytes: 900, detail: { localCompletedBytes: 900 }, legacySessions: 1 } },
    { date: day(-1), host: 'notes.example', item }];
  assert.equal(rank(rows, [date], '', 'bytes').ranking[0].host, 'older.example');
  assert.deepEqual(rank(rows, [date], '', 'hour').ranking.map(r => r.value), [30000, null]);
  assert.deepEqual(rank(rows, [date], '', 'idle').ranking.map(r => r.value), [2, null]);
  assert.equal(rank(rows, [date, day(-1)], 'NOTES', 'idle').ranking[0].value, 4);
  assert.equal(rank(rows, [date], '', 'repeat').ranking[0].value.toFixed(1), '16.7');
});

test('safety denominators include failed, paused and unresolved runs without mixing policies', () => {
  const baseline = include(undefined, monitor, normal, draftPolicy);
  const interrupted = include(baseline, { ...pilot, failures: 2, completed: 25, paused: 1 }, extra, draftPolicy);
  const unconfirmed = include(interrupted, { ...pilot, completed: 29 }, extra, draftPolicy);
  const row = include(unconfirmed, pilot, extra, { ...draftPolicy, scope: 'other' });
  const { matched, outcomes } = compare([row]);
  assert.equal(matched, 0);
  assert.deepEqual(outcomes[1], { calls: 60, failed: 2, pending: 4, paused: 1, segments: 2 });
  assert.deepEqual(outcomes[0], { calls: 30, failed: 0, pending: 0, paused: 0, segments: 1 });
  const pair = include(baseline, pilot, extra, draftPolicy);
  const old = { ...pair, outcomes: undefined };
  const increase = include(baseline, pilot, { ...extra, writes: 18 }, draftPolicy);
  const mixed = compare([old, pair, increase]);
  assert.deepEqual([mixed.days, mixed.lower, mixed.matched], [3, 2, 3]);
  assert.equal(mixed.outcomes[1].segments, 2);
  assert.equal(compare([old]).outcomes.length, 0);
  for (const patch of [{ action: 'other' }, { revision: '3' }, { id: 'other' }, { scope: 'other' }]) {
    const different = comparePolicy([pair], { ...draftPolicy, ...patch });
    assert.equal(different.matched, 0);
    assert.deepEqual(different.outcomes, []);
  }
});
