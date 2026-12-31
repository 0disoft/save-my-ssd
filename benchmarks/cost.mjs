import assert from 'node:assert/strict';
import { observe, control } from '../core/observer.ts';
import { draftPolicy } from '../adapters/chatgpt.ts';
import { grant } from '../core/registry.ts';
const approval = grant(draftPolicy);
import { setupDraftFixture } from '../tests/draft-fixture.mjs';

const quantile = (a, q) => [...a].sort((x, y) => x - y)[Math.ceil(q * a.length) - 1];
const median = a => quantile(a, 0.5);
const invoke = (page, fn, args) => page.evaluate('(' + fn.toString() + ')(...' + JSON.stringify(args) + ')');

// Use a fresh document with the real performance clock, isolated from virtual input spacing.
export async function measureCost(context, chromium, continuous = true) {
  console.log(continuous ? 'Continuous observation' : 'Reinstall per batch');
  const page = await context.newPage();
  await page.goto('https://chatgpt.com/fixture');
  const cdp = chromium ? await context.newCDPSession(page) : null;
  if (cdp) await cdp.send('Performance.enable', { timeDomain: 'threadTicks' });
  const taskTime = async () => (await cdp.send('Performance.getMetrics')).metrics
    .find(m => m.name === 'TaskDuration').value * 1000;
  const modes = ['baseline', 'light', 'detailed'];
  const series = Object.fromEntries(modes.map(m => [m, { batchMs: [], cpuMs: [], individual: [] }]));
  const count = 1000;
  const batches = 15;
  // Rotate through all three orders three times for Chromium threadTicks.
  // A single rotation can exceed the CPU budget even with identical workloads.
  const trials = chromium ? 9 : 3;
  // Keep the original reinstallation workload as a separate cold-start series.
  // Rotate the order in both workloads. In a continuous trial the same hooks
  // remain installed throughout warmup and all 15 measured batches.
  const block = continuous ? batches : 1;
  const warmup = continuous ? 1 : 0;
  for (let round = continuous ? 0 : -3; round < trials * batches / block; round++) {
    for (let i = 0; i < modes.length; i++) {
      const mode = modes[(i + round + 3) % modes.length];
      if (mode !== 'baseline') await invoke(page, observe,
        ['chatgpt.com', 'start', null, 'https:', true, null, mode === 'light']);
      for (let batch = -warmup; batch < block; batch++) {
        const before = cdp && await taskTime();
        const ms = await page.evaluate(n => {
          const start = performance.now();
          for (let i = 0; i < n; i++) localStorage.setItem('speed', String(i));
          return performance.now() - start;
        }, count);
        const cpu = cdp && await taskTime() - before;
        const individual = await page.evaluate(() => {
          const values = [];
          for (let i = 0; i < 200; i++) {
            const start = performance.now();
            localStorage.setItem('speed', String(i));
            values.push(performance.now() - start);
          }
          return values;
        });
        if (round >= 0 && batch >= 0) {
          series[mode].batchMs.push(ms);
          if (cdp) series[mode].cpuMs.push(cpu);
          series[mode].individual.push(...individual);
        }
      }
      if (mode !== 'baseline') {
        const end = await invoke(page, control, ['chatgpt.com', 'stop', 'https:']);
        assert.equal(end.localStorage.sets, (count + 200) * (block + warmup));
        assert.equal(end.light, mode === 'light');
      }
    }
  }
  const timings = {};
  const base = series.baseline;
  for (const mode of modes) {
    const { batchMs, cpuMs, individual } = series[mode];
    const p95 = quantile(batchMs.map((ms, i) => (ms - base.batchMs[i]) / count), 0.95);
    const single = quantile(individual, 0.95);
    const extra = single - quantile(base.individual, 0.95);
    const target = mode === 'light' ? 3 : 6;
    const deltas = cdp ? Array.from({ length: trials }, (_, i) => {
      const mid = a => median(a.slice(i * batches, (i + 1) * batches));
      return (mid(cpuMs) / mid(base.cpuMs) - 1) * 100;
    }) : [];
    const rendererCpu = cdp ? { cpuMs, trialDeltaPercent: deltas, deltaPercent: median(deltas),
      rangePercent: [Math.min(...deltas), Math.max(...deltas)], targetPercent: target, withinTarget: median(deltas) <= target } : null;
    if (rendererCpu && !rendererCpu.withinTarget) console.warn('CPU budget exceeded:', mode, rendererCpu.deltaPercent);
    // v0.10 release run used virtual timestamps inside the observer. Report
    // differences as historical context, not a like-for-like regression gate.
    const reference = chromium ? 0.0021 : 0.007;
    timings[mode] = { batchMs, medianMs: median(batchMs), p95BatchAverageExtraMsPerCall: p95,
      previous: mode === 'detailed' ? { version: '0.10.0', batchExtraP95Ms: reference,
        differenceMs: p95 - reference, clockChanged: true } : null,
      individualSamples: individual.length, singleP95Ms: single, singleP95DifferenceMs: extra,
      targetMs: 0.2, withinTarget: extra <= 0.2 && p95 <= 0.2, rendererCpu };
    console.log(mode, 'batch ms', median(batchMs).toFixed(3), 'additional ms/call p95', p95.toFixed(5),
      'single p95 ms', single.toFixed(3), 'CPU delta %', rendererCpu?.deltaPercent.toFixed(2) ?? 'n/a');
  }
  await page.close();
  return { workload: 'localStorage.setItem, short strings, comparison off', callsPerBatch: count,
    continuous, warmupRounds: 3, trials, batchesPerTrial: batches, modes: timings };
}

// Separately exercise trusted input and a matching timer. The fixture cancels
// each previous reservation. Counts here are not a real-site savings estimate.
export async function measureDraft(browser) {
  const runs = [];
  for (const enabled of [false, true]) {
    const page = await browser.newPage();
    await setupDraftFixture(page);
    await invoke(page, observe, ['chatgpt.com', 'start', enabled ? approval : null]);
    await page.evaluate(() => write());
    if (enabled) await page.waitForFunction(() => window[Symbol.for('save-my-ssd.observer.v7')](false).pilot.state === 'active');
    await page.locator('div').focus();
    const start = performance.now();
    for (let i = 0; i < 20; i++) {
      await page.evaluate(() => clearTimeout(window.timer));
      await page.keyboard.insertText('a');
    }
    const wallMs = performance.now() - start;
    const result = await invoke(page, control, ['chatgpt.com', 'stop', 'https:']);
    assert.equal(result.pilot.adjusted, enabled ? 20 : 0);
    if (enabled) assert.equal(await page.evaluate(() => saves.at(-1)?.length), 20);
    runs.push({ enabled, inputs: 20, adjusted: result.pilot.adjusted, wallMs });
    await page.close();
  }
  return runs;
}

// Retry a budget miss in fresh documents. Compare like modes only.
export function repeatedOverruns(samples) {
  return ['light', 'detailed'].filter(mode => samples.length > 0 && samples.every(
    sample => sample.modes[mode].rendererCpu?.withinTarget === false));
}

export async function measureSeries(context, chromium, continuous) {
  const samples = [await measureCost(context, chromium, continuous)];
  while (samples.length < 3 && repeatedOverruns(samples).length)
    samples.push(await measureCost(context, chromium, continuous));
  return samples;
}

// Include the MAIN journal but not extension IPC. Await transaction completion
// so a fast return from put() alone cannot look like a successful write.
export async function measureStorage(context) {
  const page = await context.newPage();
  await page.goto('https://chatgpt.com/fixture');
  await page.evaluate(async () => {
    window.db = await new Promise((resolve, reject) => {
      const request = indexedDB.open('cost');
      request.onupgradeneeded = () => request.result.createObjectStore('drafts');
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
    addEventListener('cost-report', e => {
      if (e.detail.startsWith('F')) window.finalReport = JSON.parse(e.detail.slice(1));
    });
  });
  const results = [];
  const count = 200;
  for (const store of ['localStorage', 'indexedDB']) {
    const series = [];
    for (const mode of ['baseline', 'light', 'lightHistory', 'detailed', 'detailedHistory']) {
      const history = mode.endsWith('History');
      if (mode !== 'baseline') await invoke(page, observe, ['chatgpt.com', 'start', null, 'https:', true,
        history ? 'cost-report' : null, mode.startsWith('light')]);
      const batchMs = await page.evaluate(async ({ count, store }) => {
        window.finalReport = null;
        const values = [];
        for (let i = 0; i < 10; i++) {
          const start = performance.now();
          if (store === 'localStorage') {
            for (let j = 0; j < count; j++) localStorage.setItem('draft', String(j));
          } else {
            await new Promise((resolve, reject) => {
              const tx = window.db.transaction('drafts', 'readwrite');
              tx.oncomplete = resolve;
              tx.onabort = () => reject(tx.error);
              const drafts = tx.objectStore('drafts');
              for (let j = 0; j < count; j++) drafts.put(String(j), 'draft');
            });
          }
          if (i) values.push(performance.now() - start);
        }
        return values;
      }, { count, store });
      if (mode !== 'baseline') {
        const end = await invoke(page, control, ['chatgpt.com', 'stop', 'https:']);
        assert.equal(end[store].succeeded, count * 10);
        const final = await page.evaluate(() => window.finalReport);
        if (history) assert.equal(final.completed, end[store].succeeded);
        else assert.equal(final, null);
      }
      const medianMs = median(batchMs);
      series.push({ mode, batchMs, medianMs, minMs: Math.min(...batchMs), maxMs: Math.max(...batchMs),
        extraMsPerCall: (medianMs - (series[0]?.medianMs ?? medianMs)) / count });
    }
    results.push({ store, count, series });
  }
  await page.close();
  return results;
}
