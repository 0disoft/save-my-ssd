import test from 'node:test';
import assert from 'node:assert/strict';
import { classify, nextStep } from '../core/classifier.ts';
import { patterns } from '../core/patterns.ts';
import { increments, plateau } from '../core/simulation.ts';
import { counts, traffic } from '../core/counters.ts';

test('the same priority uses event thresholds in tabs and day thresholds in history', () => {
  assert.deepEqual(patterns(3,3,1,3), ['errors','same','burst','idle']);
  assert.deepEqual(patterns(3,3,1,3,{ calls: 31 }), ['idle']);
  assert.deepEqual(patterns(3,15,2,2,{ calls: 30 }), ['errors','same','burst','idle']);
  assert.deepEqual(patterns(2,2,0,2), []);
});

test('interval deltas and the first 95% threshold exclude unknown and zero totals', () => {
  const v = [1,82,3,95,4,100,0,0];
  assert.deepEqual(increments(v), [
    { count: 1, bytes: 82, extra: null },
    { count: 3, bytes: 95, extra: 13 },
    { count: 4, bytes: 100, extra: 5 },
  ]);
  assert.equal(plateau(v,true),500);
  assert.equal(plateau(v,false),undefined);
  assert.equal(plateau([1,95,3,95,4,100,0,0],true),250);
  assert.equal(plateau([1,94,3,94,4,100,0,0],true),undefined);
  assert.equal(plateau(Array(8).fill(0),true),undefined);
});

test('recommendations respect policy scope, evidence, safety and available controls', () => {
  const s = { automatic:true, elapsedMs:300000, pilot:{ state:'off', writes:3 },
    indexedDB: counts(), localStorage: counts(), sessionStorage: counts(),
    traffic:{ indexedDB: traffic(), localStorage:traffic(), sessionStorage:traffic() } };
  const step = (pattern, eligible = true, complete = true, auto = true) =>
    nextStep(s, pattern, eligible, complete, 5, auto);
  assert.equal(step('none'), 'timing');
  assert.equal(step('none',false), undefined);
  assert.equal(step('burst',false), 'burst');
  assert.equal(step('idle'), 'idle');
  assert.equal(step('same'), 'same');
  assert.equal(step('errors',true,false), 'errors');
  assert.equal(step('burst',true,false), 'detail');
  s.pilot.state = 'paused';
  assert.equal(step('none'),undefined);
  s.pilot.state = 'off';
  s.pilot.writes = 0;
  assert.equal(step('none'), 'light');
  assert.equal(step('none',true,true,false), undefined);
  s.light = true;
  assert.equal(step('none'), 'detail');
  s.light = false;
  s.traffic.localStorage.repeats = 3;
  assert.equal(step('repeat'), 'compare');
  s.compare = true;
  assert.notEqual(step('repeat'), 'compare');
  // The legacy 300 ms aggregate alone cannot identify one large overwrite.
  s.traffic.localStorage.candidateBytes = 262144;
  s.traffic.localStorage.candidates = 3;
  assert.equal(classify(s).pattern, 'series');
});
