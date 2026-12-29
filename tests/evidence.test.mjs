import {test} from 'node:test';
import assert from 'node:assert/strict';
import {reviewBindings,previewCatalog,deployments,grant} from '../core/catalog.ts';
import {hash,pkg} from '../scripts/sources.mjs';
import {buildId,signatureId} from '../scripts/build-selection.mjs';
import {fingerprint} from '../scripts/policies.mjs';
import {report,transitions} from '../scripts/trials.mjs';
import {evidenceTable,packageRoutes} from '../scripts/review-matrix.mjs';
import {assess,indexEvidence,nextTrials,copyRun,installedPlan} from '../scripts/evidence.mjs';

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
    const a={version:'chromium',callers:3,drained:true,firstTimers:[0,0],lateTimers:[0,0],firstFinal:2,lateFinal:2,interval,starts,inputs:starts.length,profileGrowth:20,commits:4,adjusted:0,
      cpuSeconds:1,osWriteTransferBytes:500,failures:0,inputP95Ms:6,mismatches:0,pending:0,
      firstMatch:true,lateMatch:true,firstCommits:4,lateCommits:4,lateDelayMs:5100};
    return report(Array.from({length:5},(_,i)=>({
      off:{...a,startedAt:start+i*10+i%2},
      adaptive:{...a,startedAt:start+i*10+1-i%2,commits:2,firstCommits:2,lateCommits:2,firstObserved:2,lateObserved:2,adjusted:3,osWriteTransferBytes:200}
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
  const full=structuredClone(row);
  for(const pair of full.rapid.pairs)for(const sample of [pair.control,pair.active]){
    delete sample.callers;
    delete sample.drained;
  }
  const pending=r=>installedPlan(b,r,archive,signature,'chromium');
  assert.deepEqual(pending(full).blocked,['mixed-prompt-bytes','rapid-lanes']);
  for(const pair of full.mixed.pairs){
    pair.control.promptBytes=1000;
    pair.active.promptBytes=300;
  }
  for(const pair of full.rapid.pairs)for(const sample of [pair.control,pair.active]){
    sample.callers=3;
    sample.drained=true;
  }
  assert.deepEqual(pending(full),{runs:['accounts']});
  full.transitions={...meta,signature,browserVersion:'chromium',engine:'chrome',scope:'new-chat',
    route:b.policy.url,schema:1,accounts:2,sendConsent:true,unsupportedAdjustments:0,install:'unmodified',
    idle:{trials:4,adjusted:0},lifecycle:{consent:true,activation:true,revoke:true,restore:true},
    ...Object.fromEntries(transitions.map(key=>[key,{trials:1,adjusted:1,firstMatch:true,lateMatch:true,
      lateDelayMs:3000,pending:0,mismatches:0}]))};
  assert.deepEqual(pending(full),{runs:[]});
  for(const patch of [{route:'https://chatgpt.com/c/other'},{signature:'wrong'},{install:'modified-fixture'},
    {archive:'b'.repeat(64)},{browserVersion:'other'},{source:'fixture'},{sendConsent:false},{accounts:1},
    {lifecycle:{...full.transitions.lifecycle,revoke:false}},{idle:{trials:4,adjusted:1}}]){
    assert.deepEqual(pending({...full,transitions:{...full.transitions,...patch}}).blocked,['account-transitions']);
  }
  const custom=structuredClone(row.normal);
  custom.pairs[0].control.text='private';
  custom.lifecycle.account='private';
  const copied=copyRun(custom);
  assert.doesNotMatch(JSON.stringify(copied),/private/);
  assert.equal(assess(b,{...row,normal:copied},archive).status,'awaiting-review');
  const schedule=(r)=>nextTrials(b,r,archive,signature,'chromium');
  assert.deepEqual(schedule(row),{runs:[]});
  for(const name of ['normal','rapid','mixed']){
    const partial={...row};
    delete partial[name];
    assert.deepEqual(schedule(partial),{runs:[name]});
    const lone={approval:row.approval,[name]:row[name]};
    assert.deepEqual(schedule(lone).runs,['normal','rapid','mixed'].filter(n=>n!==name));
  }
  for(const [field,value] of Object.entries({archive:'b'.repeat(64),version:'old',engine:'firefox',
      scope:'conversation',signature:'wrong',build:'wrong',source:'fixture',browserVersion:'old',fingerprint:'old'})){
    const change=schedule({...row,rapid:{...row.rapid,[field]:value}});
    assert.deepEqual(change.expired,[field]);
    assert.deepEqual(change.runs,['normal','rapid','mixed']);
  }
  const files={chrome:'d'.repeat(64),firefox:'e'.repeat(64),'draft-preview':archive};
  const table=evidenceTable(files,new Map([[row.approval,[{...row,account:'secret',text:'hidden-draft'}]]]));
  assert.doesNotMatch(JSON.stringify(table),/secret|hidden-draft/);
  assert.deepEqual(table.filter(r=>r.state==='awaiting-review').map(r=>r.signature),[signature]);
  assert.ok(table.filter(r=>r.channel==='candidate').every(r=>r.state==='blocked'));
  const foreign={...row,mixed:{...row.mixed,signature:'private',source:'private',browserVersion:'private'}};
  const unrelated=evidenceTable(files,new Map([[row.approval,[row,foreign]]]));
  assert.equal(unrelated.filter(r=>r.state==='expired').length,1);
  assert.deepEqual(unrelated.filter(r=>r.state!=='expired'),table);
  assert.doesNotMatch(JSON.stringify([unrelated,assess(b,foreign,archive)]),/private/);
  const results=[row],digest=hash(JSON.stringify(results));
  assert.equal(indexEvidence({results,digest},reviewBindings).size,1);
  row.normal.pairs[0].active.lateMatch=false;
  assert.throws(()=>indexEvidence({results,digest},reviewBindings),/digest/);
  assert.ok(assess(b,row,archive).missing.includes('normal-storage'));
  assert.ok(schedule(row).blocked.includes('normal-storage'));
  assert.deepEqual(schedule(row).runs,[]);
});

test('packaged routes distinguish stable, experimental and diagnostic without importing trial consent',async()=>{
  const chrome = await import('../.generated/chrome-catalog.js');
  const firefox = await import('../.generated/firefox-catalog.js');
  const routes = packageRoutes('chrome',chrome);
  assert.deepEqual(routes.filter(r=>r.channel==='stable').map(r=>r.policy),['draft-pilot']);
  const gemini = routes.find(r=>r.url==='https://gemini.google.com/app');
  assert.equal(gemini.channel,'experimental');
  assert.equal(gemini.policy,'gemini-experiment');
  const trial = previewCatalog.bindings.find(b=>b.policy.url===gemini.url);
  assert.notEqual(gemini.approval,grant(trial.policy));
  assert.ok(packageRoutes('firefox',firefox).every(r=>r.channel==='diagnostic' && r.approval===null));
  for (const change of [{approval:grant(trial.policy)},{experimental:false},{enabled:false}]) {
    const policies = chrome.policies.map(p=>p.url===gemini.url ? {...p,...change} : p);
    assert.throws(()=>packageRoutes('chrome',{...chrome,policies}),/chrome/);
  }
  assert.throws(()=>packageRoutes('chrome',firefox),/catalog size/);
});
