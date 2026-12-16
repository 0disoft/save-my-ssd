import test from 'node:test';
import assert from 'node:assert/strict';
import {chromium} from 'playwright';
import {build} from 'rolldown';
import {currentDraft,liveRules} from '../adapters/live-chat.ts';
import {geminiTimer} from '../adapters/live-gemini.ts';
import {previewRoute} from '../adapters/preview-route.ts';
import {matchDraft} from '../adapters/chatgpt.ts';
import {grant,bindings} from '../core/catalog.ts';
import {previewGroups} from '../scripts/preview-catalog.mjs';
import {observePage} from '../.generated/observer.js';
import {setupDraftFixture} from './draft-fixture.mjs';

test('preview grants and locale mapping never extend production approvals',()=>{
  const root='https://gemini.google.com/app';
  assert.equal(previewRoute(root+'?hl=ko'),root);
  for(const suffix of ['/thread','?hl=ko&other=1','?hl=ko#x','?hl=','?user=0'])
    assert.notEqual(previewRoute(root+suffix),root);
  for(const {items} of previewGroups)assert.ok(bindings.every(b=>grant(b.policy)!==grant(items[0].policy)));
  assert.equal(geminiTimer('','other'),false);
  assert.equal(geminiTimer('at Rvf (https://gemini.gstatic.com/wrong:4742:233)','()=>{a.oa=void 0;Mvf(a)}'),'assets');
  for (const r of liveRules) {
  for(const caller of r.callers){
    const stack=['Error',r.scheduler,r.update,r.draft,caller].map(x=>'at k ('+x+')').join('\n');
    assert.equal(matchDraft(stack,r.callback,liveRules),true);
    assert.notEqual(matchDraft(stack,'()=>other()',[r]),true);
    assert.notEqual(matchDraft(stack.replace(r.draft,liveRules.find(v=>v!==r).draft),r.callback,liveRules),true);
  }
  }
});

test('current ChatGPT beforeinput timers are gated and flushed without claiming an async receipt',async t=>{
 const browser=await chromium.launch();
 t.after(()=>browser.close());
 const page=await browser.newPage();
 await setupDraftFixture(page,currentDraft);
 const {output}=await build({input:'adapters/live-chat.ts',write:false,tsconfig:false,output:{format:'iife',name:'adapter'}});
 await page.addScriptTag({content:output[0].code});
 await page.evaluate(()=>{
   window.stage=()=>({route:location.href,enable:true,create:adapter.createLiveChat});
   const box=document.querySelector('div');
   box.oninput=null;
   window.k=()=>{window.saved=write('save',box.textContent)};
   box.onbeforeinput=()=>{clearTimeout(window.timer);window.timer=caller()};
 });
 await page.evaluate('('+observePage+')("chatgpt.com","start","test","https:",true,null,true,"stage",true)');
 await page.locator('div').focus();
 await page.evaluate(async()=>{for(let i=0;i<5;i++)await write('save','x'.repeat(80000))});
 await page.waitForFunction(()=>window[Symbol.for('save-my-ssd.observer.v7')](false).pilot.state==='active');
 await page.keyboard.type('ab');
 assert.equal(await page.evaluate(()=>window[Symbol.for('save-my-ssd.observer.v7')](false).pilot.pending),1);
 await page.keyboard.press('Tab');
 await page.evaluate(()=>saved);
 const s=await page.evaluate(()=>window[Symbol.for('save-my-ssd.observer.v7')](true));
 assert.equal(s.pilot.pending,0);
 assert.equal(s.pilot.confirmed,false);
 assert.equal(await page.evaluate(()=>readDraft()),'ab');
});


test('preview deployments cannot ship or transfer consent across contracts',async()=>{
 const {plan}=await import('../scripts/policies.mjs');
 for(const {items} of previewGroups){
   assert.throws(()=>plan(items),/deployment/);
   const p=items[0].policy;
   for(const patch of [{risk:'unknown'},{channel:'stable'},{storage:'unknown'},{revision:'99'},{action:'other'}])
     assert.notEqual(grant(p),grant({...p,...patch}));
 }
});
