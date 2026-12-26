import { test } from 'node:test';
import assert from 'node:assert/strict';
import { chromium, firefox } from 'playwright';
import { observe } from '../core/observer.ts';
import { validTotals, mergeDaily } from '../core/daily.ts';
import { isSnapshot } from '../core/metrics.ts';
import { setupDraftFixture } from './draft-fixture.mjs';
import { grant, policies } from '../core/registry.ts';

for (const engine of [chromium, firefox]) {
  test(engine.name() + ' rotates at midnight following a skipped local midnight', async t => {
    const browser = await engine.launch();
    t.after(() => browser.close());
    const page = await browser.newPage({ timezoneId: 'America/Santiago' });
    await page.route('**/*', route => route.fulfill({ contentType: 'text/html', body: '<main></main>' }));
    await page.goto('https://notes.example/');
    await page.evaluate(() => {
      window.reports = [];
      window.addEventListener('test', e => {
        if (e.detail.startsWith('F')) reports.push(JSON.parse(e.detail.slice(1)));
      });
      window.clock = 0;
      const start = new Date(2025, 8, 7, 23, 59, 59).getTime();
      Date.now = () => start + clock;
      Object.defineProperty(performance, 'now', { value: () => clock });
    });
    await page.evaluate('(' + observe.toString() + ')("notes.example","start",null,"https:",false,"test")');
    const daily = await page.evaluate(() => {
      localStorage.setItem('draft', 'abc');
      clock = 1000;
      localStorage.setItem('draft', 'abcd');
      clock = 2000;
      window[Symbol.for('save-my-ssd.observer.v7')](true);
      return reports.map(({ date, calls, bytes, durationMs }) => [date, calls, bytes, durationMs]);
    });
    assert.deepEqual(daily, [['2025-09-07', 1, 3, 1000], ['2025-09-08', 1, 4, 1000]]);
  });

  test(engine.name() + ' excludes cross-midnight pairs from daily totals only', async t => {
    const browser = await engine.launch();
    t.after(() => browser.close());
    const page = await browser.newPage({ timezoneId: 'Asia/Seoul' });
    await page.route('**/*', route => route.fulfill({ contentType: 'text/html', body: '<main></main>' }));
    await page.goto('https://notes.example/');
    await page.evaluate(() => {
      window.reports = [];
      window.addEventListener('test', e => reports.push(e.detail));
      window.clock = 0;
      Date.now = () => new Date(2026, 11, 14, 23, 59, 59, 900).getTime() + clock;
      Object.defineProperty(performance, 'now', { value: () => clock });
    });
    await page.evaluate('(' + observe.toString() + ')("notes.example","start",null,"https:",false,"test")');
    const { stats, reports } = await page.evaluate(async () => {
      const db = await new Promise(resolve => {
        const open = indexedDB.open('test');
        open.onupgradeneeded = () => open.result.createObjectStore('records');
        open.onsuccess = () => resolve(open.result);
      });
      async function save(text) {
        localStorage.setItem('draft', text);
        sessionStorage.setItem('draft', text);
        const tx = db.transaction('records','readwrite');
        tx.objectStore('records').put(text, 'draft');
        await new Promise(resolve => { tx.oncomplete = resolve; });
      }
      const delayed = save('123456789');
      clock = 150;
      window.dispatchEvent(new Event('beforeunload'));
      await delayed;
      await save('a');
      clock = 200;
      await save('bc');
      db.close();
      return { stats:window[Symbol.for('save-my-ssd.observer.v7')](true), reports:window.reports };
    });
    assert.ok(isSnapshot(stats));
    for (const area of Object.values(stats.traffic))
      assert.deepEqual([area.repeats, area.candidateBytes], [2, 10]);
    const finals = reports.filter(s => s.startsWith('F'));
    assert.equal(finals.length, 2);
    for (const message of finals) {
      const {date, segment, sequence, inputs, idle, writes, ...totals} = JSON.parse(message.slice(1));
      assert.ok(validTotals(totals));
      assert.deepEqual([totals.calls, totals.bytes, totals.repeats, totals.candidateBytes],
        date === '2026-12-14' ? [3, 27, 0, 0] : [6, 9, 3, 3]);
    }
  });

  test(engine.name() + ' attributes delayed commits to the local request day, preserves compare and session boundaries', async t => {
    const browser = await engine.launch();
    t.after(() => browser.close());
    const page = await browser.newPage({ timezoneId: 'Asia/Seoul' });
    await page.route('**/*', route => route.fulfill({ contentType: 'text/html', body: '<main></main>' }));
    await page.goto('https://notes.example:8443/');
    await page.evaluate(async () => {
      window.reports = [];
      window.addEventListener('test', e => reports.push(e.detail));
      window.clock = 0;
      Date.now = () => new Date(2026, 11, 14, 23, 59, 59).getTime() + clock;
      Object.defineProperty(performance, 'now', { value: () => clock });
      const open = indexedDB.open('test');
      open.onupgradeneeded = () => open.result.createObjectStore('records');
      await new Promise(resolve => { open.onsuccess = resolve; });
      window.db = open.result;
    });
    const run = action => page.evaluate('(' + observe.toString() + ')("notes.example:8443","' + action +
      '",null,"https:",false,"test")');
    await run('compare');
    await page.evaluate(async () => {
      localStorage.setItem('x', 'abc');
      localStorage.setItem('x', 'abc');
      const tx = db.transaction('records', 'readwrite');
      const store = tx.objectStore('records');
      store.put('old', 1);
      window.dispatchEvent(new Event('beforeunload'));
      clock += 2000;
      store.put('today', 2);
      sessionStorage.setItem('s', 'volatile');
      await new Promise(resolve => { tx.oncomplete = resolve; });
      const abort = db.transaction('records', 'readwrite');
      abort.objectStore('records').put('abort', 3);
      abort.abort();
      await new Promise(resolve => { abort.onabort = resolve; });
    });
    const result = await run('stop');
    assert.ok(isSnapshot(result));
    assert.equal(result.traffic.indexedDB.completedBytes, 8);
    assert.equal(result.traffic.localStorage.completedBytes, 3);
    const reports = await page.evaluate(() => reports);
    assert.equal(reports.pop(), 'X');
    const rows = new Map();
    const receipt = crypto.randomUUID();
    for (const report of reports) {
      const { date, segment, sequence, idle, inputs, writes, ...totals } = JSON.parse(report.slice(1));
      assert.ok(validTotals(totals));
      const next = mergeDaily(rows.get(date), receipt, totals, report[0] === 'F');
      assert.ok(next);
      rows.set(date, next);
    }
    assert.equal(rows.size, 2);
    const yesterday = rows.get('2026-12-14').detail;
    const today = rows.get('2026-12-15').detail;
    assert.deepEqual([yesterday.durationMs, today.durationMs], [1000, 1000]);
    assert.deepEqual([yesterday.calls, yesterday.completed, yesterday.unchanged, yesterday.dbCompletedBytes,
      yesterday.localCompletedBytes], [3, 3, 1, 3, 3]);
    assert.deepEqual([today.calls, today.completed, today.failures, today.dbCompletedBytes, today.sessionBytes],
      [3, 2, 1, 5, 8]);
  });
}

test('old observer is stopped before v7 installation and light grants still enforce schema', async t => {
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage();
  await setupDraftFixture(page);
  await page.evaluate(() => {
    const slot = Symbol.for('save-my-ssd.observer.v6');
    window[slot] = stop => { if (stop) { window.retired = true; delete window[slot]; } };
  });
  const run = action => page.evaluate('(' + observe.toString() + ')("chatgpt.com","' + action + '",' +
    JSON.stringify(grant(policies[0])) + ',"https:",true,null,true)');
  const initial = await run('start');
  assert.ok(await page.evaluate(() => window.retired));
  assert.ok(initial.light && isSnapshot(initial));
  assert.equal(initial.pilot.state, 'waiting');
  await page.evaluate(() => write('wrongType'));
  const end = await run('stop');
  assert.ok(isSnapshot(end));
  assert.equal(end.pilot.reason, 'schema');
});
