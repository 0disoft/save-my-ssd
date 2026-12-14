// Run after npm run build. Use the packaged view with a memory-only storage
// bridge to isolate JS and synchronous layout from browser storage IPC.
import { chromium } from 'playwright';
import assert from 'node:assert/strict';
import { fields, mergeDaily } from '../core/daily.ts';

const item = mergeDaily(undefined, crypto.randomUUID(), {
  ...Object.fromEntries(fields.map(k => [k, 0])), indexedDB: 10, calls: 10, completed: 10,
  bytes: 100, dbBytes: 100, dbCompletedBytes: 100, durationMs: 70000,
}, true);
const browser = await chromium.launch();
try {
  const page = await browser.newPage();
  page.setDefaultTimeout(5000);
  await page.route('**/*', route => {
    const url = new URL(route.request().url());
    return url.origin === 'https://local.test'
      ? route.fulfill({ path: '.output/chrome-mv3' + url.pathname }) : route.abort();
  });
  await page.addInitScript(item => {
    const data = { 'v1:consent': crypto.randomUUID() };
    for (let i = 0; i < 400; i++) {
      const id = crypto.randomUUID();
      data['v1:origin:https://site' + i + '.example'] = id;
      for (let j = 0; j < 25; j++) {
        const d = new Date();
        d.setDate(d.getDate() - j);
        const date = [d.getFullYear(), String(d.getMonth() + 1).padStart(2, '0'),
          String(d.getDate()).padStart(2, '0')].join('-');
        const key = 'v1:daily:' + date + ':' + id;
        data[key] = structuredClone(item);
        if (!i && !j) window.key = key;
      }
    }
    window.browser = {
      runtime: { id: 'fixture', getManifest: () => ({ version: 'fixture' }), sendMessage: async () => true },
      storage: { local: { get: async () => data }, onChanged: { addListener: f => window.change = f } },
    };
  }, item);
  await page.goto('https://local.test/options.html#activity');
  await page.locator('#ranking strong').first().waitFor();
  const metrics = await page.evaluate(item => {
    const inputs = [], updates = [];
    const period = document.querySelector('#period'), filter = document.querySelector('#filter');
    period.value = '30';
    period.dispatchEvent(new Event('change'));
    for (let i = 0; i < 65; i++) {
      filter.value = i % 2 ? 'site3' : '';
      let start = performance.now();
      filter.dispatchEvent(new Event('input'));
      void document.body.offsetWidth;
      if (i >= 5) inputs.push(performance.now() - start);
      const row = structuredClone(item);
      row.detail.dbCompletedBytes = 50 + i % 40;
      start = performance.now();
      window.change({ [window.key]: { newValue: row } }, 'local');
      void document.body.offsetWidth;
      if (i >= 5 && !filter.value) updates.push(performance.now() - start);
    }
    const p95 = a => a.sort((a, b) => a - b)[Math.ceil(a.length * .95) - 1];
    return { filterP95ms: p95(inputs), updateP95ms: p95(updates), calls: document.querySelector('#calls').textContent };
  }, item);
  assert.equal(metrics.calls, '100,000');
  console.log(metrics);
  assert.ok(metrics.filterP95ms <= 50 && metrics.updateP95ms <= 10, 'History latency budget exceeded');
} finally {
  await browser.close();
}
