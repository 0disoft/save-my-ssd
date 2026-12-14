import test from 'node:test';
import assert from 'node:assert/strict';
import { activity } from '../core/activity.ts';
import { day } from '../core/history.ts';

const host = 'https://notes.example';
const dates = Array.from({ length: 7 }, (_, i) => day(i - 6));
function row(i, bytes, patch = {}, origin = host) {
  return { host: origin, date: day(-i), item: {
    version: 3, calls: 20, failures: patch.failures ?? 0, open: {}, partial: 0, insight: { idle: 0, repeats: 0 },
    detail: { calls: 20, completed: 20, failures: 0, unchanged: 0,
      dbCompletedBytes: bytes, localCompletedBytes: 0, ...patch },
  } };
}

test('activity compares complete local days, uses the same hostname across protocols and ports', () => {
  const rows = [row(0, 10), row(1, 20), row(3, 30), row(5, 40),
    row(7, 5), row(13, 25), row(14, 10000), row(1, 100, {}, 'http://notes.example:8443'),
    row(1, 2000, {}, 'https://sub.notes.example')];
  const a = activity(rows, host, dates);
  assert.deepEqual([a.count, a.measured, a.average, a.middle, a.previous, a.above, a.share], [4,4,25,25,15,3,0.5]);
  assert.equal(activity(rows, host, Array.from({ length: 30 }, (_, i) => day(i - 29))).previous, null);
});

test('incomplete and legacy days cannot become zero-byte samples or misleading shares', () => {
  const rows = [row(0, 10), row(1, 100, { completedUnknown: 2 }), row(2, 200, { completed: 19 }),
    row(3, 400, { limited: 1 }), row(4, 800), row(5, 900), row(6, 1000)];
  rows[4].item.partial = 1;
  rows[5].item.open = { active: {} };
  rows[6].item.version = 2;
  const a = activity(rows, host, dates);
  assert.deepEqual([a.count, a.measured, a.middle, a.share, a.pattern], [6,1,10,null,'uncertain']);
  const none = activity(rows.slice(1), host, dates);
  assert.deepEqual([none.measured, none.average, none.middle, none.previous, none.above], [0,null,null,null,null]);
});

test('patterns require observed evidence and avoid declaring a single large day persistent', () => {
  const pattern = (...rows) => activity(rows, host, dates).pattern;
  const first = row(0, 262144), second = row(1, 500000);
  assert.equal(pattern(first), 'uncertain');
  assert.equal(pattern(first, row(1, 0)), 'once');
  assert.equal(pattern(first, row(1, 0), row(2, 0, { limited: 1 })), 'uncertain');
  assert.equal(pattern(first, second), 'uncertain');
  first.item.insight.repeats = second.item.insight.repeats = 2;
  assert.equal(pattern(first, second), 'burst');
  const x = row(0, 30), y = row(1, 20);
  x.item.insight.idle = y.item.insight.idle = 10;
  assert.equal(pattern(x, y), 'idle');
  assert.equal(pattern(row(0, 30, { unchanged: 10 })), 'same');
  assert.equal(pattern(row(0, 30, { equalityUnknown: 20 })), 'uncertain');
  assert.equal(pattern(row(0, 30, { failures: 3, completed: 17 })), 'errors');
});

test('simultaneous patterns retain independent evidence and stable priority', () => {
  const rows = [0, 1].map(i => row(i, 300000, { failures: 3, completed: 17, unchanged: 12 }));
  for (const r of rows) r.item.insight = { idle: 11, repeats: 2 };
  const result = activity(rows, host, dates);
  assert.equal(result.pattern, 'errors');
  assert.deepEqual(result.patterns, ['errors', 'same', 'burst', 'idle']);
});

test('even one incomplete day suppresses conclusions without losing measured totals', () => {
  const rows = [0,1,2].map(i => row(i, 300000, { unchanged: 12 }));
  rows[2].item.partial = 1;
  const result = activity(rows, host, dates);
  assert.equal(result.measured, 2);
  assert.equal(result.middle, 300000);
  assert.deepEqual(result.patterns, []);
  assert.equal(result.pattern, 'uncertain');
});
