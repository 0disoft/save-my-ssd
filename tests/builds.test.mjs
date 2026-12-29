import test from 'node:test';
import assert from 'node:assert/strict';
import {runInNewContext} from 'node:vm';
import {previewCatalog,bindings} from '../core/catalog.ts';
import {buildData,buildId,buildState,inventoryFor,signatureId} from '../scripts/build-selection.mjs';
import {previewPins} from '../scripts/build-pins.mjs';
import {fingerprint} from '../scripts/policies.mjs';
import {markers,auditRules} from '../scripts/rule-audit.mjs';
import {inventory,frameProbe} from '../benchmarks/assets.mjs';
import {previewGroups} from '../scripts/preview-catalog.mjs';

const [chat,gemini]=previewCatalog.bindings;
const today='2026-12-29';

test('runtime and individual build identities are independent of list order and additions',()=>{
  for(const binding of [chat,gemini]){
    const runtime=fingerprint(binding);
    const before=inventoryFor(binding,runtime,previewPins,today);
    assert.ok(inventoryFor(binding,runtime,previewPins,'2026-12-28').every(r=>r.status==='invalid'));
    assert.deepEqual(before.filter(r=>r.status==='preview').map(r=>r.signature),
      previewGroups.flatMap(g=>g.items).filter(i=>i.factory===binding.factory).flatMap(i=>i.signatures.map(signatureId)));
    const next={...binding,signatures:[{...binding.signatures[0],scheduler:'changed'},...binding.signatures.toReversed()]};
    assert.equal(fingerprint(next),runtime);
    const [added,...rest]=inventoryFor(next,runtime,previewPins,today);
    assert.equal(added.status,'unreviewed');
    assert.deepEqual(rest.reverse(),before);
    for(const patch of [{factory:'newRuntime'},{policy:{...binding.policy,revision:'999'}},
      {contract:{...binding.contract,minimumWriteBytes:12}}]){
      const changed=fingerprint({...binding,...patch});
      assert.ok(inventoryFor(binding,changed,previewPins,today).every(r=>r.status==='runtime-changed'));
    }
    assert.throws(()=>inventoryFor({...binding,signatures:[...binding.signatures,binding.signatures[0]]},runtime,previewPins,today));
    assert.throws(()=>inventoryFor(binding,runtime,previewPins.concat(previewPins),today));
  }
});

test('UTC expiry is exclusive, retirement is per build, malformed pins are inactive',()=>{
  const beforeExpiry='2026-12-18';
  const runtime=fingerprint(chat),signature=signatureId(chat.signatures[0]);
  const row={signature,build:buildId(runtime,signature),status:'approved',date:'2026-12-17',expires:'2026-12-19'};
  assert.equal(buildState(runtime,signature,row,beforeExpiry),'approved');
  assert.equal(buildState(runtime,signature,row,row.expires),'expired');
  for(const patch of [{date:'2026-12-20'},{expires:'2027-02-29'},{expires:undefined},{status:'other'}])
    assert.equal(buildState(runtime,signature,{...row,...patch},beforeExpiry),'invalid');
  const rows=previewPins.map(r=>r.signature===signature?{...r,status:'retired'}:r);
  const decisions=inventoryFor(chat,runtime,rows,today);
  assert.equal(decisions[0].status,'retired');
  assert.deepEqual(decisions.slice(1),inventoryFor(chat,runtime,previewPins,today).slice(1));
  const selected={...chat,signatures:decisions.slice(1).map(d=>d.rule)};
  const output=buildData([selected]);
  assert.ok(!output.includes('ad2cfe04b9'));
  assert.ok(output.includes('1e32d88eec'));
  assert.ok(!output.includes(gemini.signatures[0].callers[0]));
});

test('catalog audit checks distinct caller and draft markers even with a shared timer',()=>{
  const items=[chat,gemini];
  const source=[...markers(items)].join(' ');
  auditRules({'policy.js':source},items);
  for(const id of ['1e32d88eec','ad2cfe04b9','ccc43a98df',gemini.signatures[1].callers[0]]){
    assert.throws(()=>auditRules({'policy.js':source.replace(id,'')},items),/Missing/);
    assert.throws(()=>auditRules({'worker.js':id},[]),/Unexpected/);
  }
  assert.throws(()=>auditRules({'worker.js':source+' '+bindings[0].signatures[0].scheduler},items),/Unexpected/);
});

test('Gemini path inventory strips queries, excludes unrelated hosts and outputs no identifiers',async()=>{
  const rule=gemini.signatures[0];
  let h=2166136261;
  for(const c of '/fixture.js')h=Math.imul(h^c.charCodeAt(0),16777619)>>>0;
  const scan=src=>inventory({evaluate:(fn,rules)=>runInNewContext('('+fn+')(rules)',{
    rules,URL,document:{scripts:[{src}]},performance:{getEntriesByType:()=>[]}
  })},[{...rule,callers:[String(h)]}]);
  const src=rule.assetBase+'fixture.js?private=secret';
  const stack=['Error',...[rule.scheduler,rule.update,rule.draft].map(tag=>
    tag.replace(':',' ('+src+':')+')')].join('\n at ');
  const window={setTimeout:()=>0};
  const install=runInNewContext('('+frameProbe+')',{window,URL,Error:class{stack=stack}});
  const stop=install({nativeDelayMs:300,rules:[{...rule,callers:[String(h)]},rule]});
  window.setTimeout(()=>{},300);
  assert.deepEqual(Array.from(stop().counts,c=>c.caller),[1,0]);
  const report=await scan(src);
  assert.equal(report[0].status,'assets-present');
  assert.doesNotMatch(JSON.stringify(report),/private|fixture|secret|https/);
  assert.equal((await scan('https://other.example/fixture.js'))[0].status,'unknown');
});

test('frame inventory counts matching prefixes and leaves newer timer hooks alone',()=>{
  const [r]=chat.signatures;
  const stack=['Error',r.scheduler,r.update,r.draft,r.callers[0]].join('\n at a (').replaceAll('\n',')\n')+')';
  const native=()=>76,window={setTimeout:native};
  const install=runInNewContext('('+frameProbe+')',{window,Error:class{stack=stack}});
  const stop=install({nativeDelayMs:250,rules:[r,{...r,draft:'other'}]});
  assert.equal(window.setTimeout(()=>{},250),76);
  window.setTimeout(()=>{},350);
  const result=stop();
  assert.deepEqual(Array.from(result.counts,c=>c.caller),[1,0]);
  assert.equal(result.counts[1].update,1);
  assert.doesNotMatch(JSON.stringify(result),/https|callback|878089/);
  assert.equal(window.setTimeout,native);
  const end=install({nativeDelayMs:250,rules:[r]});
  const replacement=window.setTimeout=()=>88;
  assert.equal(end().intact,false);
  assert.equal(window.setTimeout,replacement);
});

test('one selected Gemini build compiles with working private frame keys and no other rules',async()=>{
  const {build}=await import('rolldown');
  const source=buildData([{...gemini,signatures:[gemini.signatures[1]]}]);
  const {output}=await build({
    input:'adapters/live-gemini.ts',write:false,tsconfig:false,
    plugins:[{name:'selection',load(id){if(id.endsWith('build-data.ts'))return source}}],
    output:{format:'iife',name:'adapter',minify:{mangleProps:{include:/^(assetBase|scheduler|callers|callback)$/}}}
  });
  const code=output[0].code;
  assert.ok(!code.includes(gemini.signatures[0].callers[0]));
  const [rule]=gemini.signatures.slice(1);
  const match=runInNewContext(code+';adapter.geminiTimer',{URL});
  assert.equal(match('',rule.callback),'assets');
  assert.equal(match('',gemini.signatures[0].callback),false);
});

test('Gemini preview preserves existing frame identities and the observed December 21 build',()=>{
  const ids=gemini.signatures.map(signatureId);
  assert.deepEqual(ids,[
    '2289334525b65fd38b1f9a6c9a2860db258bfaf8275c513d43b54e1de3167137',
    'a6e8de6092ba85b35d7c65c884645d201af6a552d49206295b969cd9551a147e',
    '91afa2b27d71452643f761aa56614ea437a1e781b7bfbb2568d1a59671cb258e',
    'af5fcb521675240b112feed4c6eef97e27b997bad61d1b2d8fe2679e0df28546'
  ]);
  const rows=inventoryFor(gemini,fingerprint(gemini),previewPins,today);
  assert.ok(rows.every(row=>row.status==='preview'));
  assert.equal(buildData(bindings).includes('2479226054'),false);
});
