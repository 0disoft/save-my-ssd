import { test } from 'node:test';
import assert from 'node:assert/strict';
import { chromium, firefox } from 'playwright';
import { observe } from '../core/observer.ts';
import { pressure } from '../core/adaptive.ts';
import { reviewOwner } from '../adapters/idle-review.ts';
import { isSnapshot } from '../core/metrics.ts';
import { setupDraftFixture } from './draft-fixture.mjs';

test('late completions cannot restore pre-hide pressure', () => {
  const gate = pressure(() => 0);
  const prior = gate.revision;
  gate.completed(65536,prior);
  gate.completed(65536,prior);
  assert.ok(gate.ready());
  gate.reset();
  gate.completed(65536,prior);
  gate.completed(65536,gate.revision);
  assert.equal(gate.ready(),false);
  gate.completed(65536,gate.revision);
  assert.ok(gate.ready());
});

for (const engine of [chromium,firefox]) {
  test(engine.name() + ' automatic meter skips idle object walks, wakes on trusted input and never polls', async t => {
    const browser = await engine.launch();
    t.after(()=>browser.close());
    const page = await browser.newPage();
    await setupDraftFixture(page);
    await page.evaluate(() => {
      window.clock = 0;
      Object.defineProperty(performance,'now',{value:()=>clock});
      window.polls = window.reports = 0;
      window.setInterval = () => { polls++; };
      const schedule = window.setTimeout;
      window.timers = [];
      window.setTimeout = (fn,ms,...args) => {
        timers.push(ms);
        return schedule(fn,ms,...args);
      };
      addEventListener('summary',()=>reports++);
    });
    await page.evaluate('(' + observe + ')("chatgpt.com","start",null,"https:",true,"summary")');
    const read = () => page.evaluate(()=>window[Symbol.for('save-my-ssd.observer.v7')](false));
    await page.evaluate(async () => {
      window.clock = 29999;
      await write('save','a');
      localStorage.setItem('x','a');
      clock++;
      dispatchEvent(new Event('input'));
      for (let i=0;i<4;i++) {
        await write('save','a');
        localStorage.setItem('x','a');
      }
      clock += 8*3600000;
    });
    const idle = await read();
    assert.ok(isSnapshot(idle));
    assert.equal(idle.traffic.indexedDB.unknown,4);
    assert.equal(idle.traffic.indexedDB.idle,4);
    assert.equal(idle.traffic.localStorage.repeats,0);
    // Only the one-shot expiration for an abandoned staged injection.
    assert.deepEqual(await page.evaluate(()=>[polls,reports,timers]),[0,0,[5000]]);
    await page.evaluate(async () => {
      Object.defineProperty(document,'visibilityState',{value:'hidden',configurable:true});
      document.dispatchEvent(new Event('visibilitychange'));
      await write('save','hidden');
      delete document.visibilityState;
      document.dispatchEvent(new Event('visibilitychange'));
      document.querySelector('div').focus();
    });
    await page.keyboard.press('ArrowLeft');
    await page.evaluate(async () => {
      await write('save','wake');
      localStorage.setItem('x','b');
      localStorage.setItem('x','c');
    });
    const awake = await read();
    assert.ok(isSnapshot(awake));
    assert.equal(awake.traffic.indexedDB.unknown,5);
    assert.equal(awake.traffic.indexedDB.sampled,2);
    assert.equal(awake.traffic.localStorage.repeats,1);
    assert.equal(awake.indexedDB.succeeded,7);
    assert.equal(await page.evaluate(()=>readDraft()),'wake');
  });
}

test('review-only isolated jobs transfer ownership after flush, never on a shared record', async t => {
  const browser = await chromium.launch();
  t.after(()=>browser.close());
  const ctx = await browser.newContext();
  const pages = await Promise.all([ctx.newPage(),ctx.newPage(),ctx.newPage()]);
  for (const [i,page] of pages.entries()) {
    await page.route('**/*',r=>r.fulfill({contentType:'text/html',body:'<input>'}));
    await page.goto('https://example.test/'+i);
    await page.evaluate(() => {
      window.clock = window.count = 0;
      window.job = () => count++;
      Object.defineProperty(document,'hidden',{value:false,configurable:true});
      window.flush = () => new Promise(resolve=>{ window.finish = () => {
        localStorage.setItem(location.pathname,'saved');
        resolve();
      }; });
    });
    await page.evaluate('window.owner = ('+reviewOwner+')('+(i!==2)+',flush,()=>clock);void 0');
    if (!i) await page.waitForFunction(()=>owner.owns());
  }
  const owners = () => Promise.all(pages.map(p=>p.evaluate(()=>owner.owns())));
  assert.deepEqual(await owners(),[true,false,false]);
  for (const [i,page] of pages.entries()) {
    const calls = await page.evaluate(()=>{
      for (clock=30000;clock<90000;clock+=1000) owner.optional(job);
      return count;
    });
    assert.equal(calls,i ? 60 : 2);
  }
  await pages[0].locator('input').press('a');
  assert.equal(await pages[0].evaluate(()=>{ owner.optional(job);owner.optional(job);return count; }),4);
  await pages[0].evaluate(()=>{
    Object.defineProperty(document,'hidden',{value:true});
    document.dispatchEvent(new Event('visibilitychange'));
  });
  await pages[0].waitForFunction(()=>!!window.finish);
  assert.deepEqual(await owners(),[false,false,false]);
  await pages[0].evaluate(()=>finish());
  await pages[1].waitForFunction(()=>owner.owns());
  assert.deepEqual(await owners(),[false,true,false]);
  assert.equal(await pages[1].evaluate(()=>localStorage.getItem('/0')),'saved');
  await pages[1].evaluate(()=>{document.dispatchEvent(new Event('freeze'));});
  await pages[1].waitForFunction(()=>!!window.finish);
  await pages[1].evaluate(()=>{finish();dispatchEvent(new Event('offline'));});
  assert.deepEqual(await owners(),[false,false,false]);
});

test('failed final storage prevents background handoff until explicit teardown',async t=>{
  const browser=await chromium.launch();
  t.after(()=>browser.close());
  const context=await browser.newContext();
  const pages=[];
  for (let i=0;i<10;i++){
    const page=await context.newPage();
    pages.push(page);
    await page.route('**/*',route=>route.fulfill({contentType:'text/html',body:'<input>'}));
    await page.goto('https://example.test/'+i);
    await page.evaluate(()=>Object.defineProperty(document,'hidden',{value:false,configurable:true}) && true);
    await page.evaluate('window.owner=('+reviewOwner+')(true,async()=>{if(location.pathname==="/0")throw Error()},()=>0);void 0');
    if(!i) await page.waitForFunction(()=>owner.owns());
  }
  const count=async()=> (await Promise.all(pages.map(p=>p.evaluate(()=>owner.owns())))).filter(Boolean).length;
  assert.equal(await count(),1);
  await pages[0].evaluate(()=>{
    Object.defineProperty(document,'hidden',{value:true});
    document.dispatchEvent(new Event('visibilitychange'));
  });
  await pages[0].waitForFunction(()=>owner.failed());
  assert.equal(await count(),0);
  await pages[0].evaluate(()=>owner.stop());
  await pages[1].waitForFunction(()=>owner.owns());
  assert.equal(await count(),1);
});
