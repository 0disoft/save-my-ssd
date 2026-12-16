import assert from 'node:assert/strict';
import {chromium} from 'playwright';
import {setupDraftFixture} from '../tests/draft-fixture.mjs';
import {observe} from '../.generated/observer.js';
import {draftPolicy} from '../adapters/chatgpt.ts';
import {grant} from '../core/catalog.ts';

// Eight simulated hourly wakeups. Browser events, timers and IndexedDB are real.
const browser=await chromium.launch();
try {
  const context=await browser.newContext();
  const page=await context.newPage();
  await setupDraftFixture(page);
  await page.evaluate(()=>{
    const time=performance.now.bind(performance);
    window.offset=0;
    Object.defineProperty(performance,'now',{value:()=>time()+offset});
    const box=document.querySelector('div');
    window.P=()=>window.saved=write('save','가'.repeat(40000)+box.textContent);
    box.oninput=()=>{clearTimeout(window.timer);window.timer=caller();};
  });
  const args=['chatgpt.com','start',grant(draftPolicy),'https:',true,null,true,null,true];
  await page.evaluate('('+observe+')(...'+JSON.stringify(args)+')');
  const snap=(stop=false)=>page.evaluate(end=>window[Symbol.for('save-my-ssd.observer.v7')](end),stop);
  await page.locator('div').focus();
  for(let hour=1;hour<=8;hour++){
    await page.evaluate(()=>{window.offset+=3600000;});
    await page.keyboard.insertText('a');
    await page.evaluate(async()=>{await P();await P()});
    await page.keyboard.insertText('한');
    assert.equal((await snap()).pilot.pending,1);
    if(hour%2)await page.keyboard.press('Tab');
    else await page.evaluate(()=>{
      Object.defineProperty(document,'visibilityState',{configurable:true,value:'hidden'});
      document.dispatchEvent(new Event('visibilitychange'));
      delete document.visibilityState;
      document.dispatchEvent(new Event('visibilitychange'));
    });
    await page.evaluate(()=>saved);
    await page.waitForFunction(()=>window[Symbol.for('save-my-ssd.observer.v7')](false).pilot.confirmed,null,{timeout:3000});
    assert.ok(await page.evaluate(async()=>await readDraft()==='가'.repeat(40000)+document.querySelector('div').textContent));
    await page.locator('div').focus();
  }
  const s=await snap(true);
  assert.equal(s.pilot.pending,0);
  assert.equal(s.indexedDB.failed,0);
  assert.equal(s.pilot.adjusted,8);
  assert.ok(await page.evaluate(()=>original[0]===setTimeout && original[1]===clearTimeout));
  console.log('Adaptive simulated 8 hours',s.pilot);
  for(const count of [3,10]){
    const pages=[page];
    while(pages.length<count){
      const other=await context.newPage();
      await setupDraftFixture(other);
      pages.push(other);
    }
    for(const p of pages)await p.evaluate('('+observe+')(...'+JSON.stringify(args)+')');
    await Promise.all(pages.map(p=>p.waitForFunction(()=>window[Symbol.for('save-my-ssd.observer.v7')](false).pilot.reason==='conflict',null,{timeout:4000})));
    await page.bringToFront();
    await page.locator('div').focus();
    for(let hour=0;hour<8;hour++){
      await page.evaluate(()=>{window.offset+=3600000;window.saved=null});
      await page.keyboard.insertText('한');
      await page.waitForFunction(()=>!!window.saved,null,{timeout:2000});
      assert.ok(await page.evaluate(async()=>{await saved;return await readDraft()==='가'.repeat(40000)+document.querySelector('div').textContent}));
    }
    for(const p of pages){
      const stopped=await p.evaluate(()=>window[Symbol.for('save-my-ssd.observer.v7')](true));
      assert.equal(stopped.pilot.adjusted,0);
      assert.equal(stopped.pilot.pending,0);
      if(p!==page)await p.close();
    }
    console.log('Adaptive conflict fallback',count,'tabs passed');
  }
} finally {await browser.close();}
