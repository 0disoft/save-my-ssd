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
