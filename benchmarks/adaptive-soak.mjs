import assert from 'node:assert/strict';
import {chromium} from 'playwright';
import {setupDraftFixture} from '../tests/draft-fixture.mjs';
import {observe} from '../.generated/observer.js';
import {draftPolicy} from '../adapters/chatgpt.ts';
import {grant} from '../core/catalog.ts';

// Eight simulated hourly wakeups. Browser events, timers and IndexedDB are real.
const browser=await chromium.launch();
try {
  const page=await browser.newPage();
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
    await page.keyboard.press('Tab');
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
} finally {await browser.close();}
