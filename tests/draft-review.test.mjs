import {firefoxSignatures} from '../adapters/firefox-runtime.ts';
const gecko = firefoxSignatures[0];
import test from 'node:test';
import assert from 'node:assert/strict';
import { chromium, firefox } from 'playwright';
import { candidates, matchFirefox, reviewRoute } from '../adapters/draft-review.ts';
import { draftPolicy, draftRule, matchDraft } from '../adapters/chatgpt.ts';
import { grant, policyFor } from '../core/registry.ts';
import { review } from '../.generated/review.js';
import { setupDraftFixture } from './draft-fixture.mjs';
import { worker } from '../scripts/worker.mjs';

const a = 'aaaaaaaa-1111-4222-8333-aaaaaaaaaaaa';
const b = 'bbbbbbbb-1111-4222-8333-bbbbbbbbbbbb';
const root = 'https://chatgpt.com';
const other = '/c/' + b;
const path = '/c/' + a;

test('trial approvals and routes stay separate from production and private IDs', async () => {
  assert.equal(new Set([draftPolicy, ...candidates].map(grant)).size, 4);
  for (const browser of ['chrome', 'firefox']) {
    const p = reviewRoute(root + path, browser);
    assert.equal(p.enabled, false);
    assert.equal(p, reviewRoute(root + other, browser));
    assert.ok(!grant(p).includes(a));
    assert.equal(policyFor(root + path, browser), undefined);
    assert.ok(!(await worker(browser)).source.includes('c/:id'));
    for (const suffix of ['/c/:id', '/c/test', path + '/', path + '?a', path + '#', '/share/' + a])
      assert.equal(reviewRoute(root + suffix, browser), undefined);
    assert.equal(reviewRoute('https://chatgpt.com.example' + path, browser), undefined);
  }
  const frames = [gecko.scheduler, gecko.update, gecko.draft, gecko.callers[0]];
  const stack = 'proxy@fixture\n' + frames.map(s => 'fn@' + s).join('\n');
  assert.equal(matchFirefox(stack, draftRule.callback), true);
  assert.equal(matchDraft(stack, draftRule.callback), false);
  assert.equal(matchFirefox(stack.replace(gecko.update, 'other'), draftRule.callback), 'scheduler');
  assert.equal(matchFirefox(stack, 'changed'), 'scheduler');
});

async function editor(page, route, patch = {}) {
  const ff = page.context().browser().browserType().name() === 'firefox';
  await setupDraftFixture(page, ff ? {...gecko,...patch}:patch, route);
  await page.evaluate(async () => {
    const db = await new Promise(resolve => {
      const req = indexedDB.open('codex-browser-host');
      req.onsuccess = () => resolve(req.result);
    });
    const key = 'codex.browser.persistedAtomState';
    const field = 'chatgpt-conversation-prompt-drafts-v2';
    const current = () => location.pathname.split('/')[2] || 'new';
    const box = document.querySelector('div');
    window.read = () => new Promise(resolve => {
      const r = db.transaction('records').objectStore('records').get(key);
      r.onsuccess = () => resolve(r.result?.[field] ?? {});
    });
    const records = await read();
    box.textContent = records[current()]?.text ?? '';
    window.calls = 0;
    window.P = () => {
      calls++;
      records[current()] = { text: box.textContent };
      window.saved = new Promise((resolve, reject) => {
        const tx = db.transaction('records', 'readwrite');
        tx.oncomplete = () => resolve();
        tx.onabort = () => reject(Error('commit failed'));
        tx.objectStore('records').put({ 'composer-prompt-drafts-v2': {}, [field]: records }, key);
      });
    };
    box.oninput = () => { clearTimeout(window.timer); window.timer = caller(); };
    window.finals = [];
    addEventListener('journal', e => { if (e.detail.startsWith('F')) finals.push(e.detail); });
  });
  await page.locator('div').focus();
}
const snapshot = (page, stop = false) => page.evaluate(stop =>
  window[Symbol.for('save-my-ssd.observer.v7')](stop), stop);
async function start(page, engine, approved = true) {
  const p = reviewRoute(page.url(), engine);
  const args = [engine, 'chatgpt.com', 'start', approved ? grant(p) : null, 'https:', false, 'journal'];
  const initial = await page.evaluate('(' + review + ')(...' + JSON.stringify(args) + ')');
  assert.equal(initial.pilot.state, approved ? 'waiting' : 'off');
  await page.evaluate(async () => { P(); await saved; calls = 0; });
  if (approved) await page.waitForFunction(() =>
    window[Symbol.for('save-my-ssd.observer.v7')](false).pilot.state === 'active', null, { timeout: 3500 });
}

for (const [engine, type] of [['chrome', chromium], ['firefox', firefox]]) {
  test(engine + ' candidate recovery, target counts and cross-conversation isolation', { timeout: 60000 }, async t => {
    const browser = await type.launch();
    t.after(() => browser.close());
    for (const route of engine === 'chrome' ? [path] : ['/', path]) {
      const page = await browser.newPage();
      await editor(page, route);
      const counts = [];
      for (const approved of [false, true]) {
        await start(page, engine, approved);
        await page.locator('div').evaluate(el => { el.textContent = ''; });
        for (const ch of '가나다라마') {
          await page.keyboard.insertText(ch);
          await page.waitForTimeout(350);
        }
        await page.waitForFunction(() => calls > 0);
        await page.evaluate(() => saved);
        const state = await snapshot(page, true);
        assert.equal(state.pilot.state, approved ? 'active' : 'off');
        assert.equal(state.pilot.confirmed, approved);
        counts.push(state.pilot.writes - 1);
        const report = await page.evaluate(() => finals.at(-1));
        assert.equal(report.includes(a), false);
        assert.equal(JSON.parse(report.slice(1)).writes, state.pilot.writes);
        await editor(page, route);
        assert.equal(await page.locator('div').textContent(), '가나다라마');
      }
      t.diagnostic(JSON.stringify({ engine, scope: route === '/' ? 'new' : 'existing', counts }));
      assert.ok(counts[0] >= 4 && counts[1] > 0 && counts[1] <= counts[0] * .8);
      await start(page, engine);
      await page.locator('div').evaluate(box => getSelection().collapse(box, box.childNodes.length));
      if (engine === 'chrome') {
        const client = await page.context().newCDPSession(page);
        for (const text of ['ㅎ', '하', '한'])
          await client.send('Input.imeSetComposition', { text, selectionStart: 1, selectionEnd: 1 });
        await client.send('Input.insertText', { text: '한' });
        await client.detach();
      }
      await page.keyboard.insertText('붙여넣기'.repeat(120) + '123');
      await page.keyboard.press('Backspace');
      await page.keyboard.press('Backspace');
      const text = await page.locator('div').textContent();
      assert.equal(text, '가나다라마' + (engine === 'chrome' ? '한' : '') + '붙여넣기'.repeat(120) + '1');
      assert.equal((await snapshot(page)).pilot.pending, 1);
      await page.evaluate(url => history.pushState(null, '', url), other);
      await page.evaluate(() => saved);
      const ended = await snapshot(page, true);
      assert.equal(ended.pilot.reason, 'navigation');
      assert.equal(ended.pilot.pending, 0);
      const records = await page.evaluate(() => read());
      assert.equal(records[route === '/' ? 'new' : a].text, text);
      assert.equal(records[b], undefined);
      await editor(page, other);
      assert.equal(await page.locator('div').textContent(), '');
      await page.close();
    }
  });

  test(engine + ' account reset by key range cannot replay a pending conversation', async t=>{
    const browser=await type.launch();
    t.after(()=>browser.close());
    const page=await browser.newPage();
    await editor(page,path);
    await start(page,engine);
    await page.keyboard.insertText('account-a');
    assert.equal((await snapshot(page)).pilot.pending,1);
    await page.evaluate(()=>write('range'));
    assert.equal((await snapshot(page)).pilot.reason,'reset');
    await page.evaluate(()=>{document.querySelector('div').textContent='account-b';});
    await page.waitForTimeout(1100);
    assert.equal(await page.evaluate(()=>calls),0);
    assert.deepEqual(await page.evaluate(()=>read()),{});
  });

  test(engine + ' trial send clears the draft and reset cannot replay an earlier edit', async t => {
    const browser = await type.launch();
    t.after(() => browser.close());
    const page = await browser.newPage();
    for (const route of engine === 'chrome' ? [path] : ['/', path]) {
      await editor(page,route);
      await start(page,engine);
      await page.evaluate(() => {
        const box = document.querySelector('div');
        box.onkeydown = event => {
          if (event.key !== 'Enter') return;
          event.preventDefault();
          window.flushed = calls;
          box.textContent = '';
          P();
        };
      });
      await page.keyboard.insertText('send');
      assert.equal((await snapshot(page)).pilot.pending,1);
      await page.keyboard.press('Enter');
      await page.evaluate(() => saved);
      assert.equal(await page.evaluate(() => flushed),1);
      assert.equal((await snapshot(page)).pilot.pending,0);
      await editor(page,route);
      assert.equal(await page.locator('div').textContent(),'');
      await start(page,engine);
      await page.keyboard.insertText('before reset');
      assert.equal((await snapshot(page)).pilot.pending,1);
      assert.ok(await page.evaluate(() => write('reset')));
      const reset = await snapshot(page);
      assert.equal(reset.pilot.reason,'reset');
      assert.equal(reset.pilot.pending,0);
      await page.waitForTimeout(1100);
      assert.equal(await page.evaluate(() => calls),0);
      assert.deepEqual(await page.evaluate(() => read()),{});
      await editor(page,route);
      assert.equal(await page.locator('div').textContent(),'');
    }
  });

  test(engine + ' existing draft does not replay into a replacement editor; button send flushes first',async t=>{
    const browser=await type.launch();
    t.after(()=>browser.close());
    const page=await browser.newPage();
    await editor(page,path);
    // Force the detached callback path even on engines that flush blur
    // synchronously while the old node is still attached.
    await page.evaluate(()=>addEventListener('blur', e=>e.stopImmediatePropagation(),true));
    await start(page,engine);
    await page.keyboard.insertText('previous editor');
    assert.equal((await snapshot(page)).pilot.pending,1);
    await page.evaluate(()=>{
      const old=document.querySelector('div');
      old.replaceWith(old.cloneNode(false));
    });
    await page.waitForTimeout(1100);
    const state=await snapshot(page,true);
    assert.equal(state.pilot.reason,'editor');
    assert.equal(state.pilot.pending,0);
    assert.equal(await page.evaluate(()=>calls),0);
    await editor(page,path);
    await start(page,engine);
    await page.evaluate(()=>{
      const button=document.createElement('button');
      document.body.append(button);
      button.onclick=()=>{
        window.beforeSend=calls;
        document.querySelector('div').textContent='';
        P();
      };
    });
    await page.keyboard.insertText('click send');
    await page.locator('button').click();
    await page.evaluate(()=>saved);
    assert.equal(await page.evaluate(()=>beforeSend),1);
    assert.equal((await snapshot(page,true)).pilot.pending,0);
    await editor(page,path);
    assert.equal(await page.locator('div').textContent(),'');
  });

  test(engine + ' candidates stop on schema drift, offline and other tabs', { timeout: 35000 }, async t => {
    const browser = await type.launch();
    t.after(() => browser.close());
    const context = await browser.newContext();
    const page = await context.newPage();
    await editor(page, path);
    await start(page, engine);
    await page.evaluate(() => write());
    assert.equal((await snapshot(page, true)).pilot.reason, 'schema');
    await start(page, engine);
    await page.keyboard.insertText('offline');
    await page.evaluate(() => { dispatchEvent(new Event('offline')); dispatchEvent(new Event('online')); });
    await page.evaluate(() => saved);
    assert.equal((await snapshot(page, true)).pilot.reason, 'offline');
    assert.equal(await page.evaluate(() => calls), 1);
    await start(page, engine);
    const second = await page.context().newPage();
    await editor(second, other);
    await start(second, engine, false);
    await page.waitForFunction(() => window[Symbol.for('save-my-ssd.observer.v7')](false).pilot.reason === 'conflict');
    await second.close();
    assert.equal((await snapshot(page, true)).pilot.state, 'paused');
    await editor(page, path, { scheduler: (engine==='firefox' ? gecko : draftRule).scheduler+'0' });
    await start(page, engine);
    await page.keyboard.insertText('native');
    await page.waitForFunction(() => calls === 1);
    const drift = await snapshot(page, true);
    assert.equal(drift.pilot.reason, 'scheduler');
    assert.equal(drift.pilot.adjusted, 0);
    await editor(page, path);
    await start(page, engine);
    await page.keyboard.insertText('닫기');
    const expected = await page.locator('div').textContent();
    assert.equal((await snapshot(page)).pilot.pending, 1);
    const closed = page.waitForEvent('close');
    await page.close({ runBeforeUnload: true });
    await closed;
    const reopened = await context.newPage();
    await editor(reopened, path);
    assert.equal(await reopened.locator('div').textContent(), expected);
  });
}

for (const type of [chromium,firefox]) test(type.name()+' trial isolates 100 round trips including cleared drafts', {timeout:150000}, async t => {
  const browser = await type.launch();
  t.after(() => browser.close());
  const page = await browser.newPage();
  await editor(page,path);
  const expected = {};
  for (let i=0;i<200;i++) {
    const [from,to] = i%2 ? [b,a] : [a,b];
    await start(page,type===chromium?'chrome':'firefox');
    await page.keyboard.press('ControlOrMeta+a');
    const text = i%11 === 10 ? '' : 'draft-' + i;
    if (text) await page.keyboard.insertText(text);
    else await page.keyboard.press('Backspace');
    assert.equal((await snapshot(page)).pilot.pending,1);
    expected[from] = {text};
    const rows = await page.evaluate(async id => {
      history.pushState(null,'','/c/' + id);
      await saved;
      const rows = await read();
      document.querySelector('div').textContent = rows[id]?.text ?? '';
      return rows;
    },to);
    const ended = await snapshot(page,true);
    assert.equal(ended.pilot.reason,'navigation');
    assert.equal(ended.pilot.pending,0);
    assert.deepEqual(rows,expected);
  }
  await page.waitForTimeout(1100);
  assert.deepEqual(await page.evaluate(() => read()),expected);
  assert.equal(await page.evaluate(() => calls),1);
  const finals = await page.evaluate(() => finals);
  assert.equal(finals.length,200);
  assert.ok(!finals.some(s => s.includes(a) || s.includes(b)));
});

test('Firefox trial requires its own approval and suspends adaptive timers on lifecycle changes', async t => {
  const browser = await firefox.launch();
  t.after(() => browser.close());
  const page = await browser.newPage();
  const launch = approval => page.evaluate('(' + review + ')(...' + JSON.stringify([
    'firefox','chatgpt.com','start',approval,'https:',true,'journal',true,null,true,
  ]) + ')');
  for (const route of ['/',path]) {
    await editor(page,route);
    const policy = reviewRoute(page.url(),'firefox');
    for (const wrong of [draftPolicy,reviewRoute(root + (route === '/' ? path : '/'),'firefox')]) {
      assert.equal((await launch(grant(wrong))).pilot.state,'off');
      await snapshot(page,true);
    }
    assert.equal((await launch(grant(policy))).pilot.state,'waiting');
    await page.evaluate(async () => {
      const box = document.querySelector('div');
      box.textContent = '가'.repeat(40000);
      for (let i=0;i<5;i++) { P(); await saved; }
      box.textContent = '';
      calls = 0;
    });
    await page.waitForFunction(() => window[Symbol.for('save-my-ssd.observer.v7')](false).pilot.state === 'active');
    await page.keyboard.press('a');
    assert.equal((await snapshot(page)).pilot.adjusted,0);
    await page.keyboard.press('b');
    assert.equal((await snapshot(page)).pilot.pending,1);
    await page.evaluate(async () => {
      dispatchEvent(new PageTransitionEvent('pageshow',{persisted:true}));
      await saved;
    });
    const state = await snapshot(page,true);
    assert.equal(state.pilot.reason,'lifecycle');
    assert.equal(state.pilot.pending,0);
    assert.equal(await page.evaluate(() => calls),1);
    await editor(page,route);
    assert.equal(await page.locator('div').textContent(),'ab');
    await page.evaluate(() => Object.defineProperty(window,'navigation',{value:undefined}));
    assert.equal((await launch(grant(policy))).pilot.reason,'navigation');
    await page.keyboard.insertText('x');
    assert.equal((await snapshot(page,true)).pilot.adjusted,0);
  }
});

test('Firefox trial flushes on hide and reload, leaving no delayed replay', async t => {
  const browser = await firefox.launch();
  t.after(() => browser.close());
  const page = await browser.newPage();
  for (const route of ['/',path]) {
    await editor(page,route);
    await start(page,'firefox');
    await page.keyboard.insertText('hidden');
    assert.equal((await snapshot(page)).pilot.pending,1);
    await page.evaluate(async () => {
      Object.defineProperty(document,'hidden',{value:true,configurable:true});
      document.dispatchEvent(new Event('visibilitychange',{bubbles:true}));
      delete document.hidden;
      await saved;
    });
    const stopped = await snapshot(page);
    assert.equal(stopped.pilot.reason,'lifecycle');
    assert.equal(stopped.pilot.pending,0);
    await page.waitForTimeout(1100);
    assert.equal(await page.evaluate(()=>calls),1);
    await snapshot(page,true);
    await start(page,'firefox');
    await page.keyboard.insertText('reload');
    const expected = await page.locator('div').textContent();
    assert.equal((await snapshot(page)).pilot.pending,1);
    await page.reload();
    await editor(page,route);
    assert.equal(await page.locator('div').textContent(),expected);
  }
});


import {threadGuard} from '../adapters/conversation-runtime.ts';
import {routeKey,conversationUrl} from '../adapters/conversation.ts';
for(const service of ['chatgpt','gemini'])test(service+' rejects stale entries across 100 synthetic conversation changes',async t=>{
 const browser=await chromium.launch();
 t.after(()=>browser.close());
 const page=await browser.newPage();
 await page.route('**/*',r=>r.fulfill({body:'<body></body>',contentType:'text/html'}));
 const paths=service==='chatgpt'?[root+path,root+other]:['a','b'].map(x=>'https://gemini.google.com/app/'+x.repeat(16));
 await page.goto(paths[0]);
 await page.addScriptTag({content:`const conversationUrl=${JSON.stringify(conversationUrl)};${routeKey};${threadGuard}`});
 assert.equal(await page.evaluate(async urls=>{
   const guards=[];
   for(let i=0;i<100;i++){
     const current=threadGuard(location.href);
     if(!current())return false;
     guards.push(current);
     history.pushState(null,'',urls[(i+1)%2]);
     if(guards.some(f=>f()))return false;
     if(i%20===19)await new Promise(r=>setTimeout(r,100));
   }
   return true;
 },paths),true);
});
