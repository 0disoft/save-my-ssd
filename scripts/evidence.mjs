import {hash,pkg} from './sources.mjs';
import {grant,pairedRoute,geminiCandidate} from '../core/catalog.ts';
import {fingerprint} from './policies.mjs';
import {buildId,inventoryFor} from './build-selection.mjs';
import {previewPins} from './build-pins.mjs';
import {promptTotals,installedTrial,verifiedCost,cadenceGaps,transitionProof,drainedPair,drainedRapid} from './trials.mjs';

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
  const anchor=mixed??normal??rapid;
  const signature=anchor?.signature;
  const build=buildId(runtime,signature);
  const candidate=binding===pairedRoute || binding===geminiCandidate;
  const pinned=candidate ? binding.signatures.some(rule=>hash(JSON.stringify(rule))===signature)
    : inventoryFor(binding,runtime,previewPins).some(b=>b.status==='preview' && b.signature===signature);
  const missing=[];
  if((!candidate && binding.channel!=='preview')||result.approval!==grant(policy)||!pinned)
    missing.push(candidate?'candidate-build':'preview-build');
  const delay=contract.nativeDelayMs;
  const lanes=contract.strategy==='paired-throttle'?2:1;
  const ids=new Set();
  for(const [name,r] of Object.entries({normal,rapid,mixed})){
    if(!r || r.engine!==policy.browser || r.scope!==policy.scope || r.signature!==signature ||
      r.build!==build || r.lifecycle?.build!==build || r.lanes!==lanes ||
      !r.browserVersion || r.browserVersion!==anchor?.browserVersion || !installedTrial(r,review)){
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
  missing.push(...cadenceGaps({signature,build:anchor?.build,browserVersion:anchor?.browserVersion,...mixed,rapid},review,delay,contract.strategy));
  const digest=value=>typeof value==='string' && /^[a-f0-9]{64}$/.test(value)?value:undefined;
  const version=value=>typeof value==='string' && /^\d+(?:\.\d+){1,4}$/.test(value)?value:undefined;
  return {mixedPromptBytes:promptTotals(mixed),source:['live','fixture'].includes(anchor?.source)?anchor.source:undefined,
    version:version(anchor?.version),archive:digest(anchor?.archive),signature:digest(signature),build:digest(anchor?.build),
    browserVersion:version(anchor?.browserVersion),missing:[...new Set(missing)],status:missing.length?'incomplete':'awaiting-review'};
}

export const cadences=['normal','rapid','mixed'];

// A missing run may be added to a clean bundle. Never sample around a failed
// run or carry results across archives, browser versions or build signatures.
export function nextTrials(binding,result,archive,signature,browserVersion){
  if(!result)return {runs:cadences};
  const present=cadences.filter(name=>result[name]);
  const missing=cadences.filter(name=>!result[name]);
  const anchor=result.mixed??result.normal??result.rapid;
  const {policy}=binding;
  const runtime=fingerprint(binding);
  const expected={archive,version:pkg.version,engine:policy.browser,scope:policy.scope,
    fingerprint:runtime,signature,build:buildId(runtime,signature),browserVersion,
    source:'live',install:'unmodified'};
  const changed=Object.keys(expected).filter(key=>present.some(name=>result[name][key]!==expected[key]));
  if(!anchor || changed.length)return {runs:cadences,expired:changed};
  const checks=assess(binding,result,archive);
  const blockers=checks.missing.filter(issue=>!missing.some(name=>issue.startsWith(name+'-')));
  return blockers.length?{runs:[],blocked:blockers}:{runs:missing};
}

// Do not carry extra fields from an imported report into a new file.
export function copyRun(row){
  const pick=(obj,fields)=>Object.fromEntries(fields.split(' ').map(k=>[k,obj[k]]));
  const sample=s=>pick(s,'inputs commits adjusted callers drained firstTimers lateTimers firstObserved lateObserved firstFinal lateFinal promptBytes failures mismatches cpuMs processBytes profileGrowth inputP95Ms starts driftMs firstMatch lateMatch firstCommits lateCommits pending lateDelayMs startedAt');
  return {
    ...pick(row,'archive version fingerprint build source signature engine scope lanes execution install schema browserVersion before after failureDelta nativeTrials decision savingsPercent cpuMedianDeltaMs'),
    idle:pick(row.idle,'trials adjusted'),
    lifecycle:pick(row.lifecycle,'archive version fingerprint build source consent activation revoke restore'),
    pairs:row.pairs.map(p=>({...pick(p,'id gaps first outcome'),control:sample(p.control),active:sample(p.active)}))
  };
}

// Keep cadence-only diagnostics readable, but never promote them on their own.
export function installedPlan(binding,result,archive,signature,browserVersion){
  const plan=nextTrials(binding,result,archive,signature,browserVersion);
  if(plan.expired || plan.blocked)return plan;
  const blocked=[];
  if(result?.mixed && !promptTotals(result.mixed)?.targetMet)blocked.push('mixed-prompt-bytes');
  if(binding.contract.strategy==='paired-throttle'){
    for(const name of cadences) if(result?.[name] &&
      !(name==='rapid'?drainedRapid:drainedPair)(result[name]))blocked.push(name+'-lanes');
  }
  if(binding.contract.strategy==='debounce' && binding.policy.browser==='chrome'){
    for(const name of cadences) if(result?.[name]?.pairs.some(p=>[p.control,p.active].some(s=>
      s.firstCommits!==s.lateCommits)))blocked.push(name+'-late-write');
  }
  if(result?.transitions && (plan.runs.length ||
    !transitionProof(result.transitions,result.mixed,binding.policy.url,binding.channel)))blocked.push('account-transitions');
  if(blocked.length)return {runs:[],blocked};
  return {runs:result?.transitions?[]:[...plan.runs,'accounts']};
}
