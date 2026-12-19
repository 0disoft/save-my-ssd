import {readFileSync} from 'node:fs';
import {grant,reviewBindings} from '../core/catalog.ts';
import {fingerprint,fingerprintFiles,reviewedBuilds} from './policies.mjs';
import {inventoryFor} from './build-selection.mjs';
import {previewPins} from './build-pins.mjs';
import {gaps} from './trials.mjs';
import {hash} from './sources.mjs';

const digest=file=>hash(readFileSync(file,'utf8').replaceAll('\r',''));
export function snapshot(bindings=reviewBindings,today=new Date().toISOString().slice(0,10)){
  return bindings.map(binding=>{
    const {policy,channel,contract,review}=binding;
    const runtime=fingerprint(binding);
    const decisions=channel==='preview'?previewPins:review?.builds??[];
    const builds=inventoryFor(binding,runtime,decisions,today).map(({rule,...b})=>({
      ...b,status:rule.assetBase.includes('/test-fixture/')?'fixture':b.status
    })).sort((a,b)=>a.signature.localeCompare(b.signature));
    const files=Object.fromEntries([...fingerprintFiles(binding),policy.evidence].map(f=>[f,digest(f)]));
    const supported=channel==='stable' && policy.enabled && reviewedBuilds(binding) &&
      !gaps(binding).length && builds.every(b=>b.status==='approved');
    const status=supported?'supported':!builds.length?'no-live-build':
      builds.find(b=>['invalid','runtime-changed','expired','unreviewed'].includes(b.status))?.status ??
      (channel==='preview'&&builds.some(b=>b.status==='preview')?'preview-only':'not-approved');
    return {status,id:grant(policy),channel,host:new URL(policy.url).hostname,engine:policy.browser,
      storage:contract.storage,scope:policy.scope,runtime,files,builds,
      review:hash(JSON.stringify([policy,review])),supported};
  }).sort((a,b)=>a.id.localeCompare(b.id));
}

// Keep only effective build identities and static bundle digests. An unavailable
// site must not overwrite the last known observation or qualify an approval.
export function changes(previous,current,observations={}){
  const before=new Map((previous?.policies??[]).map(p=>[p.id,p]));
  const sites={...previous?.sites};
  const changed=[],unavailable=[];
  const tests=new Set();
  function schedule(row,reasons,files=[]){
    changed.push({id:row.id,reasons,files});
    for(const name of ['builds','registry','policies','compatibility'])tests.add(name);
    if(row.engine==='firefox'){
      tests.add('gecko-release');
      tests.add('gecko-trial');
    }
    if(row.storage==='localStorage'){
      tests.add('gemini-release');
      tests.add('gemini-isolation');
    }else{
      tests.add('draft-review');
      tests.add('chat-meter');
    }
    if(row.channel==='preview'||row.channel==='candidate'){
      for(const name of ['live-preview','service-pressure','evidence','paired-release','trials'])tests.add(name);
    }
    if(files.some(f=>/^(core|optimizers|observers|scripts)\//.test(f)))
      for(const name of ['adaptive','impact','integrity','history','scheduler','observer'])tests.add(name);
  }
  for(const row of current){
    const old=before.get(row.id);
    before.delete(row.id);
    const reasons=[];
    const files=Object.keys({...old?.files,...row.files}).filter(f=>row.files[f]!==old?.files[f]);
    if(!old)reasons.push('new');
    else{
      if(old.runtime!==row.runtime)reasons.push('runtime');
      if(old.review!==row.review||files.some(f=>f.startsWith('benchmarks/')))reasons.push('evidence');
      if(JSON.stringify(old.builds)!==JSON.stringify(row.builds))reasons.push('builds');
      if(old.supported!==row.supported)reasons.push('support');
    }
    const seen=observations[row.id];
    if(seen){
      if(!seen.digest)unavailable.push({id:row.id,status:seen.status});
      else{
        if(sites[row.id]?.digest!==seen.digest || sites[row.id]?.status!==seen.status ||
          JSON.stringify(sites[row.id]?.matches)!==JSON.stringify(seen.matches))reasons.push('site');
        sites[row.id]=seen;
      }
    }
    if(reasons.length)schedule(row,reasons,files);
  }
  for(const row of before.values()){
    schedule(row,['removed']);
    delete sites[row.id];
  }
  return {changed,unavailable,tests:[...tests].sort().map(name=>'tests/'+name+'.test.mjs'),
    next:{schema:1,policies:current,sites}};
}
