import { test } from 'node:test';
import assert from 'node:assert/strict';
import { chromium } from 'playwright';
import { draftPolicy } from '../adapters/chatgpt.ts';
import { grant } from '../core/registry.ts';
const approval = grant(draftPolicy);
import { observe } from '../core/observer.ts';
import { isSnapshot } from '../core/metrics.ts';
import { setupDraftFixture } from './draft-fixture.mjs';

async function fixture(t) {
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const context = await browser.newContext();
  const page = await context.newPage();
  await setupDraftFixture(page);
  return page;
}

async function command(page, action, enable = true) {
  const result = await page.evaluate('(' + observe.toString() + ')("chatgpt.com","' +
    action + '",' + JSON.stringify(enable ? approval : null) + ')');
  if (result !== null) assert.ok(isSnapshot(result));
  return result;
}

async function arm(page) {
  await command(page, 'start');
  await page.evaluate(() => write());
  await page.waitForFunction(() => window[Symbol.for('save-my-ssd.observer.v7')](false).pilot.state === 'active');
}

async function paused(page, reason) {
  await page.waitForFunction(() => original[0] === setTimeout && original[1] === clearTimeout, null, { timeout: 3000 });
  const state = await command(page, 'read');
  assert.equal(state.running, true);
  assert.equal(state.pilot.state, 'paused');
  assert.equal(state.pilot.reason, reason);
  assert.equal(state.pilot.pending, 0);
}

test('concurrent pilots back off without overwriting chat content or automatically rearming', async t => {
  const first = await fixture(t);
  const second = await first.context().newPage();
  await setupDraftFixture(second);
  await Promise.all([command(first, 'start'), command(second, 'start')]);
  await Promise.all([paused(first, 'conflict'), paused(second, 'conflict')]);
  await command(second, 'stop');
  await first.evaluate(() => write());
  await paused(first, 'conflict');
  await command(first, 'stop');
  await arm(first);
  await command(second, 'start', false);
  await paused(first, 'conflict');
  assert.equal((await command(second, 'read')).pilot.state, 'off');
  await command(first, 'stop');
  await command(second, 'stop');
  await arm(second);
  await command(second, 'stop');
});

test('exclusive lock cannot be stolen and a missing coordination API prevents activation', async t => {
  const page = await fixture(t);
  await page.evaluate(() => new Promise(resolve => {
    navigator.locks.request('save-my-ssd.draft.v5', () => new Promise(release => {
      window.unlock = release;
      resolve();
    }));
  }));
  await command(page, 'start');
  await paused(page, 'conflict');
  await command(page, 'stop');
  await page.evaluate(() => { window.unlock(); window.BroadcastChannel = undefined; });
  await command(page, 'start');
  await paused(page, 'coordination');
  await command(page, 'stop');
});

test('quota, offline, timer failure and transaction abort leave native behavior in place', async t => {
  const page = await fixture(t);
  await arm(page);
  const error = await page.evaluate(() => {
    try { localStorage.setItem('overflow', 'x'.repeat(6 * 1024 * 1024)); }
    catch (e) { return e.name; }
  });
  assert.equal(error, 'QuotaExceededError');
  await paused(page, 'quota');
  await command(page, 'stop');

  await arm(page);
  await page.locator('div').focus();
  await page.keyboard.insertText('draft');
  assert.equal((await command(page, 'read')).pilot.pending, 1);
  await page.context().setOffline(true);
  await paused(page, 'offline');
  await page.context().setOffline(false);
  assert.deepEqual(await page.evaluate(() => saves), ['draft']);
  await paused(page, 'offline');
  await command(page, 'stop');

  await arm(page);
  await page.evaluate(() => write('abort'));
  await paused(page, 'aborted');
  await command(page, 'stop');

  await arm(page);
  await page.evaluate(() => { window.P = () => { throw Error('fixture failure'); }; });
  await page.keyboard.insertText('!');
  await page.evaluate(() => window.dispatchEvent(new Event('blur')));
  await paused(page, 'callback');
  await command(page, 'stop');
});

test('freeze, SPA navigation and BFCache events restore the scheduler exactly once', async t => {
  const page = await fixture(t);
  await page.locator('div').focus();
  await arm(page);
  await page.keyboard.insertText('a');
  await page.evaluate(() => document.dispatchEvent(new Event('freeze')));
  await paused(page, 'lifecycle');
  await command(page, 'stop');
  await arm(page);
  await page.keyboard.insertText('b');
  await page.evaluate(() => history.pushState(null, '', '/c/another'));
  await paused(page, 'navigation');
  await command(page, 'stop');
  await page.evaluate(() => history.replaceState(null, '', '/'));
  await arm(page);
  await page.keyboard.insertText('c');
  await page.evaluate(() => {
    window.dispatchEvent(new PageTransitionEvent('pagehide', { persisted: true }));
    window.dispatchEvent(new PageTransitionEvent('pageshow', { persisted: true }));
  });
  assert.equal(await command(page, 'read'), null);
  assert.deepEqual(await page.evaluate(() => saves), ['a', 'ab', 'abc']);
  await arm(page);
  await command(page, 'stop');
});

test('unconfirmed draft callback times out and a new session needs a fresh commit', async t => {
  const page = await fixture(t);
  await arm(page);
  await page.locator('div').focus();
  await page.keyboard.insertText('x');
  await page.waitForFunction(() => saves.length === 1);
  await page.evaluate(() => write());
  assert.equal((await command(page, 'read')).pilot.confirmed, false);
  await page.waitForFunction(() => original[0] === setTimeout, null, { timeout: 8000 });
  await paused(page, 'timeout');
  await command(page, 'stop');
  const next = await command(page, 'start');
  assert.equal(next.pilot.state, 'waiting');
  assert.equal(next.pilot.writes, 0);
  await command(page, 'stop');
});

test('normal reload restores a committed draft and simulated send does not resurrect it', async t => {
  const page = await fixture(t);
  await arm(page);
  await page.evaluate(() => {
    window.P = () => { window.saved = write('save', document.querySelector('div').textContent); };
  });
  await page.locator('div').focus();
  await page.keyboard.insertText('한글 draft');
  await page.evaluate(() => window.dispatchEvent(new Event('blur')));
  await page.evaluate(() => window.saved);
  assert.equal(await page.evaluate(() => readDraft()), '한글 draft');
  await setupDraftFixture(page);
  assert.equal(await command(page, 'read'), null);
  assert.equal(await page.evaluate(() => readDraft()), '한글 draft');
  await arm(page);
  await page.evaluate(() => {
    window.P = () => { window.saved = write('save', document.querySelector('div').textContent); };
    document.addEventListener('keydown', event => {
      if (event.key !== 'Enter') return;
      event.preventDefault();
      document.querySelector('div').textContent = '';
      window.resetDone = write('reset');
    });
  });
  await page.locator('div').focus();
  await page.keyboard.insertText('send fixture');
  assert.equal((await command(page, 'read')).pilot.pending, 1);
  await page.keyboard.press('Enter');
  await page.evaluate(() => window.resetDone);
  await paused(page, 'reset');
  await page.waitForTimeout(1100);
  assert.equal(await page.evaluate(() => readDraft()), null);
  await command(page, 'stop');
});

test('renderer crash preserves only the last committed draft and releases the lock', { timeout: 35000 }, async t => {
  const page = await fixture(t);
  await arm(page);
  await page.evaluate(() => write('save', 'committed'));
  await page.locator('div').focus();
  await page.keyboard.insertText('pending');
  assert.equal((await command(page, 'read')).pilot.pending, 1);
  const session = await page.context().newCDPSession(page);
  const crashed = page.waitForEvent('crash', { timeout: 25000 });
  void session.send('Page.crash').catch(() => {});
  await crashed;
  const next = await page.context().newPage();
  await setupDraftFixture(next);
  assert.equal(await command(next, 'read'), null);
  assert.equal(await next.evaluate(() => readDraft()), 'committed');
  await arm(next);
  await command(next, 'stop');
});


test('long Korean IME input is confirmed only after the adjusted transaction completes', async t => {
  const page = await fixture(t);
  await arm(page);
  const client = await page.context().newCDPSession(page);
  await page.locator('div').focus();
  await page.evaluate(() => {
    window.P = () => { window.saved = write('save', document.querySelector('div').textContent); };
    document.querySelector('div').oninput = () => { clearTimeout(window.timer); window.timer = caller(); };
  });
  for (const text of ['ㅎ', '하', '한']) {
    await client.send('Input.imeSetComposition', { text, selectionStart: 1, selectionEnd: 1 });
  }
  await client.send('Input.insertText', { text: '한' });
  const tail = '글 입력 확인 '.repeat(1000) + '끝';
  await page.keyboard.insertText(tail);
  const before = (await command(page, 'read')).pilot;
  assert.ok(before.adjusted > 0);
  assert.equal(before.confirmed, false);
  await page.evaluate(() => window.dispatchEvent(new Event('blur')));
  await page.evaluate(() => window.saved);
  assert.equal((await command(page, 'read')).pilot.confirmed, true);
  assert.equal(await page.evaluate(() => readDraft()), '한' + tail);
  await command(page, 'stop');
});

test('editing invalidates a previous confirmation and a submit flushes only once',async t=>{
  const page=await fixture(t);
  await arm(page);
  await page.locator('div').focus();
  await page.evaluate(()=>{
    window.P=()=>{
      const text=document.querySelector('div').textContent;
      saves.push(text);
      window.saved=write('save',text);
    };
  });
  await page.keyboard.insertText('a');
  await page.evaluate(()=>{dispatchEvent(new Event('submit'));return saved});
  assert.equal((await command(page,'read')).pilot.confirmed,true);
  await page.keyboard.insertText('b');
  const pending=(await command(page,'read')).pilot;
  assert.deepEqual([pending.confirmed,pending.pending],[false,1]);
  await page.evaluate(()=>{clearTimeout(timer);dispatchEvent(new Event('submit'))});
  assert.equal((await command(page,'read')).pilot.pending,0);
  assert.deepEqual(await page.evaluate(()=>saves),['a']);
  assert.equal(await page.evaluate(()=>readDraft()),'a');
  assert.equal((await command(page,'stop')).pilot.confirmed,false);
});

test('composition bypass the adjusted window and editor replacement stops it',async t=>{
  const page=await fixture(t);
  await arm(page);
  await page.locator('div').focus();
  await page.keyboard.insertText('a');
  await page.evaluate(()=>dispatchEvent(new Event('blur')));
  assert.equal((await command(page,'read')).pilot.pending,0);
  const client=await page.context().newCDPSession(page);
  const before=(await command(page,'read')).pilot.adjusted;
  await client.send('Input.imeSetComposition',{text:'하',selectionStart:1,selectionEnd:1});
  assert.equal((await command(page,'read')).pilot.adjusted,before);
  await client.send('Input.insertText',{text:'한'});
  await page.evaluate(()=>{
    const box=document.querySelector('div');
    const next=box.cloneNode(false);
    box.replaceWith(next);
    next.focus();
  });
  await page.keyboard.insertText('x');
  await paused(page,'editor');
  await command(page,'stop');
});
