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
 const a={startedAt:100,profileGrowth:100,version:'test',interval:350,starts:Array.from({length:10},(_,i)=>350*i),inputs:10,commits:10,adjusted:0,cpuSeconds:1,osWriteTransferBytes:500,failures:0,inputP95Ms:6,mismatches:0};
 const b={...a,startedAt:200,commits:6,adjusted:5,osWriteTransferBytes:200};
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
 const sample={...review,schema:2,lifecycle:{...review,source:'live',consent:true,activation:true,revoke:true,restore:true},source:'live',install:'unmodified',idle:{trials:1,adjusted:0},
   pairs:pairs.map(p=>({...p,control:{...control,startedAt:100+p.id*10+p.id%2},active:{...active,startedAt:101+p.id*10-p.id%2},first:p.id%2?'active':'control'}))};
 assert.ok(installedTrial(sample,review));
 for(const patch of [{archive:'different'},{source:'fixture'},{install:'injected'},{pairs},{idle:null},{version:'1'}])
   assert.ok(!installedTrial({...sample,...patch},review));
});

import {cadence} from '../scripts/trials.mjs';
const gapsMs=[150,475,110,350,220];
const starts=[0,150,625,735,1085,1305];
function batch(patch={}){
  return Array.from({length:5},(_,i)=>{
    const off={...control,adjusted:0,inputs:6,commits:4,version:'Browser/1',tabs:1,kib:250,
      startedAt:1000+10*i+i%2,starts,interval:gapsMs,cpuSeconds:0.1,osWriteTransferBytes:2000,
      inputP95Ms:7,profileGrowth:200};
    const adaptive={...off,startedAt:1001+10*i-i%2,interval:[...gapsMs],commits:2,adjusted:3,osWriteTransferBytes:1600,...patch};
    return {adaptive,off};
  });
}
const live={execution:'isolated',source:'live',version:'1.65.0'};
test('mixed cadence checks every start and ignores object key insertion order',()=>{
  const result=report(batch(),live);
  assert.equal(result.decision,'pass');
  assert.equal(result.browserVersion,'Browser/1');
  assert.equal(result.version,live.version);
  assert.ok(verifiedCost(result));
  assert.deepEqual(result.pairs.map(p=>p.first),['control','active','control','active','control']);
  result.pairs[2].active.starts[2]+=101;
  assert.ok(!verifiedCost(result));
  for(const changes of [{starts:[0,1,2,3,4,5]},{starts:[0,0,625,735,1085,1305]},
    {starts:undefined},{startedAt:undefined},{profileGrowth:undefined},{inputP95Ms:null}]){
    assert.equal(report(batch(changes),live).decision,'incomplete');
  }
  assert.throws(()=>report(batch({interval:250}),live));
  for(const bad of [[150],[1,2,0,3,4],[1,2,3,4,Infinity],-1])assert.throws(()=>cadence(bad,6));
});
test('one native save is useful non-intervention evidence, never a reduction',()=>{
  const samples=batch({commits:1,adjusted:0});
  for(const row of samples)row.off.commits=1;
  const result=report(samples,live);
  assert.equal(result.nativeTrials,5);
  assert.equal(result.decision,'native-sufficient');
  assert.equal(result.savingsPercent,0);
  assert.ok(!paired(result));
  assert.ok(!verifiedCost({...result,decision:'pass'}));
  samples[2].adaptive.mismatches=1;
  assert.equal(report(samples,live).decision,'reject');
  assert.equal(report(batch({adjusted:0}),live).decision,'reject');
  assert.equal(report(batch({inputP95Ms:18}),live).decision,'reject');
});
test('reordering timestamps and changing archive lifecycle proof block approval',()=>{
  const review={archive:'a'.repeat(64),version:'1.65.0',fingerprint:'b'.repeat(64)};
  const lifecycle={...review,source:'live',consent:true,activation:true,revoke:true,restore:true};
  const data=report(batch(),{...live,...review,install:'unmodified',idle:{trials:1,adjusted:0},lifecycle});
  assert.ok(installedTrial(data,review));
  for(const patch of [{archive:'x'},{source:'fixture'},{version:'1'},{fingerprint:'x'},{activation:false},{revoke:false},{restore:false},{consent:false}])
    assert.ok(!installedTrial({...data,lifecycle:{...lifecycle,...patch}},review));
  data.pairs[2].active.startedAt=data.pairs[2].control.startedAt;
  assert.ok(!installedTrial(data,review));
});

import {debounceGaps,cadenceGaps} from '../scripts/trials.mjs';
test('Gemini requires separate native and mixed pairs with two exact reads on the same build',()=>{
  const review={archive:'a'.repeat(64),version:live.version,fingerprint:'b'.repeat(64)};
  const build='c'.repeat(64);
  const run={...live,...review,build,signature:'d'.repeat(64),install:'unmodified',idle:{trials:1,adjusted:0},
    lifecycle:{...review,build,source:'live',consent:true,activation:true,revoke:true,restore:true}};
  const samples=rapid=>batch().map(pair=>{
    for(const s of [pair.off,pair.adaptive]){
      Object.assign(s,{firstMatch:true,lateMatch:true});
      if(rapid)Object.assign(s,{interval:150,starts:[0,150,300,450,600,750],commits:1,adjusted:0});
    }
    return pair;
  });
  const row={...report(samples(false),run),rapid:report(samples(true),run)};
  const check=r=>debounceGaps(r,review,300);
  assert.deepEqual(check(row),[]);
  assert.deepEqual(check(null),['mixed-saves','rapid-native']);
  for(const change of [r=>r.rapid.savingsPercent=75,r=>r.rapid.pairs[0].outcome='pass',r=>r.rapid.before++,r=>r.rapid.after++,r=>r.rapid.nativeTrials--,
    r=>r.rapid.failureDelta++,r=>r.rapid.build='x',r=>r.rapid.lifecycle.build='x',r=>r.rapid.pairs[0].active.adjusted=1,
    r=>r.rapid.pairs[0].control.lateMatch=false,r=>r.rapid.pairs[0].control.inputs=5,
    r=>r.pairs[2].active.firstMatch=false,r=>r.pairs[0].active.starts[2]=10,
    r=>{r.rapid.pairs[0].active.starts=null;r.rapid.pairs[0].active.driftMs=null},
    r=>r.rapid.lifecycle.source='fixture',r=>r.rapid.pairs[3].control.commits=3]){
    const copy=structuredClone(row);
    change(copy);
    assert.ok(check(copy).length);
  }
  assert.ok(gaps({contract:{strategy:'debounce',nativeDelayMs:300},signatures:[{}]}).includes('rapid-native'));
});

test('ChatGPT requires two-lane trials and includes writes after the first read',()=>{
  const review={archive:'a'.repeat(64),version:live.version,fingerprint:'b'.repeat(64)};
  const build='c'.repeat(64);
  const run={...live,...review,build,signature:'d'.repeat(64),lanes:2,install:'unmodified',idle:{trials:1,adjusted:0},
    lifecycle:{...review,build,source:'live',consent:true,activation:true,revoke:true,restore:true}};
  const series=rapid=>report(batch().map(pair=>{
    for(const s of [pair.off,pair.adaptive]){
      Object.assign(s,{firstMatch:true,lateMatch:true,firstCommits:s.commits-1,lateCommits:s.commits,
        pending:0,lateDelayMs:3000});
      if(rapid)Object.assign(s,{interval:150,starts:[0,150,300,450,600,750]});
    }
    return pair;
  }),run);
  const row={...series(false),rapid:series(true)};
  const check=r=>cadenceGaps(r,review,250,'paired-throttle');
  assert.deepEqual(check(row),[]);
  assert.deepEqual(check(null),['mixed-saves','rapid-saves']);
  for(const patch of [{lateDelayMs:2999},{lateMatch:false},{pending:1},{firstCommits:3},{lateCommits:3},
    {adjusted:0},{starts:[0,150,300,450,600,900]}]){
    const copy=structuredClone(row);
    Object.assign(copy.rapid.pairs[0].active,patch);
    assert.deepEqual(check(copy),['rapid-saves']);
  }
  const regression=structuredClone(row);
  const last=regression.rapid.pairs.at(-1).active;
  last.commits=last.lateCommits=15;
  regression.rapid.after=23;
  assert.ok(verifiedCost(regression.rapid));
  assert.deepEqual(check(regression),['rapid-saves']);
  assert.deepEqual(check({...row,lanes:1}),['mixed-saves']);
  assert.deepEqual(check({...row,rapid:series(false)}),['rapid-saves']);
  assert.deepEqual(check({...row,rapid:{...row.rapid,build:'x'}}),['rapid-saves']);
});
