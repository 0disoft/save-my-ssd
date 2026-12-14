import test from 'node:test';
import assert from 'node:assert/strict';
import { createDispatch } from '../core/dispatch.ts';
import { measureStarts } from '../benchmarks/startup.mjs';

test('independent jobs overlap but a clear blocks all later summaries', async () => {
  const enqueue = createDispatch(2);
  const gate = Promise.withResolvers();
  const log = [];
  const job = (n, key) => enqueue(async () => {
    log.push(n);
    if (n === 1) await gate.promise;
    if (n === 2) throw Error('simulated failure');
    return n;
  }, key);
  const first = job(1, 'host:a');
  const same = job(3, 'host:a');
  assert.equal(await job(2, 'host:b'), false);
  const clear = job(4);
  const later = job(5, 'host:b');
  assert.deepEqual(log, [1, 2]);
  gate.resolve();
  assert.deepEqual(await Promise.all([first, same, clear, later]), [1, 3, 4, 5]);
  assert.deepEqual(log, [1, 2, 3, 4, 5]);
});

for (const name of ['chrome', 'firefox']) {
  test(name + ' worker starts independent tabs with bounded concurrency', async () => {
    assert.equal((await measureStarts(name, 30, 1)).peak, 6);
  });
}
