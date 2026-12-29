import test from 'node:test';
import {pkg} from '../scripts/sources.mjs';
import assert from 'node:assert/strict';
import {bindings,grant,pairedRoute,previewCatalog,selectRelease,geminiCandidate} from '../core/catalog.ts';
import {evidenceTable} from '../scripts/review-matrix.mjs';
import {entry,plan,timingTuple,fingerprint,reviewedBuilds} from '../scripts/policies.mjs';
import {buildId,signatureId} from '../scripts/build-selection.mjs';
import {report,gaps,promptTotals,transitions,releaseReadiness} from '../scripts/trials.mjs';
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

function dossier(route=pairedRoute){
  const runtime=fingerprint(route);
  const review={archive:'a'.repeat(64),version:pkg.version,fingerprint:runtime};
  const clean={trials:1,mismatches:0};
  const builds=route.signatures.map((rule,index)=>{
    const signature=signatureId(rule),build=buildId(runtime,signature);
    const meta={...review,signature,build,source:'live',engine:'chrome',scope:'new-chat',lanes:2};
    function run(interval,start){
      start+=index*1000;
      const native=route.contract.strategy==='debounce' && interval.every(g=>g<300);
      const starts=[0];
      for(const gap of interval)starts.push(starts.at(-1)+gap);
      const a={version:'160.0.0.0',callers:3,drained:true,firstTimers:[0,0],lateTimers:[0,0],firstFinal:2,lateFinal:2,interval,starts,inputs:4,profileGrowth:20,commits:4,adjusted:0,
        cpuSeconds:1,osWriteTransferBytes:500,failures:0,inputP95Ms:6,mismatches:0,pending:0,
        firstMatch:true,lateMatch:true,firstCommits:4,lateCommits:4,lateDelayMs:route.contract.strategy==='debounce'?3100:5100,promptBytes:10000};
      if(native)a.commits=a.firstCommits=a.lateCommits=1;
      return report(Array.from({length:5},(_,i)=>({
        off:{...a,startedAt:start+i*10+i%2},
        adaptive:native?{...a,startedAt:start+i*10+1-i%2}:{...a,startedAt:start+i*10+1-i%2,commits:2,firstCommits:2,lateCommits:2,firstObserved:2,lateObserved:2,adjusted:3,
          osWriteTransferBytes:200,promptBytes:3000}
      })),{...meta,lanes:route.contract.strategy==='debounce'?1:2,execution:'isolated',install:'unmodified',idle:{trials:15,adjusted:0},
        lifecycle:{...meta,consent:true,activation:true,revoke:true,restore:true}});
    }
    return {...run([380,150,380],300),normal:run([380,380,380],100),rapid:run([150,150,150],200),
      transitions:{...meta,route:route.policy.url,schema:1,accounts:2,browserVersion:'160.0.0.0',
        install:'unmodified',sendConsent:true,unsupportedAdjustments:0,idle:{trials:2,adjusted:0},
        lifecycle:{consent:true,activation:true,revoke:true,restore:true},
        ...Object.fromEntries([...transitions,...(route===geminiCandidate?['syncRead']:[])].map(k=>[k,{...clean,firstMatch:true,lateMatch:true,lateDelayMs:3100,pending:0,adjusted:1}]))},
      status:'approved',date:route.policy.reviewed,expires:null,accounts:2,unsupportedAdjustments:0,
      loggedIn:true,allBuildChecks:true,netBenefit:true,send:clean,ime:clean,paste:clean,delete:clean,
      offline:clean,tabs:clean,reload:clean,close:clean,account:clean,conversation:clean};
  });
  return {...route,review:{...review,builds}};
}

test('Gemini approval requires native single writes, isolated accounts and mixed savings on every build',()=>{
  const candidate=dossier(geminiCandidate);
  const check=b=>timingTuple(b.contract,false,b);
  assert.ok(reviewedBuilds(candidate));
  assert.deepEqual(gaps(candidate),[]);
  assert.deepEqual(check(candidate).slice(0,3),[300,300,900]);
  assert.throws(()=>plan([candidate]),/Missing policy evidence/);
  for(const mutate of [
    r=>delete r.transitions,
    r=>r.transitions.archive='f'.repeat(64),
    r=>r.transitions.sendConsent=false,
    r=>r.transitions.account.lateDelayMs=2999,
    r=>delete r.transitions.syncRead,
    r=>r.transitions.syncRead.pending=1,
    r=>r.transitions.syncRead.lateMatch=false,
    r=>r.normal.pairs[0].active.firstCommits--,
    r=>r.rapid.savingsPercent=1,
    r=>r.rapid.pairs[0].control.adjusted=1,
    r=>r.rapid.pairs[0].active.cpuMs++,
    r=>r.transitions.offline.pending=1,
    r=>r.rapid.pairs[0].active.adjusted=1,
    r=>r.rapid.pairs[0].control.commits=2,
    r=>r.rapid.lanes=2,
    r=>r.pairs.at(-1).active.promptBytes++,
    r=>r.account.mismatches++,
    r=>r.tabs.mismatches++,
    r=>r.delete.mismatches++,
    r=>r.normal.pairs[1].active.firstMatch=false,
  ]){
    const bad=dossier(geminiCandidate);
    mutate(bad.review.builds.at(-1));
    assert.throws(()=>check(bad),/Unqualified Gemini/);
  }
});

test('dual timing requires every build, all cadences and at least 70% mixed prompt bytes saved',()=>{
  const binding=dossier();
  const timing=b=>timingTuple(b.contract,false,b);
  assert.ok(reviewedBuilds(binding));
  assert.deepEqual(gaps(binding),[]);
  assert.deepEqual(timing(binding),timingTuple(binding.contract,true));
  assert.deepEqual(promptTotals(binding.review.builds[0]),{before:50000,after:15000,targetMet:true});
  assert.throws(()=>plan([binding]),/Missing policy evidence/);
  for(const change of [
    r=>r.normal.pairs=structuredClone(binding.review.builds[0].normal.pairs),
    r=>r.pairs[0].active.promptBytes++,
    r=>delete r.pairs[0].active.promptBytes,
    r=>r.normal.source='fixture',
    r=>r.rapid.pairs[1].active.pending=1,
    r=>r.rapid.pairs[1].active.callers=1,
    r=>r.rapid.pairs[1].control.drained=false,
    r=>r.rapid.pairs[1].active.firstObserved++,
    r=>r.rapid.pairs[1].active.lateObserved--,
    r=>r.rapid.pairs[1].control.lateDelayMs=4999,
    r=>r.rapid.pairs[1].active.firstTimers=[1,0],
    r=>r.rapid.pairs[1].control.lateTimers=[0,1],
    r=>r.rapid.pairs[1].control.firstCommits--,
    r=>r.rapid.pairs[1].active.firstFinal=r.rapid.pairs[1].active.lateFinal=1,
    r=>r.normal.pairs[1].control.lateFinal++,
    r=>delete r.pairs[1].active.firstTimers,
    r=>r.transitions.signature='f'.repeat(64),
    r=>r.transitions.close.firstMatch=false,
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

test('each candidate still needs its exact ZIP and formal policy proof even after timing passes',()=>{
  for(const candidate of [pairedRoute,geminiCandidate]){
    const {review}=dossier(candidate);
    const inspect=archive=>evidenceTable({chrome:archive},new Map(),new Map([[grant(candidate.policy),review]]))
      .filter(r=>r.policy===candidate.policy.id);
    const rows=inspect(review.archive);
    assert.equal(rows.length,candidate.signatures.length);
    assert.ok(rows.every(r=>r.state==='blocked'&&r.reasons.includes('policy-proof')));
    assert.ok(inspect('b'.repeat(64)).every(r=>r.reasons.includes('archive')));
    review.builds[0].account.mismatches++;
    assert.ok(inspect(review.archive).every(r=>r.reasons.includes('build-review')));
  }
});

test('Gecko Gemini passes only with its own transition evidence and every cadence',()=>{
  const {review}=dossier(geminiCandidate);
  const check=()=>releaseReadiness(review,300,'debounce','firefox');
  assert.equal(check(),false);
  const receipt={trials:2,firstMatches:2,lateMatches:2,minLateDelayMs:3100,
    mismatches:0,pending:0,limited:0,failures:0,adjustedTrials:2,restored:2};
  for(const row of review.builds){
    delete row.transitions;
    for(const group of [row,row.normal,row.rapid])group.engine='firefox';
    Object.assign(row,{completion:'return',route:geminiCandidate.policy.url,sendConsent:true});
    for(const name of [...transitions,'restore','back','background','syncRead','clear'])
      row[name]={...receipt};
  }
  assert.equal(check(),true);
  assert.equal(releaseReadiness(review,300,'debounce','chrome'),false);
  const last=review.builds.at(-1);
  for(const mutate of [
    r=>r.normal.pairs[0].active.firstCommits--, r=>r.pairs[0].control.firstCommits--,
    r=>r.rapid.engine='chrome', r=>r.rapid.pairs[0].active.adjusted=1,
    r=>r.normal.pairs[1].active.cpuMs++, r=>r.pairs[3].active.promptBytes++,
    r=>r.close.adjustedTrials--, r=>r.syncRead.minLateDelayMs=2999,
    r=>r.clear.failures=1, r=>r.delete.mismatches++,
    r=>r.browserVersion='different', r=>r.route='https://gemini.google.com/u/1/app',
  ]){
    const bad=structuredClone(last);
    mutate(bad);
    review.builds[review.builds.length-1]=bad;
    assert.equal(check(),false);
  }
});

test('a browser family alone cannot identify an installed release trial',()=>{
  const {review}=dossier(geminiCandidate);
  for(const row of review.builds){
    for(const run of [row,row.normal,row.rapid,row.transitions])run.browserVersion='chromium';
  }
  assert.equal(releaseReadiness(review,300,'debounce'),false);
});

test('preview matrix cannot reuse one pair series for two different site builds',()=>{
  for(const binding of previewCatalog.bindings){
    const {review}=dossier(binding);
    const approval=grant(binding.policy);
    const bundles=review.builds.map(({normal,rapid,transitions,...mixed})=>({
      approval,normal,rapid,transitions,mixed,
    }));
    const rows=()=>evidenceTable({'draft-preview':review.archive},new Map([[approval,bundles]]))
      .filter(row=>row.policy===binding.policy.id);
    assert.equal(rows().length,4);
    assert.ok(rows().every(row=>row.allSignaturesReady));
    const before=structuredClone(bundles[1]);
    for(const key of ['normal','rapid','mixed','transitions'])bundles[1][key].browserVersion='161.0';
    assert.ok(rows().every(r=>r.promotion==='blocked' && r.next.includes('accounts') &&
      r.reasons.includes('browser-version-mismatch')));
    bundles[1]=before;
    bundles[1].normal.pairs=structuredClone(bundles[0].normal.pairs);
    const retry=rows().filter(r=>r.next.length);
    assert.deepEqual(retry.map(r=>r.signature),bundles.slice(0,2).map(r=>r.normal.signature));
    for(const r of retry){
      assert.ok(r.promotion==='blocked' && r.reasons.includes('reused-sample'));
      assert.deepEqual(r.next,['normal','rapid','mixed','accounts']);
    }
    assert.ok(rows().every(row=>!row.allSignaturesReady && row.reasons.includes('cross-build-proof')));
  }
});

import { candidateResult, handoff } from '../scripts/candidate.mjs';
import { matchApproved } from '../scripts/candidate-build.mjs';
import { hash } from '../scripts/sources.mjs';

test('candidate handoff separates the preview and each measured stable signature from approval',()=>{
  for (const [site,route] of [['chatgpt',pairedRoute],['gemini',geminiCandidate]]) {
    const preview=previewCatalog.bindings.find(b=>b.factory===route.factory);
    const bundles=b=>dossier(b).review.builds.map(({normal,rapid,transitions,...mixed})=>
      ({approval:grant(b.policy),normal,rapid,transitions,mixed}));
    const pre=bundles(preview), data=bundles(route);
    const previewZip='b'.repeat(64),zip='a'.repeat(64);
    // Independent synthetic runs with distinct timestamps and distinct ZIPs.
    for(const row of pre) {
      row.transitions.archive=previewZip;
      for(const run of [row.normal,row.rapid,row.mixed]){
        run.archive=run.lifecycle.archive=previewZip;
        for(const pair of run.pairs)for(const s of [pair.control,pair.active])s.startedAt+=50000;
      }
    }
    const check=rows=>handoff(site,previewZip,zip,pre,rows);
    assert.equal(check([]).remeasure.length,route.signatures.length);
    const wrong=structuredClone(pre);
    wrong[0].transitions.sendConsent=false;
    const blocked=handoff(site,previewZip,zip,wrong,data);
    assert.equal(blocked.draft,null);
    assert.deepEqual(blocked.previewRemeasure.map(t=>t.signature),[pre[0].normal.signature]);
    assert.deepEqual(blocked.previewRemeasure[0].next,['normal','rapid','mixed','accounts']);
    const different=structuredClone(data);
    for(const row of different)for(const key of ['normal','rapid','mixed','transitions'])
      row[key].browserVersion='161.0';
    const mismatch=check(different);
    assert.equal(mismatch.draft,null);
    assert.ok(mismatch.issues.includes('browser-version-mismatch'));
    assert.equal(mismatch.remeasure.length,data.length);
    assert.ok(mismatch.remeasure.every(t=>t.reasons.includes('browser-version-mismatch')));
    const ok=check(data);
    assert.deepEqual(ok.previewRemeasure,[]);
    assert.ok(ok.preview.allSignaturesReady && ok.candidate.measured);
    assert.equal(ok.state,'awaiting-review');
    assert.ok(ok.issues.includes('policy-proof') && ok.issues.includes('build-review'));
    assert.equal(ok.remeasure.length,0);
    assert.equal(ok.draft.review.archive,zip);
    assert.ok(ok.draft.review.builds.every(row=>!row.status && !row.loggedIn));
    assert.equal(reviewedBuilds({...route,review:ok.draft.review}),false);
    assert.throws(()=>plan([{...route,review:ok.draft.review}]));
    const reviewed=dossier(route).review;
    reviewed.builds=reviewed.builds.map((row,i)=>({...row,...structuredClone(ok.draft.review.builds[i])}));
    const compare=()=>handoff(site,previewZip,zip,pre,data,reviewed);
    assert.deepEqual(compare().issues,['policy-proof']);
    reviewed.builds[0].normal.pairs[0].active.cpuMs++;
    assert.ok(compare().issues.includes('review-measurements'));
    assert.notEqual(ok.preview.fingerprint,ok.candidate.fingerprint);
    assert.notEqual(ok.preview.approval,ok.candidate.approval);
    assert.throws(()=>handoff(site,zip,zip,pre,data));
    assert.throws(()=>check([...data,data[0]]),/Duplicate/);
    const load=r=>candidateResult(site,{results:[r],digest:hash(JSON.stringify([r]))});
    assert.throws(()=>load(pre[0]),/grant/);
    assert.equal(load(data[0]),data[0]);
    const bad=structuredClone(data[0]);
    bad.normal.source='fixture';
    assert.throws(()=>load(bad),/Live/);
    for(const mutate of [
      row=>row.normal.signature=data[1].mixed.signature,
      row=>row.normal.version='1.98.0',
      row=>row.rapid.archive=previewZip,
      row=>row.mixed.source='fixture',
      row=>row.transitions.sendConsent=false,
      row=>row.transitions.browserVersion='169.0',
      row=>delete row.transitions,
    ]){
      const copy=structuredClone(data);
      mutate(copy[0]);
      const result=check(copy);
      assert.ok(!result.candidate.measured);
      assert.equal(result.draft,null);
      assert.deepEqual(result.remeasure.map(r=>r.signature),[data[0].mixed.signature]);
    }
    const copy=structuredClone(data);
    copy[1].normal.pairs=structuredClone(copy[0].normal.pairs);
    assert.equal(check(copy).remeasure.length,2);
    const shared=structuredClone(data);
    shared[0].normal.pairs=structuredClone(pre[0].normal.pairs);
    assert.equal(check(shared).candidate.measured,false);
    data[0].mixed.body='private-text';
    data[0].transitions.accountId='private-id';
    assert.doesNotMatch(JSON.stringify(check(data)),/private-text|private-id/);
  }
});

test('approved package must match the measured archive and independent rebuild',()=>{
  const binding=dossier();
  const bytes=Buffer.from('measured'), sha256=hash(bytes);
  binding.review.archive=sha256;
  matchApproved([binding],bytes,{sha256});
  assert.throws(()=>matchApproved([binding],Buffer.from('other'),{sha256}),/Approved ZIP/);
  assert.throws(()=>matchApproved([binding],bytes,{sha256:'b'.repeat(64)}),/rebuild/);
  binding.review.version='1.98.0';
  assert.throws(()=>matchApproved([binding],bytes,{sha256}),/version/);
});
