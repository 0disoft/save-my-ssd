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


import {draftOwner,geminiRule,matchGemini} from '../adapters/live-gemini.ts';
test('Gemini binds numeric owner, locale and contiguous frames to a single script',()=>{
 let resets=0;
 const key=draftOwner(()=>resets++);
 assert.ok(!key('other'));
 assert.ok(key('gemini_chat_drafts_42'));
 assert.ok(!key('gemini_chat_drafts_43'));
 assert.ok(!key('gemini_chat_drafts_42x'));
 assert.equal(resets,2);
 const root='https://gemini.google.com/app';
 for(const locale of ['zh-Hant','es-419','pt-BR'])assert.equal(previewRoute(root+'?hl='+locale),root);
 const src=geminiRule.assetBase+'fixture.js';
 let hash=2166136261;
 for(const c of '/fixture.js')hash=Math.imul(hash^c.charCodeAt(0),16777619)>>>0;
 const rule={...geminiRule,callers:[String(hash)]};
 const stack=`at Rvf (${src}:4742:233)\nat awf (${src}:4750:77)\nat Object.next (${src}:4752:202)`;
 assert.equal(matchGemini(stack,rule.callback,rule),true);
 for(const changed of [stack.replace('awf','other'),stack.replaceAll(src,src+'x'),stack.replace(src,src+'?q=1')])
   assert.notEqual(matchGemini(changed,rule.callback,rule),true);
});


import {draftLanes} from '../adapters/live-chat.ts';
test('two independent ChatGPT timers per edit, no duplicate lane or build mixing',()=>{
 const match=draftLanes();
 const event={type:'beforeinput',isTrusted:true};
 const invoke=(r,i,e=event)=>match(['Error',r.scheduler,r.update,r.draft,r.callers[i]].map(x=>'at k ('+x+')').join('\n'),r.callback,e);
 assert.equal(invoke(currentDraft,0),true);
 assert.equal(invoke(currentDraft,1),true);
 assert.equal(invoke(currentDraft,1),'scheduler');
 assert.equal(invoke(currentDraft,0,{...event}),true);
 assert.equal(invoke(liveRules[1],1,{...event}),'assets');
 assert.equal(invoke(currentDraft,1,{...event,isTrusted:false}),false);
});


import {pressure} from '../core/adaptive.ts';
import {timingTuple} from '../scripts/policies.mjs';
import {geminiContract} from '../adapters/live-gemini.ts';
test('Gemini needs stronger unknown traffic and returns to native timing sooner',()=>{
 let now=0;
 const gate=pressure(()=>now,900,timingTuple(geminiContract));
 for(let i=0;i<7;i++)gate.completed();
 assert.equal(gate.ready(),false);
 gate.completed();
 assert.equal(gate.ready(),true);
 now=6001;
 assert.equal(gate.ready(),false);
 for(let i=1;i<24;i++)assert.equal(gate.settled(i),false);
 assert.ok(gate.settled(24));
 for(const settings of [[2400,1,12,6000],[200,5,12,9000],[2500,5,25,8000],[2500,8,10,20000]])
   assert.throws(()=>timingTuple({...geminiContract,pressure:settings}));
});


test('only a nested second caller on the reviewed build can reuse a dispatching input',t=>{
 const editor={};
 const doc={activeElement:editor};
 t.after(()=>{delete globalThis.document});
 globalThis.document=doc;
 const nested={type:'prosemirrorDispatchTransaction',isTrusted:false};
 const match=draftLanes();
 const invoke=(i,e,r=liveRules[1],fn=match)=>fn(['Error',r.scheduler,r.update,r.draft,r.callers[i]].map(x=>'at k ('+x+')').join('\n'),r.callback,e);
 const input={type:'input',eventPhase:1,isTrusted:true,target:editor};
 assert.equal(invoke(1,nested),false);
 assert.equal(invoke(0,input),true);
 assert.equal(invoke(0,nested),false);
 assert.equal(invoke(1,{...nested,type:'other'}),false);
 assert.equal(invoke(1,nested),true);
 assert.equal(invoke(1,{...nested}),'scheduler');
 assert.equal(invoke(0,{...input,eventPhase:0}),true);
 assert.equal(invoke(1,nested),false);
 assert.equal(invoke(0,{...input}),true);
 doc.activeElement={};
 assert.equal(invoke(1,nested),false);
 doc.activeElement=editor;
 const old=draftLanes();
 assert.equal(invoke(0,input,currentDraft,old),true);
 assert.equal(invoke(1,nested,currentDraft,old),false);
});


test('longer throttle is restricted to the new preview timing contract and respects fallback limits',()=>{
 const {contract}=previewGroups.find(g=>g.origin==='https://chatgpt.com').items[0];
 assert.throws(()=>timingTuple(contract));
 const tuple=timingTuple(contract,true);
 assert.deepEqual(tuple.slice(0,3),[250,500,2100]);
 assert.deepEqual(timingTuple({...contract,allowedDelaysMs:[500,1300]},true).slice(0,3),[250,500,1300]);
 for(const maximum of [1301,2099,2101])assert.throws(()=>timingTuple({...contract,allowedDelaysMs:[500,maximum]},true));
 for(const limit of [0,500,1000,1300,2100]){
   let at=0;
   const gate=pressure(()=>at,limit,tuple);
   const type=(event={})=>{gate.input({inputType:'insertText',...event});return gate.delay()};
   for(let i=0;i<3;i++)gate.completed();
   assert.equal(type(),250);
   gate.completed();
   at=380;
   assert.equal(type(),Math.max(250,limit));
   at+=380;
   assert.equal(type({isComposing:true}),250);
   assert.equal(type({inputType:'deleteContentBackward'}),250);
   assert.equal(type({inputType:'insertFromPaste'}),250);
   gate.completed(12);
   assert.equal(type(),250);
   gate.reset();
   assert.equal(gate.ready(),false);
 }
});
test('ChatGPT binds success activity to the executing build',()=>{
 for(const r of liveRules){
   const match=draftLanes();
   const stack=['Error',r.scheduler,r.update,r.draft,r.callers[0]].map(x=>'at k ('+x+')').join('\n');
   assert.equal(match(stack,r.callback,{type:'input',isTrusted:true}),true);
   assert.equal(match.writer(),r.scheduler.split('.js:')[0]+(r.scheduler.includes('595cbd76de')?'.js:21:8683':'.js:24:8683'));
 }
});

test('paired ChatGPT timers keep their ceiling through rapid and irregular edits and respect the deadline',()=>{
 const c=previewGroups.find(g=>g.origin==='https://chatgpt.com').items[0].contract;
 let now=0;
 const gate=pressure(()=>now,1300,timingTuple(c,true));
 for(let i=0;i<4;i++)gate.completed();
 function edit(ms){
   now+=ms;
   gate.input({inputType:'insertText'});
   return gate.delay();
 }
 assert.equal(edit(0),1300);
 for(const gap of [150,160,150,150,323,150,150,380,1299]){
   assert.equal(edit(gap),Math.max(250,Math.min(1300,3000-now)));
 }
 gate.completed(undefined,gate.revision);
 assert.equal(edit(1300),1300);
 gate.completed(undefined,gate.revision,600);
 assert.equal(edit(150),250);
 assert.equal(edit(150),250);
 gate.reset();
 assert.equal(edit(100),250);
 const gemini=pressure(()=>now,900,timingTuple(geminiContract));
 gemini.completed(8192);gemini.completed(8192);
 gemini.input({inputType:'insertText'});
 now+=150;
 gemini.input({inputType:'insertText'});
 assert.equal(gemini.delay(),600);
});

import {geminiRules} from '../adapters/live-gemini.ts';
test('Gemini routes bind the callback, file and all three frames to one build',()=>{
 const src='https://gemini.gstatic.com/test-fixture.js';
 let hash=2166136261;
 for(const c of '/test-fixture.js')hash=Math.imul(hash^c.charCodeAt(0),16777619)>>>0;
 for(const r of geminiRules){
   const local={...r,callers:[String(hash)]};
   const frame=label=>label.replace(/^([^:]+)(.*)$/,(_,name,pos)=>'at '+name+' ('+src+pos+')');
   const stack=[r.scheduler,r.update,r.draft].map(frame).join('\n');
   const other=geminiRules.find(x=>x!==r);
   assert.equal(matchGemini(stack,r.callback,local),true);
   assert.equal(matchGemini(stack,other.callback,local),false);
   assert.equal(matchGemini(stack.replace(frame(r.update),frame(other.update)),r.callback,local),'scheduler');
   assert.equal(geminiTimer(stack,r.callback),'assets');
 }
});
test('Gemini bridges short pauses after rapid edits only under pressure and honors the session cap',()=>{
 const tuple=timingTuple(geminiContract);
 for(const cap of [0,500,900]){
   let now=0;
   const gate=pressure(()=>now,cap,tuple);
   const type=(delta,inputType='insertText')=>{
     now+=delta;
     gate.input({inputType});
     return gate.delay();
   };
   assert.equal(type(0),300);
   gate.completed(8192);
   assert.equal(type(150),300);
   gate.completed(8192,gate.revision);
   const bounded=n=>Math.max(300,Math.min(n,cap));
   for(let i=0;i<6;i++)assert.equal(type(150),bounded(600));
   assert.equal(type(380),bounded(900));
   for(let i=0;i<3;i++)type(380);
   assert.equal(type(380),bounded(350));
   assert.equal(type(150),300);
   gate.completed(8192,gate.revision);
   assert.equal(type(150,'deleteContentBackward'),300);
   assert.equal(type(150,'insertFromPaste'),300);
   assert.equal(type(150),300);
   assert.equal(type(150),bounded(600));
   gate.completed(8);
   assert.equal(type(150),300);
 }
});

test('Gemini bridges a pause only after a recent large draft, within the session ceiling',()=>{
 for(const [bytes,gap,cap,delay] of [
   [4096,620,900,900],[4096,1500,500,500],[4096,2400,900,900],
   [4096,2401,900,300],[4095,620,900,300],[undefined,620,900,300],[4096,620,0,300],
 ]){
   let now=0;
   const gate=pressure(()=>now,cap,timingTuple(geminiContract));
   gate.input({inputType:'insertText'});
   gate.completed(bytes,gate.revision);
   assert.equal(gate.ready(),false);
   now=gap;
   gate.input({inputType:'insertText'});
   assert.equal(gate.delay(),delay);
   now+=900;
   assert.equal(gate.ready(),false);
   gate.reset();
   gate.input({inputType:'insertText'});
   assert.equal(gate.delay(),300);
 }
});

test('only a merged and completed large Gemini write renews existing pressure',()=>{
 for(const mode of ['merged','short','unknown','unmerged','expired','reset']){
   let now=0;
   const gate=pressure(()=>now,900,timingTuple(geminiContract));
   gate.completed(8192);
   gate.completed(8192);
   if(mode!=='unmerged')gate.merged();
   if(mode==='reset')gate.reset();
   now=mode==='expired'?6100:3200;
   gate.completed(mode==='unknown'?undefined:mode==='short'?128:8192);
   now=6200;
   assert.equal(gate.ready(),mode==='merged',mode);
   now=9200;
   assert.equal(gate.ready(),false);
 }
});

test('Gemini remembers a mixed cadence for at most one maximum interval',()=>{
 let now=0;
 const gate=pressure(()=>now,900,timingTuple(geminiContract));
 gate.completed(8192);gate.completed(8192);
 function type(ms){
   now+=ms;
   gate.input({inputType:'insertText'});
   return gate.delay();
 }
 assert.equal(type(0),300);
 assert.equal(type(150),600);
 assert.equal(type(460),900);
 assert.equal(type(135),900);
 for(let i=0;i<4;i++)assert.equal(type(160),900);
 assert.equal(type(150),600);
 gate.reset();
 gate.completed(8192);gate.completed(8192);
 assert.equal(type(0),300);
 assert.equal(type(150),600);
});

test('strategies survive retuning without borrowing another timer model',()=>{
  const paired=previewGroups.find(g=>g.origin==='https://chatgpt.com').items[0].contract;
  const timings={nativeDelayMs:300,allowedDelaysMs:[600,900]};
  const make=c=>{
    let ms=0;
    const gate=pressure(()=>ms,900,timingTuple({...c,...timings},true));
    gate.completed(80000);gate.completed(80000);
    const delays=[0,200,400,600,800].map(at=>{
      ms=at;gate.input({inputType:'insertText'});return gate.delay();
    });
    return [gate.paired,delays[0],delays.at(-1)];
  };
  assert.deepEqual(make(paired),[true,900,900]);
  assert.deepEqual(make(geminiContract),[false,300,600]);
  assert.deepEqual(make(bindings[0].contract),[false,300,300]);
  for(const strategy of ['observe-only','unknown','debounce'])
    assert.throws(()=>timingTuple({...paired,...timings,strategy},true));
  assert.throws(()=>timingTuple({...geminiContract,strategy:'paired-throttle'},true));
  assert.throws(()=>timingTuple({...paired,strategy:'single-throttle'},true));
});

test('passive routes never arm a timer even after large writes',()=>{
  const gate=pressure(()=>0,900,[...timingTuple(geminiContract).slice(0,9),'observe-only']);
  gate.completed(90000);gate.completed(90000);
  for(let i=0;i<4;i++)gate.input({inputType:'insertText'});
  assert.equal(gate.ready(),false);
  assert.equal(gate.delay(),300);
});
