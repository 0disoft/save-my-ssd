import {test} from 'node:test';
import assert from 'node:assert/strict';
import {reviewBindings,previewCatalog,deployments,grant} from '../core/catalog.ts';
import {hash,pkg} from '../scripts/sources.mjs';
import {buildId,signatureId} from '../scripts/build-selection.mjs';
import {fingerprint} from '../scripts/policies.mjs';
import {report} from '../scripts/trials.mjs';
import {assess,indexEvidence} from '../scripts/evidence.mjs';

test('deployment rejects preview leakage and duplicate origins',()=>{
  const [origin,preview]=previewCatalog.services.entries().next().value;
  assert.throws(()=>deployments([[origin,{release:preview}]]),/channel/);
  assert.throws(()=>deployments([[origin,{preview}],[origin,{preview}]]),/Duplicate/);
});

test('installed cadence reports bind one ZIP and build, never grant approval',()=>{
  const b=previewCatalog.bindings.find(b=>b.contract.strategy==='paired-throttle');
  const signature=signatureId(b.signatures[0]),runtime=fingerprint(b),archive='a'.repeat(64);
  const meta={archive,version:pkg.version,source:'live',build:buildId(runtime,signature),fingerprint:runtime};
  function run(interval,start){
    const starts=[0];
    for(const g of interval)starts.push(starts.at(-1)+g);
    const a={version:'chromium',interval,starts,inputs:starts.length,profileGrowth:20,commits:4,adjusted:0,
      cpuSeconds:1,osWriteTransferBytes:500,failures:0,inputP95Ms:6,mismatches:0,pending:0,
      firstMatch:true,lateMatch:true,firstCommits:4,lateCommits:4,lateDelayMs:3100};
    return report(Array.from({length:5},(_,i)=>({
      off:{...a,startedAt:start+i*10+i%2},
      adaptive:{...a,startedAt:start+i*10+1-i%2,commits:2,firstCommits:2,lateCommits:2,adjusted:3,osWriteTransferBytes:200}
    })),{...meta,engine:'chrome',scope:'new-chat',signature,lanes:2,execution:'isolated',install:'unmodified',
      idle:{trials:15,adjusted:0},lifecycle:{...meta,consent:true,activation:true,revoke:true,restore:true}});
  }
  const row={approval:grant(b.policy),normal:run([380,380,380],100),rapid:run([150,150,150],200),mixed:run([380,150,380],300)};
  assert.equal(assess(b,row,archive).status,'awaiting-review');
  assert.equal(assess(b,row,'b'.repeat(64)).status,'incomplete');
  for(const patch of [{source:'fixture'},{install:'modified-fixture'},{engine:'firefox'},{build:'wrong'},
    {version:'old'},{browserVersion:'other'},{signature:null},{scope:'conversation'}])
    assert.equal(assess(b,{...row,rapid:{...row.rapid,...patch}},archive).status,'incomplete');
  assert.ok(assess(b,{...row,normal:row.rapid},archive).missing.includes('normal-saves'));
  const results=[row],digest=hash(JSON.stringify(results));
  assert.equal(indexEvidence({results,digest},reviewBindings).size,1);
  row.normal.pairs[0].active.lateMatch=false;
  assert.throws(()=>indexEvidence({results,digest},reviewBindings),/digest/);
  assert.ok(assess(b,row,archive).missing.includes('normal-storage'));
});
