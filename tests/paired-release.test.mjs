import test from 'node:test';
import assert from 'node:assert/strict';
import {bindings,grant,pairedRoute,previewCatalog,selectRelease} from '../core/catalog.ts';
import {entry,plan,timingTuple,fingerprint,reviewedBuilds} from '../scripts/policies.mjs';
import {buildId,signatureId} from '../scripts/build-selection.mjs';
import {report,gaps,promptTotals} from '../scripts/trials.mjs';
import {timingLabel} from '../ui/timing.ts';

test('paired identity replaces only legacy, with no inherited approval or executable fallback',()=>{
  const preview=previewCatalog.bindings.find(b=>b.factory==='createLiveChat');
  const legacy=bindings.find(b=>b.policy.enabled && b.policy.url===pairedRoute.policy.url);
  assert.equal(new Set([legacy,preview,pairedRoute].map(b=>grant(b.policy))).size,3);
  assert.equal(grant(legacy.policy),'draft-pilot/2/new-chat/delay-draft');
  assert.equal(selectRelease(bindings),bindings);
  const selected=selectRelease(bindings,{});
  assert.deepEqual(selected.filter(b=>b.policy.enabled).map(b=>b.factory),['createLiveChat']);
  assert.throws(()=>plan(selected),/Unqualified paired/);
  assert.throws(()=>plan([legacy,pairedRoute]));
  assert.throws(()=>entry([pairedRoute]),/Unqualified paired/);
  assert.throws(()=>plan([{...pairedRoute,policy:legacy.policy}]),/Invalid paired/);
  assert.notEqual(fingerprint(preview),fingerprint(pairedRoute));
});

function dossier(){
  const runtime=fingerprint(pairedRoute);
  const review={archive:'a'.repeat(64),version:'1.73.0',fingerprint:runtime};
  const clean={trials:1,mismatches:0};
  const builds=pairedRoute.signatures.map(rule=>{
    const signature=signatureId(rule),build=buildId(runtime,signature);
    const meta={...review,signature,build,source:'live',engine:'chrome',scope:'new-chat',lanes:2};
    function run(interval,start){
      const starts=[0];
      for(const gap of interval)starts.push(starts.at(-1)+gap);
      const a={version:'chromium',interval,starts,inputs:4,profileGrowth:20,commits:4,adjusted:0,
        cpuSeconds:1,osWriteTransferBytes:500,failures:0,inputP95Ms:6,mismatches:0,pending:0,
        firstMatch:true,lateMatch:true,firstCommits:4,lateCommits:4,lateDelayMs:3100,promptBytes:10000};
      return report(Array.from({length:5},(_,i)=>({
        off:{...a,startedAt:start+i*10+i%2},
        adaptive:{...a,startedAt:start+i*10+1-i%2,commits:2,firstCommits:2,lateCommits:2,adjusted:3,
          osWriteTransferBytes:200,promptBytes:3000}
      })),{...meta,execution:'isolated',install:'unmodified',idle:{trials:15,adjusted:0},
        lifecycle:{...meta,consent:true,activation:true,revoke:true,restore:true}});
    }
    return {...run([380,150,380],300),normal:run([380,380,380],100),rapid:run([150,150,150],200),
      status:'approved',date:pairedRoute.policy.reviewed,expires:null,accounts:2,unsupportedAdjustments:0,
      loggedIn:true,allBuildChecks:true,netBenefit:true,send:clean,ime:clean,paste:clean,delete:clean,
      offline:clean,tabs:clean,reload:clean,close:clean,account:clean,conversation:clean};
  });
  return {...pairedRoute,review:{...review,builds}};
}

test('dual timing requires every build, all cadences and at least 70% mixed prompt bytes saved',()=>{
  const binding=dossier();
  const timing=b=>timingTuple(b.contract,false,b);
  assert.ok(reviewedBuilds(binding));
  assert.deepEqual(gaps(binding),[]);
  assert.deepEqual(timing(binding),timingTuple(binding.contract,true));
  assert.deepEqual(promptTotals(binding.review.builds[0]),{before:50000,after:15000,targetMet:true});
  assert.throws(()=>plan([binding]),/Missing policy evidence/);
  for(const change of [
    r=>r.pairs[0].active.promptBytes++,
    r=>delete r.pairs[0].active.promptBytes,
    r=>r.normal.source='fixture',
    r=>r.rapid.pairs[1].active.pending=1,
    r=>r.normal.pairs[0].active.lateMatch=false,
    r=>r.accounts=1,r=>r.unsupportedAdjustments=1,r=>r.send.mismatches=1,
    r=>r.normal=r.rapid,r=>r.signature='other'
  ]){
    const bad=dossier();
    change(bad.review.builds.at(-1));
    assert.throws(()=>timing(bad),/Unqualified/);
  }
});

test('popup distinguishes matching, pending and completed writes without inferred savings',()=>{
  const state=(pilot,stats={})=>timingLabel({running:true,intact:true,...stats,pilot:{state:'active',...pilot}});
  assert.equal(state({state:'waiting'}),'checking');
  assert.equal(state({adjusted:0}),'native');
  assert.equal(state({adjusted:1,pending:1,confirmed:true}),'timing');
  assert.equal(state({adjusted:1,confirmed:false}),'waiting');
  assert.equal(state({adjusted:1,confirmed:true}),'confirmed');
  for(const mode of ['paused','off'])assert.equal(state({state:mode,confirmed:true}),undefined);
  for(const stats of [{running:false},{intact:false}])assert.equal(state({adjusted:1,confirmed:true},stats),undefined);
});
