import test from 'node:test';
import assert from 'node:assert/strict';
import {stripTypeScriptTypes} from 'node:module';
import {runInNewContext} from 'node:vm';
import {changes,snapshot} from '../scripts/compatibility.mjs';
import {template} from '../scripts/new-adapter.mjs';
import {catalog,previewCatalog} from '../core/catalog.ts';
import {assetDigest} from '../benchmarks/compatibility.mjs';

const current=snapshot(previewCatalog.bindings);
const [chat,gemini]=['chatgpt.com','gemini.google.com'].map(host=>current.find(b=>b.host===host));
const baseline=changes(null,current).next;

test('an individual build edit, expiry, and removal only select affected service suites',()=>{
  assert.deepEqual(changes(baseline,current).tests,[]);
  for(const status of ['unreviewed','expired','runtime-changed','retired']){
    const rows=structuredClone(current);
    rows.find(b=>b.id===gemini.id).builds[0].status=status;
    const plan=changes(baseline,rows);
    assert.deepEqual(plan.changed.map(c=>c.id),[gemini.id]);
    assert.ok(plan.tests.includes('tests/gemini-release.test.mjs'));
    assert.ok(!plan.tests.includes('tests/chat-meter.test.mjs'));
  }
  assert.deepEqual(changes(baseline,[chat]).changed,[{id:gemini.id,reasons:['removed'],files:[]}]);
});

test('shared scheduler and isolated adapter edits use the actual fingerprint inputs',()=>{
  const before=structuredClone(baseline);
  for(const row of before.policies){
    assert.ok(row.files['optimizers/scheduler.ts']);
    row.files['optimizers/scheduler.ts']='old';
    row.runtime='old';
  }
  const shared=changes(before,current);
  assert.equal(shared.changed.length,2);
  assert.ok(shared.tests.includes('tests/scheduler.test.mjs'));
  const edited=previewCatalog.bindings.map(b=>b.factory==='createLiveChat'?
    {...b,contract:{...b.contract,minimumWriteBytes:90000}}:b);
  assert.deepEqual(changes(baseline,snapshot(edited)).changed.map(r=>r.id),[chat.id]);
  assert.equal(gemini.files['adapters/live-chat.ts'],undefined);
});

test('guest site drift is scoped, cannot approve a build, and unknown observations preserve the baseline',()=>{
  const ok={digest:'abc',matches:[1],status:'assets-present'};
  const first=changes(null,current,{[chat.id]:ok});
  const blocked=changes(first.next,current,{[chat.id]:{status:'unavailable'}});
  assert.deepEqual(blocked.next.sites[chat.id],ok);
  assert.equal(blocked.unavailable.length,1);
  const changed=changes(blocked.next,current,{[chat.id]:{...ok,digest:'def'}});
  assert.deepEqual(changed.changed,[{id:chat.id,reasons:['site'],files:[]}]);
  assert.ok(changed.next.policies.every(row=>!row.supported));
  assert.equal(changes(first.next,current,{[chat.id]:ok}).tests.length,0);
});

test('asset inventory ignores queries, duplicate resources, unrelated origins and load order',async()=>{
  const base='https://example.com/assets/';
  const digest=urls=>assetDigest({evaluate:(fn,args)=>runInNewContext('('+fn+')(args)',{
    document:{scripts:urls.map(src=>({src}))},performance:{getEntriesByType:()=>[]},args,URL,TextEncoder,crypto
  })},[base]);
  const a=await digest([base+'a.js?lang=ko',base+'b.js']);
  assert.match(a,/^[a-f0-9]{64}$/);
  assert.equal(a,await digest([base+'b.js',base+'a.js',base+'a.js','https://elsewhere.test/x']));
  assert.notEqual(a,await digest([base+'c.js']));
  assert.equal(await digest([]),null);
});

test('both service templates are disabled, empty of rules and reject unstable routes',async()=>{
  for(const storage of ['indexedDB','localStorage']){
    const code=template('sample','https://example.org/new',storage);
    const {service,origin,createCandidate}=await import('data:text/javascript,'+encodeURIComponent(stripTypeScriptTypes(code)));
    const [b]=catalog([[origin,service]]).bindings;
    assert.equal(b.channel,'candidate');
    assert.equal(b.policy.enabled,false);
    assert.deepEqual(b.signatures,[]);
    assert.equal(b.contract.completion,storage==='indexedDB'?'transaction':'return');
    assert.throws(createCandidate,/Unreviewed/);
  }
  for(const url of ['https://example.org/?user=1','http://example.org/','https://example.org/*'])
    assert.throws(()=>template('sample',url,'indexedDB'));
  assert.throws(()=>template('../x','https://example.org/','indexedDB'));
});
