import { test } from 'node:test';
import assert from 'node:assert/strict';
import { chromium, firefox } from 'playwright';
import { observe } from '../core/observer.ts';
import { isSnapshot } from '../core/metrics.ts';

for (const engine of [chromium, firefox]) {
  test(engine.name() + ' storage observation preserves native behavior', async t => {
    const browser = await engine.launch();
    t.after(() => browser.close());
    const page = await browser.newPage();
    await page.route('**/*', route => route.fulfill({ contentType: 'text/html', body: '<main></main>' }));
    await page.goto('https://chatgpt.com/');
    const command = action => page.evaluate('(' + observe.toString() + ')("chatgpt.com","' + action + '")');
    await page.evaluate(() => {
      window.orig = [Storage.prototype.setItem, IDBObjectStore.prototype.put];
      localStorage.setItem('private-key', 'secret');
      window.gets = 0;
      const get = Storage.prototype.getItem;
      Storage.prototype.getItem = function (...args) {
        window.gets++;
        return Reflect.apply(get, this, args);
      };
    });
    assert.equal(await command('read'), null);
    assert.ok(isSnapshot(await command('start')));
    await page.evaluate(() => localStorage.setItem('private-key', 'secret'));
    assert.equal(await page.evaluate(() => window.gets), 0);
    assert.equal((await command('start')).localStorage.sets, 1);
    assert.equal((await command('stop')).running, false);
    assert.equal(await command('read'), null);

    const initial = await command('compare');
    assert.ok(initial.compare);
    const web = await page.evaluate(() => {
      let conversions = 0;
      const value = { toString() { conversions++; return 'other'; } };
      const returned = localStorage.setItem('private-key', 'secret');
      localStorage.setItem('private-key', value);
      sessionStorage.setItem('one', 'secret');
      sessionStorage.removeItem('one');
      sessionStorage.clear();
      let error;
      try { localStorage.setItem('bad'); } catch (err) { error = err.name; }
      return [returned === undefined, conversions, error, window.gets, localStorage.getItem('private-key')];
    });
    assert.deepEqual(web, [true, 1, 'TypeError', 2, 'other']);
    const stats = await command('read');
    assert.ok(isSnapshot(stats));
    assert.deepEqual(stats.localStorage, {
      sets: 3, adds: 0, deletes: 0, clears: 0, succeeded: 2, failed: 1, compared: 1, duplicates: 1,
    });
    assert.equal(stats.sessionStorage.succeeded, 3);
    assert.equal(stats.sessionStorage.duplicates, 0);
    assert.doesNotMatch(JSON.stringify(stats), /private-key|secret|other/);

    const db = await page.evaluate(async () => {
      const database = await new Promise((resolve, reject) => {
        const open = indexedDB.open('fixture');
        open.onupgradeneeded = () => open.result.createObjectStore('items');
        open.onsuccess = () => resolve(open.result);
        open.onerror = () => reject(open.error);
      });
      const results = [];
      const batch = (write, mode = 'readwrite') => new Promise(resolve => {
        const tx = database.transaction('items', mode);
        tx.oncomplete = () => resolve('complete');
        tx.onabort = () => resolve('abort');
        write(tx.objectStore('items'), tx);
      });
      results.push(await batch(store => {
        const req = store.add('secret', 1);
        results.push(req instanceof IDBRequest);
        store.put('saved', 2);
        store.delete(1);
      }));
      results.push(await batch((store, tx) => {
        const req = store.put('rolled back', 2);
        req.onsuccess = () => tx.abort();
      }));
      results.push(await batch(store => {
        const duplicate = store.add('duplicate', 2);
        duplicate.onerror = event => {
          results.push(duplicate.error.name);
          event.preventDefault();
        };
        store.put('third', 3);
      }));
      results.push(await batch(store => {
        try { store.clear(); } catch (err) { results.push(err.name); }
        const read = store.get(2);
        read.onsuccess = () => results.push(read.result);
      }, 'readonly'));
      results.push(await batch(store => { store.clear(); }));
      database.close();
      return results;
    });
    assert.deepEqual(db, [true, 'complete', 'abort', 'ConstraintError', 'complete',
      'ReadOnlyError', 'saved', 'complete', 'complete']);
    const end = await command('stop');
    assert.ok(isSnapshot(end));
    assert.deepEqual(end.indexedDB, {
      sets: 3, adds: 2, deletes: 1, clears: 2, succeeded: 5, failed: 3, compared: 0, duplicates: 0,
    });
    assert.equal(end.traffic.indexedDB.completedBytes, 16);
    assert.equal(end.traffic.indexedDB.bytes, 36);
    assert.equal(end.committed, 3);
    assert.equal(end.aborted, 1);
    assert.equal(await page.evaluate(() => window.orig[0] === Storage.prototype.setItem &&
      window.orig[1] === IDBObjectStore.prototype.put), true);
    assert.equal(await command('read'), null);

    await command('start');
    await page.evaluate(() => {
      const wrapped = Storage.prototype.setItem;
      window.later = function (...args) { return wrapped.apply(this, args); };
      Storage.prototype.setItem = window.later;
    });
    assert.equal((await command('read')).intact, false);
    await command('stop');
    assert.ok(await page.evaluate(() => Storage.prototype.setItem === window.later));
    await command('start');
    await page.evaluate(() => window.dispatchEvent(new PageTransitionEvent('pagehide')));
    assert.equal(await command('read'), null);
    assert.ok(await page.evaluate(() => IDBObjectStore.prototype.put === window.orig[1]));

    // A failure midway through installation must also restore the earlier hooks.
    await page.evaluate(() => Object.freeze(Storage.prototype));
    await assert.rejects(command('start'));
    assert.equal(await command('read'), null);
    assert.ok(await page.evaluate(() => IDBObjectStore.prototype.put === window.orig[1]));
  });
}

test('rejects malformed, excessive or inconsistent page statistics', () => {
  const row = { sets: 1, adds: 0, deletes: 0, clears: 0, succeeded: 1, failed: 0, compared: 0, duplicates: 0 };
  const flow = { bytes: 1, completedBytes: 1, exact: 1, sampled: 0, unknown: 0, idle: 0, repeats: 0, gapMs: 0,
    candidates: 0, candidateBytes: 0 };
  const valid = { running: true, compare: false, intact: true, committed: 1, aborted: 0,
    light: false, automatic: false, background: { writes: 0, bytes: 0, idle: 0 },
    pilot: { state: 'off', confirmed: false, writes: 0, adjusted: 0, reason: null, pending: 0 },
    elapsedMs: 10, traffic: { indexedDB: flow, localStorage: flow, sessionStorage: flow },
    indexedDB: row, localStorage: row, sessionStorage: row };
  assert.ok(isSnapshot(valid));
  const empty = Array(8).fill(0);
  assert.ok(isSnapshot({ ...valid, simulation: empty }));
  for (const simulation of [null, [], Array(8), [...empty, 0], [0,0,0,0,0,0,0,'private'],
    [1,0,0,0,0,0,0,0], [0,0,0,0,0,0,0,1], [0,0,0,0,0,1,0,0]])
    assert.equal(isSnapshot({ ...valid, simulation }), false);
  assert.equal(isSnapshot({ ...valid, light: true, simulation: empty }), false);
  assert.equal(isSnapshot({ ...valid, light: true, compare: true }), false);
  for (const change of [{ reason: 'quota' }, { state: 'paused', reason: '__proto__' },
    { state: 'paused', reason: 'private data' }, { confirmed: true }, { confirmed: 'yes' }, { pending: -1 }, { pending: 1 }]) {
    assert.equal(isSnapshot({ ...valid, pilot: { ...valid.pilot, ...change } }), false);
  }
  for (const patch of [{ exact: 2 }, { bytes: -1 }, { unknown: 3 }, { gapMs: 1 },
    { candidates: 1 }, { candidateBytes: 1 }, { idle: 2 }, { key: 'private' }]) {
    assert.equal(isSnapshot({ ...valid, traffic: { ...valid.traffic, indexedDB: { ...flow, ...patch } } }), false);
  }
  for (const data of [null, [], { ...valid, extra: 'secret' }, { ...valid, running: 1 },
    { ...valid, committed: 3 }, { ...valid, aborted: -1 }, { ...valid, localStorage: { ...row, adds: 1 } },
    { ...valid, sessionStorage: { ...row, compared: 1 } }, { ...valid, indexedDB: { ...row, sets: 1e20 } },
    { ...valid, indexedDB: { ...row, failed: 1 } }]) assert.equal(isSnapshot(data), false);
});
