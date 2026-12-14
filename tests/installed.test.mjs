import assert from 'node:assert/strict';
import test from 'node:test';
import { memoryTrend, compareRuns, transferDelta } from '../benchmarks/process.mjs';

test('OS traffic uses only surviving browser processes and preserves unavailable counters', () => {
  const sample = rows => ({ transfers: new Map(rows) });
  const a = sample([['old', 400], ['both', 90]]);
  const b = sample([['new', 300], ['both', 150]]);
  assert.equal(transferDelta(a,b), 60);
  assert.equal(transferDelta(a,null), null);
  assert.equal(transferDelta(a,sample([['new',500]])), null);
  const off = { version: 'x', tabs: 1, kib: 1, inputs: 10, commits: 10, sampledFileGrowthBytes: 100 };
  const run = { ...off, inputs: 5, commits: 2, sampledFileGrowthBytes: 30 };
  assert.deepEqual(compareRuns(off,run), { commitsPerInputDelta: -.6, fileGrowthPerInputDelta: -4,
    osTransferPerInputDelta: null, cpuSecondsPerInputDelta: null });
  assert.equal(compareRuns(off,{ ...run, tabs: 3 }), null);
});

test('a short or interrupted soak cannot pass the hourly working set assessment', () => {
  const full = Array.from({ length: 480 }, (_, i) => [i*60000, 100000+i]);
  assert.equal(memoryTrend(full, 28799999), null);
  assert.equal(memoryTrend(full.slice(61), 28800000), null);
  assert.equal(memoryTrend(full, 28800000).sustainedGrowth, true);
  assert.equal(memoryTrend(full.map(([t]) => [t,500]), 28800000).sustainedGrowth, false);
});
