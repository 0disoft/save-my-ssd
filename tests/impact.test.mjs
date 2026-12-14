import { draftPolicy } from '../adapters/chatgpt.ts';
import test from 'node:test';
import assert from 'node:assert/strict';
import { compare as comparePolicy, include, validExtra } from '../core/impact.ts';
import { rank } from '../core/ranking.ts';
import { day } from '../core/history.ts';

const compare = rows => comparePolicy(rows, draftPolicy);
const monitor = { calls: 30, indexedDB: 30, dbCompletedBytes: 2000, completedUnknown: 0, durationMs: 20000, failures: 0,
  pilotSessions: 0, adjusted: 0, repeats: 5, unknown: 0 };
const pilot = { ...monitor, pilotSessions: 1, adjusted: 3 };
const normal = { inputs: 20, writes: 15, idle: 2 };
const extra = { ...normal, writes: 10 };

test('only completed comparable cohorts contribute, never invent a zero or force a decrease', () => {
  const a = include(undefined, monitor, normal, draftPolicy);
  const b = include(undefined, pilot, extra, draftPolicy);
  assert.equal(compare([a, a, b, b]).result, null);
  const result = compare([a, a, a, b, b, b]).result;
  assert.equal(result.monitor, 0.75);
  assert.equal(result.adjusted, 0.5);
  assert.equal(result.difference.toFixed(1), '-33.3');
  assert.deepEqual(result.perMinute, [6000, 6000]);
  const more = include(undefined, { ...pilot, completedUnknown: 1 }, { ...normal, writes: 18 }, draftPolicy);
  const increase = compare([a, a, a, more, more, more]).result;
  assert.equal(increase.difference.toFixed(), '20');
  assert.equal(increase.perMinute, null);
  for (const patch of [{ durationMs: 5000 }, { durationMs: 180000 }, { paused: 1 },
    { limited: 1 }, { failures: 1 }, { adjusted: 0 }, { lightSessions: 1 }]) {
    const x = include(undefined, { ...pilot, ...patch }, extra, draftPolicy);
    assert.equal(compare([a, a, a, x, x, x]).matched, 0);
  }
  assert.equal(compare([a, { ...b, groups: { 'old/1/5': Object.values(b.groups)[0] } }]).matched, 0);
  assert.equal(compare([a, include(undefined, pilot, extra, undefined)]).matched, 0);
  assert.equal(compare([a, include(undefined, pilot, { ...extra, inputs: 80 }, draftPolicy)]).matched, 0);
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
