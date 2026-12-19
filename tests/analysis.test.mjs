import { test } from 'node:test';
import assert from 'node:assert/strict';
import { chromium, firefox } from 'playwright';
import { observe } from '../core/observer.ts';
import { isSnapshot } from '../core/metrics.ts';
import { classify, size } from '../core/classifier.ts';

for (const engine of [chromium, firefox]) {
  test(engine.name() + ' estimates payloads without serializing or retaining user data', async t => {
    const browser = await engine.launch();
    t.after(() => browser.close());
    const page = await browser.newPage();
    await page.route('**/*', r => r.fulfill({ contentType: 'text/html', body: '<main></main>' }));
    await page.goto('https://claude.ai/');
    const run = action => page.evaluate('(' + observe.toString() + ')("claude.ai","' + action + '")');
    await page.evaluate(() => {
      window.clock = 0;
      Object.defineProperty(performance, 'now', { value: () => window.clock });
    });
    await run('start');
    await page.evaluate(() => {
      localStorage.setItem('draft', '한글🎵');
      window.clock += 300;
      localStorage.setItem('draft', 'abc');
      window.clock += 301;
      localStorage.setItem('draft', 'ab한글'.repeat(1024));
      localStorage.removeItem('draft');
      localStorage.setItem('draft', 'a');
      window.clock = 60000;
      Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'hidden' });
      sessionStorage.setItem('draft', 'b');
      document.dispatchEvent(new Event('input', { bubbles: true }));
      sessionStorage.setItem('different', 'c');
      delete document.visibilityState;
    });
    const stats = await run('read');
    assert.ok(isSnapshot(stats));
    assert.deepEqual(stats.background, { writes: 2, bytes: 2, idle: 1 });
    assert.deepEqual(stats.traffic.localStorage, {
      bytes: 8206, completedBytes: 8206, exact: 3, sampled: 1, unknown: 0, idle: 0, repeats: 2,
      gapMs: 601, candidates: 1, candidateBytes: 10,
    });
    const analysis = classify(stats);
    assert.deepEqual(stats.simulation, [0,0,2,13,2,13,0,0]);
    assert.equal(analysis.coverage, 100);
    assert.equal(analysis.idle, 1);
    assert.equal(analysis.meanGap, 301);
    assert.equal(analysis.hourlyBytes, 8208 * 60);
    assert.equal(classify({ ...stats, elapsedMs: 59999 }).hourlyBytes, null);
    assert.equal(size(1024 * 1024), '1 MiB');
    assert.doesNotMatch(JSON.stringify(stats), /draft|different|한글/);
    await run('stop');
    await run('start');
    const effects = await page.evaluate(async () => {
      const db = await new Promise((resolve, reject) => {
        const open = indexedDB.open('fixture');
        open.onupgradeneeded = () => open.result.createObjectStore('items');
        open.onsuccess = () => resolve(open.result);
        open.onerror = () => reject(open.error);
      });
      let reads = 0;
      let serialized = 0;
      const accessor = { get text() { reads++; return 'secret'; } };
      const doc = { data: Array(500).fill('abc') };
      Object.defineProperty(doc, 'toJSON', { value: () => { serialized++; } });
      const cycle = {};
      cycle.self = cycle;
      await new Promise((resolve, reject) => {
        const tx = db.transaction('items', 'readwrite');
        tx.oncomplete = resolve;
        tx.onabort = reject;
        const store = tx.objectStore('items');
        for (const value of [new Blob(['abcd']), new ArrayBuffer(6), new Uint16Array(3),
          new DataView(new ArrayBuffer(4)), accessor, cycle, doc]) store.put(value, 'private');
      });
      db.close();
      return [reads, serialized];
    });
    assert.deepEqual(effects, [1, 0]);
    const end = await run('stop');
    assert.equal(classify(end).coverage, 71);
    assert.ok(isSnapshot(end));
    assert.deepEqual(end.traffic.indexedDB, {
      bytes: 1524, completedBytes: 1524, exact: 4, sampled: 1, unknown: 2, idle: 0, repeats: 0,
      gapMs: 0, candidates: 0, candidateBytes: 0,
    });
    assert.doesNotMatch(JSON.stringify(end), /secret|private/);
    // A synchronous burst shares the idle clock, never across user activity
    // or a microtask boundary. Detailed observation still times every write.
    await page.evaluate(() => { window.clock = 0; });
    await page.evaluate('(' + observe.toString() +
      ')("claude.ai","start",null,"https:",true,null,true)');
    const native = await page.evaluate(async () => {
      const set = Storage.prototype.setItem;
      let conversions = 0;
      for (let i = 0; i < 130; i++) localStorage.setItem('burst', 'x');
      await Promise.resolve();
      window.clock = 29999;
      sessionStorage.setItem('a', 'a');
      window.clock = 30000;
      sessionStorage.setItem('b', 'b');
      // Automatic meters only resume on trusted activity. Write in the
      // same dispatch to check that the cached idle clock is invalidated.
      window.addEventListener('keydown', () => sessionStorage.setItem('c', 'c'), { once: true });
      localStorage.setItem('key', { toString() { conversions++; return 'object'; } });
      /marker/.test('marker');
      localStorage.setItem('key', '한😀', 'extra');
      if (RegExp.input !== 'marker') throw Error('Observation changed page RegExp state');
      let thrown;
      try { set.call({}, 'key', 'value'); } catch (error) { thrown = error.name; }
      return [set.length, conversions, thrown, localStorage.getItem('key')];
    });
    assert.deepEqual(native, [2, 1, 'TypeError', '한😀']);
    await page.keyboard.press('ArrowLeft');
    const burst = await run('stop');
    assert.equal(burst.sessionStorage.succeeded, 3);
    assert.ok(isSnapshot(burst));
    assert.equal(burst.traffic.sessionStorage.idle, 1);
    assert.equal(burst.traffic.localStorage.bytes, 137);
    assert.equal(burst.traffic.localStorage.unknown, 1);
    const light = await page.evaluate('(' + observe.toString() +
      ')("claude.ai","start",null,"https:",true,null,true)');
    assert.ok(light.light && light.automatic);
    await page.evaluate(async () => {
      localStorage.setItem('key', '한글'.repeat(100));
      localStorage.setItem('key', '한글'.repeat(100));
      try { localStorage.setItem('bad'); } catch { /* native error */ }
      const db = await new Promise((resolve, reject) => {
        const open = indexedDB.open('fixture');
        open.onsuccess = () => resolve(open.result);
        open.onerror = reject;
      });
      const tx = db.transaction('items', 'readwrite');
      tx.objectStore('items').put({ private: 'sensitive' }, 'one');
      tx.objectStore('items').put(new Uint8Array(42), 'two');
      await new Promise((resolve, reject) => { tx.oncomplete = resolve; tx.onabort = reject; });
      db.close();
    });
    const summary = await run('stop');
    assert.ok(isSnapshot(summary));
    assert.equal(summary.localStorage.failed, 1);
    assert.equal(summary.localStorage.succeeded, 2);
    assert.equal(summary.traffic.localStorage.bytes, 1200);
    assert.equal(summary.traffic.localStorage.sampled, 2);
    assert.equal(summary.traffic.localStorage.repeats, 0);
    assert.equal(summary.indexedDB.succeeded, 2);
    assert.equal(summary.traffic.indexedDB.unknown, 1);
    assert.equal(summary.traffic.indexedDB.bytes, 42);
    assert.doesNotMatch(JSON.stringify(summary), /sensitive|private/);
    assert.equal(summary.simulation, undefined);
  });
}

for (const engine of [chromium, firefox]) {
  test(engine.name() + ' failed string writes break only the affected storage sequence', async t => {
    const browser = await engine.launch();
    t.after(() => browser.close());
    const page = await browser.newPage();
    await page.route('**/*', r => r.fulfill({ contentType:'text/html', body:'<main></main>' }));
    await page.goto('https://notes.example/');
    await page.evaluate(() => Object.defineProperty(performance, 'now', { value: () => 100 }));
    await page.evaluate('(' + observe + ')("notes.example","start")');
    const result = await page.evaluate(() => {
      localStorage.setItem('draft', 'first');
      sessionStorage.setItem('draft', 'one');
      let failure;
      try { localStorage.setItem(Symbol(), 'bad'); } catch (error) { failure = error.name; }
      localStorage.setItem('draft', 'next');
      sessionStorage.setItem('draft', 'two');
      return { failure, value:localStorage.getItem('draft'),
        stats:window[Symbol.for('save-my-ssd.observer.v7')](true) };
    });
    const { stats } = result;
    assert.equal(result.failure, 'TypeError');
    assert.equal(result.value, 'next');
    assert.ok(isSnapshot(stats));
    assert.equal(stats.localStorage.failed, 1);
    assert.equal(stats.traffic.localStorage.repeats, 0);
    assert.equal(stats.traffic.localStorage.candidates, 0);
    assert.equal(stats.traffic.sessionStorage.repeats, 1);
    assert.deepEqual(stats.simulation, [1,3,1,3,1,3,0,0]);
  });

  test(engine.name() + ' simulates independent windows without changing stored values', async t => {
    const browser = await engine.launch();
    t.after(() => browser.close());
    const page = await browser.newPage();
    await page.route('**/*', r => r.fulfill({ contentType: 'text/html', body: '<main></main>' }));
    await page.goto('https://notes.example/');
    await page.evaluate(() => {
      window.clock = 0;
      Object.defineProperty(performance, 'now', { value: () => clock });
    });
    await page.evaluate('(' + observe + ')("notes.example","compare")');
    const stats = await page.evaluate(() => {
      const s = localStorage;
      window.clock = 30000;
      for (const [i, gap] of [0, 250, 251, 500, 501, 1000, 1001].entries()) {
        window.clock += gap;
        const value = 'x'.repeat(i + 1);
        s.setItem('draft', value);
        if (s.getItem('draft') !== value) throw Error('delayed write');
      }
      for (let i = 0; i < 3; i++) s.setItem('draft', 'xxxxxxx');
      for (let i = 0; i < 3; i++) {
        try { s.setItem('fail', { toString() { throw Error(); } }); } catch {}
      }
      const read = window[Symbol.for('save-my-ssd.observer.v7')];
      const before = read(false);
      s.setItem('big', 'z'.repeat(262144));
      s.setItem('big', 'last');
      return [before, read(true)];
    });
    assert.ok(stats.every(isSnapshot));
    assert.deepEqual(stats[0].simulation, [1,1,3,6,5,15,0,6]);
    assert.deepEqual(stats[1].simulation, [2,262145,4,262150,6,262159,1,7]);
    assert.deepEqual(classify(stats[1]).patterns, ['errors','same','burst','idle']);
    assert.equal(stats[1].localStorage.succeeded, 12);
    assert.equal(await page.evaluate(() => localStorage.getItem('big')), 'last');
  });
}
