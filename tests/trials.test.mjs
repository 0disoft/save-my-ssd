import {test} from 'node:test';
import assert from 'node:assert/strict';
import {paired,gaps} from '../scripts/trials.mjs';
const control={inputs:20,commits:10,failures:0,cpuMs:150,processBytes:500,mismatches:0};
const active={...control,adjusted:6,commits:7,processBytes:450};
const pairs=Array.from({length:5},(_,id)=>({id,control,active}));
const row={pairs,before:50,after:35,failureDelta:0};
test('paired evidence reconciles totals, repeated benefit, overhead and restoration',()=>{
  assert.ok(paired(row));
  for (const patch of [{inputs:8},{cpuMs:160},{adjusted:0},{processBytes:700},{mismatches:1},{failures:1},{commits:4}])
    assert.ok(!paired({...row,pairs:[...pairs.slice(0,4),{id:4,control,active:{...active,...patch}}]}));
  assert.ok(!paired({...row,pairs:Array(5).fill(pairs[0])}));
  assert.ok(!paired({...row,pairs:pairs.map(p=>({...p,active:{...active,commits:p.id<2?10:5}}))}));
  assert.equal(gaps({signatures:[]}).length,2);
});

import {report,verifiedCost} from '../scripts/trials.mjs';
test('cost normalization retains unknown recovery and separates synthetic evidence',()=>{
 const a={version:'test',interval:350,starts:Array.from({length:10},(_,i)=>350*i),inputs:10,commits:10,adjusted:0,cpuSeconds:1,osWriteTransferBytes:500,failures:0,inputP95Ms:6,mismatches:0};
 const b={...a,commits:6,adjusted:5,osWriteTransferBytes:200};
 const run=(patch={},source='live')=>report(Array.from({length:5},()=>({off:a,adaptive:{...b,...patch}})),{execution:'isolated',source});
 assert.ok(verifiedCost(run()));
 assert.ok(!verifiedCost(run({},'fixture')));
 assert.equal(run({starts:Array(10).fill(0)}).decision,'incomplete');
 assert.equal(run({cpuSeconds:1.001}).decision,'repeat');
 assert.equal(run({mismatches:undefined}).decision,'incomplete');
 assert.ok(!verifiedCost(run({inputP95Ms:22})));
 assert.throws(()=>run({version:'wrong'}));
});


import {installedTrial} from '../scripts/trials.mjs';
test('isolated cost rows require unchanged installed archive, alternating runs and idle evidence',()=>{
 const review={archive:'a'.repeat(64),version:'1.56.0',fingerprint:'b'.repeat(64)};
 const sample={...review,source:'live',install:'unmodified',idle:{trials:1,adjusted:0},
   pairs:pairs.map(p=>({...p,first:p.id%2?'active':'control'}))};
 assert.ok(installedTrial(sample,review));
 for(const patch of [{archive:'different'},{source:'fixture'},{install:'injected'},{pairs},{idle:null},{version:'1'}])
   assert.ok(!installedTrial({...sample,...patch},review));
});
