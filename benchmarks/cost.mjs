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
export async function measureCost(context, chromium) {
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
  const trials = 3;
  for (let round = -3; round < trials * batches; round++) {
    for (let i = 0; i < modes.length; i++) {
      const mode = modes[(i + round + 3) % modes.length];
      if (mode !== 'baseline') await invoke(page, observe,
        ['chatgpt.com', 'start', null, 'https:', true, null, mode === 'light']);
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
      if (mode !== 'baseline') {
        const end = await invoke(page, control, ['chatgpt.com', 'stop', 'https:']);
        assert.equal(end.localStorage.sets, count + individual.length);
        assert.equal(end.light, mode === 'light');
      }
      if (round >= 0) {
        series[mode].batchMs.push(ms);
        if (cdp) series[mode].cpuMs.push(cpu);
        series[mode].individual.push(...individual);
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
    const target = mode === 'light' ? 3 : 8;
    const deltas = cdp ? Array.from({ length: trials }, (_, i) => {
      const mid = a => median(a.slice(i * batches, (i + 1) * batches));
      return (mid(cpuMs) / mid(base.cpuMs) - 1) * 100;
    }) : [];
    const rendererCpu = cdp ? { cpuMs, trialDeltaPercent: deltas, deltaPercent: median(deltas),
      targetPercent: target, withinTarget: median(deltas) <= target } : null;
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
    warmupRounds: 3, trials, batchesPerTrial: batches, modes: timings };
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
