// Exercise the actual built message handler with a repeatable 5 ms injection delay.
import { runInNewContext } from 'node:vm';
import { readFileSync } from 'node:fs';
import { setTimeout as delay } from 'node:timers/promises';
import assert from 'node:assert/strict';

export async function measureStarts(engine, count, ms = 5) {
  let receive, active = 0, peak = 0;
  const noop = { addListener() {} };
  const origin = 'https://example.org';
  const settings = { ['auto:' + origin]: {monitoring: 'diagnose', grants: []} };
  const browser = {
    runtime: { id: 'bench', getURL: p => 'extension://bench' + p, onInstalled: noop, onStartup: noop,
      onMessage: { addListener: fn => { receive = fn; } } },
    permissions: { contains: async () => true, onRemoved: noop },
    storage: { local: { get: async () => settings } },
    scripting: {
      getRegisteredContentScripts: async () => [], registerContentScripts: async () => {},
      executeScript: async () => {
        peak = Math.max(++active, peak);
        await delay(ms);
        active--;
        return [{ result: true }];
      },
    },
  };
  runInNewContext(readFileSync('.output/' + engine + '-mv3/background.js', 'utf8'), { browser, URL });
  const start = performance.now();
  const result = await Promise.all(Array.from({ length: count }, (_, id) => new Promise(resolve => {
    receive({ type: 'auto-start' }, { id: 'bench', url: origin, frameId: 0, tab: { id } }, resolve);
  })));
  assert.ok(result.every(Boolean));
  return { engine, count, peak, ms: Math.round(performance.now() - start) };
}

if (import.meta.main) {
  for (const engine of ['chrome', 'firefox']) {
    for (const n of [1, 10, 30]) console.log(await measureStarts(engine, n));
  }
}
