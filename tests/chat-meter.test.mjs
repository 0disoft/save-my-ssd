import test from 'node:test';
import assert from 'node:assert/strict';
import {chromium} from 'playwright';
import {setupDraftFixture} from './draft-fixture.mjs';
import {chatMeter} from '../benchmarks/chat-meter.mjs';

test('ChatGPT trial observes committed prompts only, rechecks the stored value and restores hooks',async t=>{
  const browser=await chromium.launch();
  t.after(()=>browser.close());
  const page=await browser.newPage();
  await setupDraftFixture(page);
  await page.evaluate(()=>{window.before=IDBObjectStore.prototype.put});
  await page.evaluate(chatMeter,{key:'trial',marker:'smscheck123'});
  const result=await page.evaluate(async()=>{
    await write('save','other');
    await write('save','smscheck123X');
    const first=await trial('check','smscheck123X');
    await write('abort','smscheck123Y');
    await write('save','smscheck123Z');
    const second=await trial('check','smscheck123X');
    await trial('stop');
    return {first,second,restored:before===IDBObjectStore.prototype.put && !window.trial};
  });
  assert.equal(result.first.match,true);
  assert.equal(result.first.writes,1);
  assert.equal(result.second.writes,2);
  assert.equal(result.second.failures,1);
  assert.equal(result.second.match,false);
  assert.equal(result.restored,true);
  assert.doesNotMatch(JSON.stringify(result),/smscheck/);
});
