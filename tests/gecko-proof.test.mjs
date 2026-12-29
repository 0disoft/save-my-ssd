import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { geminiRules } from '../adapters/build-data.ts';
import { firefoxGemini, routeFor } from '../scripts/candidate-build.mjs';
import { captureStatus, geckoRule, geckoEvidence } from '../scripts/gecko-proof.mjs';
import { inspectGecko } from '../scripts/gecko-gemini.mjs';
import { fingerprint } from '../scripts/policies.mjs';
import { buildId, signatureId } from '../scripts/build-selection.mjs';
import { pkg, sources } from '../scripts/sources.mjs';
import { gaps } from '../scripts/trials.mjs';

const rule={assetBase:'https://gemini.gstatic.com/',scheduler:'T:10:1',update:'U:12:1',
  draft:'Object.next:14:1',callers:['123456789'],callback:'()=>{f(a)}'};
const signature=signatureId(rule), runtime=fingerprint(firefoxGemini), build=buildId(runtime,signature);
const meta={engine:'firefox',archive:'a'.repeat(64),version:pkg.version,browserVersion:'162.0.2'};
const capture={...meta,source:'attended',eligible:false,accountConfirmed:true,status:'needs-independent-review',
  route:firefoxGemini.policy.url,fingerprint:runtime,commits:4,lateCommits:4,lateDelayMs:3100,
  removed:true,signatures:[{signature,build,rule}]};
const fresh={permission:true,statistics:true,revoke:true};
const install={...meta,signed:true,rehearsal:false,installed:'b'.repeat(64),prior:'c'.repeat(64),
  previous:'1.101.0',fresh,upgrade:{...fresh}};
const run={...meta,source:'live',install:'unmodified',installed:install.installed,fingerprint:runtime,signature,build};
const review={...meta,fingerprint:runtime,install,captures:[capture],builds:[{...run,normal:{...run},rapid:{...run}}]};
const binding={...firefoxGemini,signatures:[rule],review};

test('Firefox requires independent, attended, stable captures for each reviewed rule',()=>{
  assert.ok(geckoEvidence(binding));
  assert.equal(captureStatus(capture.status,true),capture.status);
  for(const removed of [false,undefined])
    assert.equal(captureStatus(capture.status,removed),'cleanup-unconfirmed');
  assert.equal(captureStatus('editor-changed',undefined),'editor-changed');
  for(const delta of [{source:'guest'},{accountConfirmed:false},{removed:false},{lateCommits:5},
    {lateDelayMs:2999},{browserVersion:'162.0.1'},{archive:install.prior},{fingerprint:install.prior},
    {signatures:[{signature,build,rule:{...rule,update:'X:11:2'}}]}])
    assert.equal(geckoEvidence({...binding,review:{...review,captures:[{...capture,...delta}]}}),false);
  for(const chrome of geminiRules)assert.equal(geckoRule(chrome),false);
  const result=inspectGecko({zip:meta.archive,captures:[capture,capture]});
  assert.ok(result.issues.includes('duplicate-capture'));
  assert.ok(result.issues.includes('unreviewed-signature'));
  assert.equal(result.status,'blocked');
  assert.throws(()=>routeFor('firefox-gemini'),/No reviewed/);
});

test('Firefox ties all three cadences to the same signed installation without granting approval',()=>{
  const issues=gaps(binding);
  assert.ok(!issues.includes('signed-install') && !issues.includes('firefox-capture'));
  assert.ok(issues.includes('gecko-transitions') && issues.includes('paired-cost'));
  for(const change of [{rehearsal:true},{previous:pkg.version},{upgrade:{...fresh,revoke:false}},
    {fresh:{...fresh,statistics:false}},{browserVersion:'162.0.1'}])
    assert.ok(gaps({...binding,review:{...review,install:{...install,...change}}}).includes('signed-install'));
  for(const lane of ['mixed','normal','rapid'])for(const delta of [{installed:install.prior},
    {browserVersion:'162.0.1'},{engine:'chrome'},{source:'guest'},{build:install.prior}]){
    const copy=structuredClone(binding.review), row=copy.builds[0];
    Object.assign(lane==='mixed'?row:row[lane],delta);
    assert.equal(geckoEvidence({...binding,review:copy}),false);
  }
});

test('isolated Firefox candidate can be frozen with a synthetic rule without changing production',()=>{
  mkdirSync('.output',{recursive:true});
  const cwd=mkdtempSync('.output/gecko-proof-');
  try{
    for(const [path,data] of sources()){
      const file=join(cwd,path);
      mkdirSync(dirname(file),{recursive:true});
      writeFileSync(file,path==='adapters/gecko-live.ts'
        ? data.toString().replace('geminiRule)[]=[];', 'geminiRule)[]='+JSON.stringify([rule])+';'):data);
    }
    const frozen=JSON.parse(execFileSync(process.execPath,['scripts/candidate.mjs','freeze','firefox-gemini'],
      {cwd,windowsHide:true,encoding:'utf8',timeout:150000}));
    assert.deepEqual(frozen.signatures,[signature]);
    assert.match(frozen.archive,/^[a-f0-9]{64}$/);
    assert.equal(firefoxGemini.signatures.length,0);
  }finally{rmSync(cwd,{recursive:true,force:true,maxRetries:3})}
});
