import test from 'node:test';
import assert from 'node:assert/strict';
import {bindings,geminiCandidate,grant,previewCatalog,selectRelease} from '../core/catalog.ts';
import {policyFor} from '../core/registry.ts';
import {geminiRoute} from '../adapters/preview-route.ts';
import {pressure} from '../core/adaptive.ts';
import {entry,plan,timingTuple} from '../scripts/policies.mjs';

const preview=previewCatalog.bindings.find(b=>b.factory==='createLiveGemini');
const {policy,contract}=geminiCandidate;

test('Gemini and ChatGPT are selected independently and preview grants cannot enable stable timing',()=>{
  assert.notEqual(grant(preview.policy),grant(policy));
  assert.equal(policyFor(policy.url,'chrome'),undefined);
  assert.equal(selectRelease(bindings,undefined,{}).length,bindings.length+1);
  assert.deepEqual(selectRelease(bindings,{},{}).filter(b=>b.policy.enabled).map(b=>b.factory),
    ['createLiveChat','createLiveGemini']);
  assert.throws(()=>plan(selectRelease(bindings,undefined,{})),/Unqualified Gemini/);
  assert.throws(()=>entry([geminiCandidate]),/Unqualified Gemini/);
  assert.throws(()=>plan([{...geminiCandidate,policy:preview.policy}]),/evidence/);
  assert.throws(()=>timingTuple({...contract,rapid:'pass'},true));
  assert.throws(()=>timingTuple({...contract,completion:'transaction'},true));
});

test('Gemini locale mapping agrees in runtime and policy lookup and excludes account and thread navigation',()=>{
  for(const suffix of ['','?hl=ko','?hl=en-US','?hl=es-419','?hl=zh-Hant']){
    const url=policy.url+suffix;
    assert.equal(geminiRoute(url),policy.url);
    assert.equal(policyFor(url,'chrome',[policy]),policy);
    assert.equal(policyFor(url,'firefox',[policy]),undefined);
  }
  for(const suffix of ['/id','/','?hl=ko&authuser=1','?hl=en&hl=ko','?hl=en-US#x','?hl=ko%26x','?authuser=1','?hl=ko-1234']){
    const url=policy.url+suffix;
    assert.equal(geminiRoute(url),url);
    assert.equal(policyFor(url,'chrome',[policy]),undefined);
  }
});

test('Gemini account switch URLs cannot inherit the default account grant',()=>{
  for(const path of ['/u/0/app','/u/1/app','/u/1/app?hl=ko','/u/1/app?pageId=example&pli=1']){
    const url=new URL(path,policy.url).href;
    assert.equal(geminiRoute(url),url);
    for(const rule of [policy,preview.policy]){
      assert.equal(policyFor(url,'chrome',[rule]),undefined);
    }
  }
});

test('Gemini keeps native timing during a fast burst under prior pressure, bridges mixed gaps and expires',()=>{
  const tuple=timingTuple(preview.contract,true);
  assert.deepEqual(tuple.slice(0,3),[300,300,900]);
  let now=0;
  const gate=pressure(()=>now,900,tuple);
  const type=gap=>{now+=gap;gate.input({inputType:'insertText'});return gate.delay()};
  gate.completed(8192);
  gate.completed(8192);
  assert.equal(gate.ready(),true);
  for(const gap of [0,110,150,160,299])assert.equal(type(gap),300);
  assert.equal(type(380),900);
  assert.equal(type(150),900);
  for(let i=0;i<5;i++)type(150);
  assert.equal(type(120),300);
  gate.reset();
  assert.equal(type(380),300);
});

import {chromium} from 'playwright';
import {build} from 'rolldown';
import {observePage} from '../.generated/observer.js';
import {packageGroups} from '../scripts/preview-catalog.mjs';
import {probeGeminiRead} from '../benchmarks/installed-accounts.mjs';
import {installMeter} from '../benchmarks/installed-meter.mjs';

test('Gemini promotion replaces the experiment without borrowing its consent',()=>{
  const origin=new URL(policy.url).origin;
  const experiment=packageGroups().find(g=>g.origin===origin).items[0];
  assert.equal(experiment.policy.experimental,true);
  assert.notEqual(grant(experiment.policy),grant(policy));
  const stable={browser:'chrome',origin,items:[geminiCandidate]};
  assert.deepEqual(packageGroups([stable]),[stable]);
  assert.notEqual(geminiCandidate.runtime,preview.runtime);
});

// Local composer only. Use a fixture callback in place of a live asset signature.
async function openComposer(browser,enabled=true){
  const page=await browser.newPage();
  await page.addInitScript(installMeter,{origin:new URL(policy.url).origin,chat:false});
  await page.route('**/*',r=>r.fulfill({contentType:'text/html',body:'<div contenteditable="true" role="textbox"></div>'}));
  await page.goto(policy.url);
  for(const [name,input] of [['guard',geminiCandidate.runtime],['adapter',preview.runtime]]){
    const {output}=await build({input,write:false,tsconfig:false,output:{format:'iife',name}});
    await page.addScriptTag({content:output[0].code});
  }
  await page.evaluate(({timing,enabled})=>{
    const box=document.querySelector('div');
    const key='gemini_chat_drafts_1';
    window.nativeRead=Storage.prototype.getItem;
    window.smsTrial.start('smscheck');
    let timer;
    function saveFixture(){localStorage.setItem(key,box.textContent)}
    box.oninput=()=>{clearTimeout(timer);timer=setTimeout(saveFixture,300)};
    window.stage=()=>({enable:enabled,route:location.href,timing,
      create:guard.guardDraftRead(adapter.geminiFactory((_,fn)=>fn===saveFixture.toString()))});
    window.statusNow=()=>window[Symbol.for('save-my-ssd.observer.v7')](false).pilot;
    box.focus();
  },{timing:timingTuple(contract,true),enabled});
  await page.evaluate('('+observePage+')("gemini.google.com","start",null,"https:",true,null,true,"stage",true)');
  return page;
}

test('Chromium Gemini candidate drains only a pending owner read, synchronously and once',async t=>{
  const browser=await chromium.launch();
  t.after(()=>browser.close());
  const page=await openComposer(browser);
  const seed='smscheck'+'x'.repeat(8192);
  await page.keyboard.insertText(seed);
  await page.waitForFunction(()=>statusNow().writes===1);
  await page.keyboard.insertText('a');
  await page.keyboard.insertText('b');
  await page.waitForTimeout(330);
  assert.deepEqual(await page.evaluate(()=>{
    const before=statusNow().pending;
    sessionStorage.getItem('gemini_chat_drafts_1');
    localStorage.getItem('gemini_chat_drafts_2');
    return [before,statusNow().pending];
  }),[1,1]);
  assert.ok(await page.evaluate(probeGeminiRead,seed+'ab')>0);
  assert.deepEqual(await page.evaluate(()=>{
    const {state,reason,writes,pending}=statusNow();
    return [state,reason,writes,pending];
  }),['paused','lifecycle',2,0]);
  await page.waitForTimeout(3100);
  assert.deepEqual(await page.evaluate(text=>{
    const state=window[Symbol.for('save-my-ssd.observer.v7')](true).pilot;
    return [state.writes,smsTrial.readOwnerNow(text),nativeRead===Storage.prototype.getItem];
  },seed+'ab'),[2,true,true]);
});

test('Gemini local composer coalesces normal and mixed writes, leaving rapid input native',async t=>{
  const browser=await chromium.launch();
  t.after(()=>browser.close());
  for(const [name,gaps] of Object.entries({normal:[400,400,400,400],rapid:[80,80,80,80],mixed:[400,100,400,100]})){
    const counts=[];
    for(const enabled of [false,true]){
      const page=await openComposer(browser,enabled);
      const seed='smscheck'+'x'.repeat(8192);
      await page.keyboard.insertText(seed);
      for(const gap of gaps){
        await page.waitForTimeout(gap);
        await page.keyboard.insertText('a');
      }
      await page.waitForTimeout(1200);
      const expected=seed+'a'.repeat(gaps.length);
      const row=await page.evaluate(async text=>{
        const sample=await smsTrial.sample(text);
        const {pending,adjusted}=statusNow();
        return {commits:sample.commits,match:sample.match,pending,adjusted};
      },expected);
      assert.equal(row.match,true);
      assert.equal(row.pending,0);
      assert.equal(row.adjusted>0,enabled && name!=='rapid');
      counts.push(row.commits);
      await page.close();
    }
    t.diagnostic(JSON.stringify({name,counts}));
    if(name==='rapid')assert.deepEqual(counts,[1,1]);
    else assert.ok(counts[1]<counts[0]);
  }
});
