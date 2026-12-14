import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import { base, pkg } from '../scripts/sources.mjs';
import { calls, stores } from '../core/metrics.ts';
import { chromium, firefox } from 'playwright';
import { observe } from '../core/observer.ts';
import { isSnapshot } from '../core/metrics.ts';
import { classify } from '../core/classifier.ts';

// Local synthetic origin only. Virtual timestamps model input spacing, not device latency.
async function run(engine) {
  const browser = await engine.launch();
  try {
    const context = await browser.newContext();
    await context.route('**/*', route => route.fulfill({ contentType: 'text/html', body: '<textarea></textarea>' }));
    const page = await context.newPage();
    const other = await context.newPage();
    const command = (p, action) => p.evaluate('(' + observe.toString() + ')("chatgpt.com","' + action + '")');
    for (const p of [page, other]) {
      await p.goto('https://chatgpt.com/fixture');
      await p.evaluate(() => {
        window.clock = 0;
        window.realNow = performance.now.bind(performance);
        Object.defineProperty(performance, 'now', { value: () => window.clock });
      });
    }
    const rows = [];
    const workloads = [];
    async function scenario(name, work, expected, p = page) {
      const start = await command(p, 'compare');
      assert.ok(start?.running);
      await work();
      const stats = await command(p, 'stop');
      assert.ok(isSnapshot(stats) && stats.intact);
      const result = classify(stats);
      for (const [key, value] of Object.entries(expected)) {
        assert.equal(result[key], value, name + ' / ' + key);
      }
      rows.push([name, result.bytes, result.candidates, result.candidateBytes, result.idle]);
      workloads.push({ name, runs: 1, storageCalls: stores.reduce((n, k) => n + calls(stats[k]), 0),
        estimatedPayloadBytes: result.bytes, unknownSizes: result.unknown,
        simulatedCandidates: result.candidates, simulatedCandidateBytes: result.candidateBytes });
    }

    for (const count of [10, 100, 1000]) {
      for (const interval of [40, 170, 500]) {
        const bytes = count * (count + 1) / 2;
        await scenario(count + ' chars @ ' + interval + 'ms', () => page.evaluate(([n, gap]) => {
          const input = document.querySelector('textarea');
          input.oninput = () => localStorage.setItem('draft', input.value);
          for (let i = 1; i <= n; i++) {
            window.clock += gap;
            input.value = 'x'.repeat(i);
            input.dispatchEvent(new Event('input'));
          }
        }, [count, interval]), { bytes, candidates: interval <= 300 ? count - 1 : 0,
          candidateBytes: interval <= 300 ? bytes - count : 0, meanGap: interval });
      }
    }
    for (const kib of [250, 1024, 4096]) {
      await scenario(kib + ' KiB IDB', () => page.evaluate(async n => {
        const db = await new Promise((resolve, reject) => {
          const open = indexedDB.open('bench');
          open.onupgradeneeded = () => open.result.createObjectStore('state');
          open.onsuccess = () => resolve(open.result);
          open.onerror = () => reject(open.error);
        });
        const text = 'x'.repeat(n * 1024 - 1);
        for (let i = 0; i < 4; i++) {
          window.clock += 170;
          await new Promise((resolve, reject) => {
            const tx = db.transaction('state', 'readwrite');
            tx.oncomplete = resolve;
            tx.onabort = reject;
            tx.objectStore('state').put(text + i, 'key');
          });
        }
        db.close();
      }, kib), { bytes: 4 * kib * 1024, candidates: 3, candidateBytes: 3 * kib * 1024 });
    }
    await scenario('same value', () => page.evaluate(() => {
      for (let i = 0; i < 10; i++) sessionStorage.setItem('same', 'constant');
    }), { bytes: 80, candidates: 0 });
    await scenario('idle 10 min', () => page.evaluate(() => {
      for (let i = 0; i < 10; i++) {
        window.clock += 60000;
        localStorage.setItem('idle', String(i));
      }
    }), { idle: 10, candidates: 0, hourlyBytes: 60 });
    await scenario('Hangul composition', () => page.evaluate(() => {
      const input = document.querySelector('textarea');
      input.dispatchEvent(new CompositionEvent('compositionstart'));
      for (const text of ['ㅎ', '하', '한', '한ㄱ', '한그', '한글']) {
        window.clock += 100;
        input.value = text;
        input.dispatchEvent(new InputEvent('input', { isComposing: true }));
      }
      input.dispatchEvent(new CompositionEvent('compositionend'));
    }), { bytes: 27, candidates: 5, candidateBytes: 21 });
    await scenario('tab A', async () => {
      await scenario('tab B', async () => {
        await Promise.all([page.evaluate(() => localStorage.setItem('shared', 'aaa')),
          other.evaluate(() => localStorage.setItem('shared', 'bb'))]);
      }, { bytes: 2, candidates: 0 }, other);
    }, { bytes: 3, candidates: 0 });

    // Real wall time for the synchronous calling loop, excluding browser startup and setup.
    const samples = [[], []];
    const cpu = [[], []];
    const cdp = engine === chromium ? await context.newCDPSession(page) : null;
    if (cdp) await cdp.send('Performance.enable', { timeDomain: 'threadTicks' });
    const taskTime = async () => (await cdp.send('Performance.getMetrics')).metrics
      .find(m => m.name === 'TaskDuration').value * 1000;
    for (let round = 0; round < 42; round++) {
      for (const enabled of round % 2 ? [1, 0] : [0, 1]) {
        if (enabled) await command(page, 'start');
        const before = cdp && await taskTime();
        const ms = await page.evaluate(() => {
          const start = window.realNow();
          for (let i = 0; i < 1000; i++) localStorage.setItem('speed', String(i));
          return window.realNow() - start;
        });
        if (cdp && round >= 2) cpu[enabled].push(await taskTime() - before);
        if (enabled) await command(page, 'stop');
        if (round >= 2) samples[enabled].push(ms);
      }
    }
    const quantile = (a, q) => [...a].sort((x, y) => x - y)[Math.ceil(q * a.length) - 1];
    const medians = samples.map(a => quantile(a, 0.5).toFixed(2));
    const extra = samples[1].map((ms, i) => (ms - samples[0][i]) / 1000);
    const p95 = quantile(extra, 0.95);
    console.log(engine.name(), browser.version(), rows.length, 'scenarios passed');
    console.table(rows.map(([scenario, bytes, candidates, simulatedBytes, idle]) =>
      ({ scenario, bytes, candidates, simulatedBytes, idle })));
    console.log('Median ms per 1000 localStorage calls (baseline / observed):', medians.join(' / '));
    console.log('p95 paired batch overhead (ms/call):', p95.toFixed(5));
    let rendererCpu = null;
    if (cdp) {
      const [base, on] = cpu.map(a => quantile(a, 0.5));
      rendererCpu = { baselineMs: base, observedMs: on, deltaPercent: (on / base - 1) * 100,
        targetPercent: 3, withinTarget: on <= base * 1.03 };
      if (!rendererCpu.withinTarget) console.warn('Advisory: renderer CPU increase exceeds 3%');
      console.log('Renderer task CPU ms per 1000 calls:', base.toFixed(3), on.toFixed(3),
        'delta %', ((on / base - 1) * 100).toFixed(1));
    }
    const costs = await page.evaluate(() => {
      const payload = { draft: '한글'.repeat(128 * 1024) };
      const encoder = new TextEncoder();
      const start = window.realNow();
      let bytes = 0;
      for (let i = 0; i < 30; i++) bytes += encoder.encode(JSON.stringify(payload)).length;
      return { bytes, ms: window.realNow() - start };
    });
    console.log('JSON + UTF8 reference only, 30 x 768 KiB:', costs.ms.toFixed(2), 'ms,', costs.bytes, 'B');
    return {
      engine: engine.name(), browserVersion: browser.version(), workloads,
      timing: { workload: 'localStorage.setItem, short strings, comparison off', callsPerBatch: 1000,
        warmupPairs: 2, pairs: samples[0].length, baselineMs: samples[0], observedMs: samples[1],
        p95BatchAverageExtraMsPerCall: p95, targetMs: 0.2, withinTarget: p95 <= 0.2,
        rendererCpu, cpuSamplesMs: cdp ? { baseline: cpu[0], observed: cpu[1] } : null },
      serializationReference: { iterations: 30, ...costs },
      fileWriteBytes: null, physicalSsdWriteBytes: null,
    };
  } finally {
    await browser.close();
  }
}
const results = [];
for (const engine of [chromium, firefox]) results.push(await run(engine));
mkdirSync('.output', { recursive: true });
const report = { version: pkg.version, generatedAt: new Date().toISOString(), node: process.version,
  platform: process.platform, arch: process.arch, target: 'https://chatgpt.com/fixture',
  synthetic: true, optimizationEnabled: false,
  notes: 'Routes intercepted locally. Null means unmeasured. CPU uses Chromium renderer threadTicks. Candidates are simulated only.',
  results };
writeFileSync('.output/' + base + '-performance.json', JSON.stringify(report, null, 2) + '\n');
assert.ok(results.every(r => r.timing.withinTarget), 'Latency budget exceeded');
