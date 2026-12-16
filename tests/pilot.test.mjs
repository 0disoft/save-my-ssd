import { setupDraftFixture } from './draft-fixture.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { chromium } from 'playwright';
import { draftPolicy, draftRule as signature } from '../adapters/chatgpt.ts';
import { grant, policyFor } from '../core/registry.ts';
const approval = grant(draftPolicy);
import { observe } from '../core/observer.ts';
import { isSnapshot } from '../core/metrics.ts';

test('pilot is restricted to the reviewed Chromium new-chat route', () => {
  assert.ok(policyFor('https://chatgpt.com/', 'chrome'));
  assert.equal(!!policyFor('https://chatgpt.com/', 'firefox'), false);
  for (const url of ['http://chatgpt.com/', 'https://chatgpt.com/c/id', 'https://chatgpt.com/?temporary-chat=true',
    'https://chatgpt.com/#settings', 'https://claude.ai/', 'https://chatgpt.com.example.org/']) {
    assert.equal(!!policyFor(url, 'chrome'), false);
  }
});

test('ChatGPT scheduler preserves cancellation, immediate flush and fallback', async t => {
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage();
  await setupDraftFixture(page);
  const command = action => page.evaluate('(' + observe.toString() + ')("chatgpt.com","' +
    action + '",' + JSON.stringify(approval) + ')');
  assert.equal((await command('start')).pilot.state, 'waiting');
  await page.locator('div').focus();
  await page.keyboard.insertText('a');
  await page.waitForFunction(() => saves.length === 1);
  assert.equal((await command('read')).pilot.adjusted, 0);
  await page.evaluate(() => write('mixed'));
  assert.equal((await command('read')).pilot.state,'waiting');
  await page.evaluate(() => write());
  await page.keyboard.insertText('b');
  const active = await command('read');
  assert.ok(isSnapshot(active));
  assert.equal(active.pilot.adjusted, 1);
  assert.equal(active.pilot.confirmed, false);
  await page.evaluate(() => clearTimeout(window.timer));
  await page.keyboard.insertText('c');
  await page.evaluate(() => window.dispatchEvent(new Event('blur')));
  assert.deepEqual(await page.evaluate(() => saves), ['a', 'abc']);
  await page.keyboard.insertText('d');
  assert.equal((await command('stop')).pilot.adjusted, 3);
  assert.ok(await page.evaluate(() => original[0] === setTimeout && original[1] === clearTimeout));
  assert.deepEqual(await page.evaluate(() => saves), ['a', 'abc', 'abcd']);

  for (const mode of ['unknown', 'wrongType', 'abort']) {
    await command('start');
    await page.evaluate(m => write(m), mode);
    assert.equal((await command('read')).pilot.state, 'paused');
    assert.ok(await page.evaluate(() => original[0] === setTimeout));
    await command('stop');
  }
  await command('start');
  await page.evaluate(() => write());
  await page.keyboard.insertText('e');
  await page.waitForFunction(() => saves.length >= 4);
  assert.deepEqual(await page.evaluate(() => saves), ['a', 'abc', 'abcd', 'abcde']);
  await page.evaluate(() => history.pushState(null, '', '/c/other'));
  assert.equal((await command('read')).pilot.state, 'paused');
  await command('stop');
});

for (const [kind, patch] of [
  ['callback', { callback: '()=>{ P(e,o) }' }],
  ['assets', { ...Object.fromEntries(['scheduler','update','draft'].map(k => [k, signature[k].replace('.js:', '-new.js:')])), callers: signature.callers.map(c => c.replace('.js:', '-new.js:')) }],
]) test('changed draft ' + kind + ' keeps the original timer and disables adjustment', async t => {
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage();
  await setupDraftFixture(page, patch);
  const command = action => page.evaluate('(' + observe.toString() + ')("chatgpt.com","' +
    action + '",' + JSON.stringify(approval) + ')');
  await command('start');
  await page.evaluate(() => write());
  await page.locator('div').focus();
  await page.keyboard.insertText('kept');
  assert.deepEqual((await command('read')).pilot, { state: 'paused', adjusted: 0, writes: 1,
    reason: kind === 'assets' ? 'assets' : 'scheduler', confirmed: false, pending: 0 });
  await page.waitForFunction(() => saves.length === 1);
  assert.deepEqual(await page.evaluate(() => saves), ['kept']);
  await command('stop');
});

test('draft journal separates mixed transactions, aborts, sync failures and pending puts', async t => {
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage();
  await setupDraftFixture(page);
  await page.evaluate(() => {
    window.addEventListener('report', e => {
      if (e.detail.startsWith('F')) window.report = JSON.parse(e.detail.slice(1));
    });
  });
  await page.evaluate('(' + observe + ')("chatgpt.com","start",null,"https:",false,"report")');
  const r = await page.evaluate(async () => {
    const db = await new Promise(resolve => {
      const open = indexedDB.open('codex-browser-host');
      open.onsuccess = () => resolve(open.result);
    });
    const key = 'codex.browser.persistedAtomState';
    const value = { 'composer-prompt-drafts-v2': {}, 'chatgpt-conversation-prompt-drafts-v2': {} };
    await new Promise(resolve => {
      const tx = db.transaction('records', 'readwrite');
      const store = tx.objectStore('records');
      store.put('x'.repeat(10000), 'other');
      store.put(value, key);
      store.add('duplicate', 'other').onerror = e => e.preventDefault();
      try { store.put(() => {}, key); } catch { /* DataCloneError */ }
      tx.oncomplete = resolve;
    });
    await write('abort');
    // The site's onabort resolves before later event listeners have run.
    await new Promise(resolve => setTimeout(resolve, 0));
    db.transaction('records', 'readwrite').objectStore('records').put(value, key);
    window[Symbol.for('save-my-ssd.observer.v7')](true);
    return window.report;
  });
  assert.deepEqual([r.requests, r.writes, r.failed, r.failures], [4, 1, 2, 3]);
  assert.equal(r.requests - r.writes - r.failed, 1);
  assert.equal(r.missing, 0);
  assert.ok(r.targetBytes > 0 && r.targetBytes < r.dbCompletedBytes);
});

test('only cancellation after the original deadline and before the new deadline is a merge candidate',async t=>{
  const browser=await chromium.launch();
  t.after(()=>browser.close());
  const page=await browser.newPage();
  await setupDraftFixture(page);
  await page.evaluate(()=>{window.clock=0;Object.defineProperty(performance,'now',{value:()=>clock})});
  await page.evaluate('('+observe+')("chatgpt.com","start",'+JSON.stringify(approval)+')');
  await page.evaluate(()=>write());
  await page.waitForFunction(()=>window[Symbol.for('save-my-ssd.observer.v7')](false).pilot.state==='active');
  await page.locator('div').focus();
  for(const [gap,n] of [[150,0],[250,1],[450,2],[1000,2]]){
    await page.keyboard.insertText('a');
    const result=await page.evaluate(ms=>{clock+=ms;clearTimeout(timer);return window[Symbol.for('save-my-ssd.observer.v7')](false)},gap);
    assert.equal(result.pilot.merges??0,n);
    assert.ok(isSnapshot(result));
  }
  await page.keyboard.insertText('b');
  assert.equal(await page.evaluate(()=>{clock+=500;dispatchEvent(new Event('blur'));return window[Symbol.for('save-my-ssd.observer.v7')](true).pilot.merges}),2);
});

test('unreviewed guest textarea cannot arm a reviewed contenteditable timer',async t=>{
  const browser=await chromium.launch();
  t.after(()=>browser.close());
  const page=await browser.newPage();
  await setupDraftFixture(page);
  await page.evaluate('('+observe.toString()+')("chatgpt.com","start",'+JSON.stringify(approval)+')');
  await page.evaluate(()=>{
    const box=document.createElement('textarea');
    box.id='mobile-composer-prompt';
    document.body.append(box);
    box.focus();
  });
  await page.keyboard.insertText('guest');
  const state=await page.evaluate(()=>window[Symbol.for('save-my-ssd.observer.v7')](true));
  assert.equal(state.pilot.reason,'editor');
  assert.equal(state.pilot.adjusted,0);
});
