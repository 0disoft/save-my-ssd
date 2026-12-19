import {hash,pkg} from './sources.mjs';
import {grant} from '../core/catalog.ts';
import {fingerprint} from './policies.mjs';
import {buildId,inventoryFor} from './build-selection.mjs';
import {previewPins} from './build-pins.mjs';
import {promptTotals,installedTrial,verifiedCost,cadenceGaps} from './trials.mjs';

export function indexEvidence(data,bindings){
  if(!Array.isArray(data?.results)||!data.results.length||hash(JSON.stringify(data.results))!==data.digest)
    throw Error('Review digest mismatch');
  const rows=new Map();
  for(const row of data.results){
    if(!bindings.some(b=>b.channel==='preview' && grant(b.policy)===row?.approval)||rows.has(row.approval))
      throw Error('Unexpected or duplicate approval');
    rows.set(row.approval,row);
  }
  return rows;
}

// A measurement can fill trial groups only. Account and lifecycle sign-off
// still require the separate reviewedBuilds and plan checks.
export function assess(binding,result,archive){
  const {normal,rapid,mixed}=result;
  const {policy,contract}=binding;
  const runtime=fingerprint(binding);
  const review={archive,version:pkg.version,fingerprint:runtime};
  const signature=mixed?.signature;
  const build=buildId(runtime,signature);
  const pinned=inventoryFor(binding,runtime,previewPins).some(b=>b.status==='preview' && b.signature===signature);
  const missing=[];
  if(binding.channel!=='preview'||result.approval!==grant(policy)||!pinned)missing.push('preview-build');
  const delay=contract.nativeDelayMs;
  const lanes=contract.strategy==='paired-throttle'?2:1;
  const ids=new Set();
  for(const [name,r] of Object.entries({normal,rapid,mixed})){
    if(!r || r.engine!==policy.browser || r.scope!==policy.scope || r.signature!==signature ||
      r.build!==build || r.lifecycle?.build!==build || r.lanes!==lanes ||
      !r.browserVersion || r.browserVersion!==mixed?.browserVersion || !installedTrial(r,review)){
      missing.push(name+'-provenance');
      continue;
    }
    for(const p of r.pairs)for(const s of [p.control,p.active]){
      if(ids.has(s.startedAt))missing.push('reused-sample');
      ids.add(s.startedAt);
      if(s.pending!==0 || s.firstMatch!==true || s.lateMatch!==true ||
        !Number.isSafeInteger(s.firstCommits)||s.firstCommits<1||s.firstCommits>s.commits ||
        s.lateCommits!==s.commits || !Number.isSafeInteger(s.lateDelayMs)||s.lateDelayMs<3000)
        missing.push(name+'-storage');
    }
  }
  if(!verifiedCost(normal)||!normal.pairs.every(p=>[p.control,p.active].every(s=>
    s.starts.slice(1).every((t,i)=>t-s.starts[i]>delay))))missing.push('normal-saves');
  missing.push(...cadenceGaps({...mixed,rapid},review,delay,contract.strategy));
  return {mixedPromptBytes:lanes===2?promptTotals(mixed):undefined,source:mixed?.source,version:mixed?.version,archive:mixed?.archive,signature,build:mixed?.build,
    browserVersion:mixed?.browserVersion,missing:[...new Set(missing)],status:missing.length?'incomplete':'awaiting-review'};
}
