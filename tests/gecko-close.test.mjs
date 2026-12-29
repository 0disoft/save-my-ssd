import test from 'node:test';
import assert from 'node:assert/strict';
import {closeCases,closeProof} from '../benchmarks/gecko-close.mjs';
import {geckoCatalog} from '../core/catalog.ts';
import {gaps} from '../scripts/trials.mjs';

const trace=events=>events.split(' ').map((event,i)=>({event,ms:Math.floor(i/2)}));
test('Firefox close boundaries require timer release, request success and transaction completion in order',()=>{
  const expected={
    'pending-close':'input scheduled close beforeunload blur released request hidden pagehide success complete',
    'external-close':'input scheduled close released request success complete',
    'request-close':'input scheduled released request close success complete',
    'success-close':'input scheduled released request success close complete',
    'complete-close':'input scheduled released request success complete close',
  };
  for(const {action} of closeCases){
    const events=trace(expected[action]);
    assert.ok(closeProof(action,events));
    for(const step of ['input','scheduled','released','request','success','complete','close']){
      assert.ok(!closeProof(action,events.filter(e=>e.event!==step)));
      assert.ok(!closeProof(action,events.flatMap(e=>e.event===step?[e,e]:[e])));
    }
    assert.ok(!closeProof(action,[...events,{event:'abort',ms:20}]));
    assert.ok(!closeProof(action,events.map(e=>e.event==='complete'?{...e,ms:0}:e)));
  }
  assert.ok(!closeProof('request-close',trace(expected['success-close'])));
  assert.ok(!closeProof('pending-close',trace('input scheduled close released request success abort')));
});

test('a queued put or a request success alone never proves an IndexedDB commit',()=>{
  const blocked='input scheduled hold close released request pagehide hidden unlock';
  assert.ok(!closeProof('pending-close',trace(blocked),'blocked'));
  assert.ok(!closeProof('pending-close',trace(blocked+' success'),'blocked'));
  assert.ok(closeProof('pending-close',trace(blocked+' success complete'),'blocked'));
  const native=trace('input native-set native-run request success complete hold close unlock');
  assert.ok(closeProof('pending-close',native,'native'));
  assert.ok(!closeProof('pending-close',native,'blocked'));
});

test('successful mock close traces never remove the Firefox ChatGPT incident block',()=>{
  const chat=geckoCatalog.bindings.find(b=>b.factory==='createGeckoChat');
  assert.equal(chat.contract.completion,'transaction');
  assert.equal(chat.signatures.length,0);
  assert.ok(gaps({...chat,review:{source:'fixture',eligible:false,rows:closeCases.map(c=>({...c,
    firstMatch:true,reopenedMatch:true,lateMatch:true,proof:true,failed:false}))}}).includes('gecko-close-unresolved'));
});
