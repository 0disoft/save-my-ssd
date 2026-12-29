import test from 'node:test';
import assert from 'node:assert/strict';
import {geckoCatalog,bindings,grant,previewCatalog,selectGecko} from '../core/catalog.ts';
import {gaps,geckoTransitions,geckoInstall} from '../scripts/trials.mjs';
import {entry,plan} from '../scripts/policies.mjs';
import {include,compare} from '../core/impact.ts';

for(const candidate of geckoCatalog.bindings){
  const {policy,contract}=candidate;
  test(policy.id+' isolates the Firefox channel and refuses fixtures and unverified routes',()=>{
    assert.equal(policy.browser,'firefox');
    assert.equal(candidate.signatures.length,0);
    assert.ok(gaps(candidate).includes('no-live-build'));
    if(policy.storage==='indexedDB')assert.ok(gaps(candidate).includes('gecko-close-unresolved'));
    assert.ok(gaps(candidate).includes('gecko-transitions'));
    assert.equal(bindings.some(b=>b.policy.enabled && b.policy.browser==='firefox'),false);
    const preview=previewCatalog.bindings.find(b=>b.policy.url===policy.url);
    assert.deepEqual(selectGecko(new Map([[grant(preview.policy),{}]])),[]);
    const selected=selectGecko(new Map([[grant(policy),{}]]));
    assert.equal(selected.length,1);
    assert.throws(()=>entry(selected),/Firefox route evidence/);
    assert.throws(()=>plan([{...candidate,signatures:preview.signatures}]),/Firefox timing evidence/);
  });

  test(policy.id+' requires exact independent transition receipts including late reads',()=>{
    const clean={trials:3,firstMatches:3,minLateDelayMs:3000,failures:0,adjustedTrials:3,restored:3,lateMatches:3,mismatches:0,pending:0,limited:0};
    const close=policy.storage==='indexedDB'?{...clean,transactionCompletes:3,reopenedMatches:3,aborts:0}:clean;
    const row={engine:'firefox',browserVersion:'162',source:'live',install:'unmodified',
      completion:contract.completion,background:clean,close,reload:clean,back:clean,
      loggedIn:true,accounts:2,sendConsent:true,unsupportedAdjustments:0,
      restore:clean,send:clean,ime:clean,paste:clean,offline:clean,conversation:clean,
      account:clean,tabs:clean,syncRead:clean,delete:clean,clear:clean};
    assert.ok(geckoTransitions(row,contract));
    for(const patch of [{engine:'chrome'},{source:'fixture'},{source:'guest'},{completion:null},
      {sendConsent:false},{accounts:1},{unsupportedAdjustments:1},{restore:undefined},
      {send:{...clean,minLateDelayMs:2999}},{ime:{...clean,failures:1}},{offline:{...clean,firstMatches:2}},
      {background:{...clean,limited:1}},{back:{...clean,restored:2}},{close:{...close,lateMatches:2}},
      {reload:{...clean,adjustedTrials:0}},{account:{...clean,mismatches:1}},{tabs:{...clean,pending:1}}])
      assert.ok(!geckoTransitions({...row,...patch},contract));
    if(policy.storage==='indexedDB'){
      assert.ok(!geckoTransitions({...row,close:clean},contract));
      for(const patch of [{transactionCompletes:2},{reopenedMatches:2},{aborts:1}])
        assert.ok(!geckoTransitions({...row,close:{...close,...patch}},contract));
      assert.ok(gaps(candidate).includes('signed-install'));
    }
    if(policy.storage==='localStorage')for(const key of ['syncRead','delete','clear'])
      assert.ok(!geckoTransitions({...row,[key]:undefined},contract));
  });

  test(policy.id+' recovered limited reports never contribute efficacy samples',()=>{
    const totals={calls:12,completed:12,failures:0,limited:1,paused:0,lightSessions:1,
      pilotSessions:1,adjusted:3,durationMs:30000,repeats:0};
    const extra={inputs:20,requests:12,writes:12,failed:0,targetBytes:10000,missing:0,idle:0};
    const row=include(undefined,totals,extra,policy);
    assert.deepEqual(row.groups,{});
    assert.equal(Object.values(row.targets)[0].incomplete,1);
    assert.equal(compare([row,row,row],policy,'',false,true).reliable,false);
  });
}

test('Firefox signing proof cannot be borrowed from a rehearsal or an unsigned ZIP',()=>{
  const good={permission:true,statistics:true,revoke:true};
  const row={engine:'firefox',signed:true,rehearsal:false,browserVersion:'162.0.2',version:'1.93.0',previous:'1.92.0',
    installed:'a'.repeat(64),prior:'b'.repeat(64),archive:'c'.repeat(64),fresh:good,upgrade:good};
  const valid=patch=>geckoInstall({...row,...patch},row.archive,row.version);
  assert.ok(valid({}));
  assert.ok(!valid({browserVersion:undefined}));
  assert.ok(geckoInstall(row,row.archive,row.version,[{browserVersion:'162.0.2'}]));
  assert.ok(!geckoInstall(row,row.archive,row.version,[{browserVersion:'162.0.2'},{browserVersion:'161.0'}]));
  for(const patch of [{rehearsal:true},{signed:false},{archive:row.prior},{installed:row.archive},{prior:row.archive},
    {version:'1.92.0'},{previous:row.version},{fresh:{...good,revoke:false}},{upgrade:{...good,statistics:false}}])
    assert.ok(!valid(patch));
});
