import { geckoEvidence } from './gecko-proof.mjs';
import { pkg } from './sources.mjs';

// Anonymous paired counts only. The review digest covers the entire array.
const count = n => Number.isSafeInteger(n) && n >= 0;
export function paired(row) {
  const pairs = row?.pairs;
  if (!Array.isArray(pairs) || pairs.length < 5 || pairs.length > 1000) return false;
  let before=0, after=0, wins=0, cpu=0, written=0;
  const ids = new Set();
  for (const pair of pairs) {
    if (!pair || !count(pair.id) || ids.has(pair.id)) return false;
    ids.add(pair.id);
    const {control:a,active:b}=pair;
    for (const sample of [a,b]) {
      if (!sample || !['inputs','commits','failures','cpuMs','processBytes','mismatches'].every(k=>count(sample[k])) ||
        !sample.inputs || !sample.commits || !sample.processBytes || sample.mismatches || sample.failures) return false;
    }
    if (a.inputs!==b.inputs || !count(b.adjusted) || !b.adjusted || b.adjusted>b.inputs*(row.lanes===2?2:1)) return false;
    before+=a.commits;
    after+=b.commits;
    if (b.commits*5<=a.commits*4) wins++;
    cpu+=b.cpuMs-a.cpuMs;
    written+=b.processBytes-a.processBytes;
  }
  return before===row.before && after===row.after && row.failureDelta===0 &&
    wins*5>=pairs.length*4 && cpu<=0 && written<0;
}
// Each transition must have exercised a real pending adjustment, with
// matching fresh and delayed reads. Restored partial summaries do not count.
export function geckoTransitions(row,contract){
  const clean=sample=>count(sample?.trials) && sample.trials>0 && sample.mismatches===0 &&
    sample.pending===0 && sample.limited===0 && sample.failures===0 &&
    sample.firstMatches===sample.trials && sample.lateMatches===sample.trials &&
    count(sample.minLateDelayMs) && sample.minLateDelayMs>=3000;
  const adjusted=sample=>clean(sample) && sample.adjustedTrials===sample.trials;
  return row?.engine==='firefox' && row.source==='live' && row.install==='unmodified' &&
    row.completion===contract.completion && !!row.browserVersion && row.unsupportedAdjustments===0 &&
    row.loggedIn===true && count(row.accounts) && row.accounts>=2 && row.sendConsent===true &&
    ['background','reload','back','close'].every(key=>adjusted(row[key]) &&
      row[key].restored===row[key].trials) &&
    ['restore','send','account','tabs','conversation','ime','paste','offline'].every(key=>clean(row[key])) &&
    (contract.storage==='indexedDB'
      ? contract.completion==='transaction' && row.close.transactionCompletes===row.close.trials &&
        row.close.reopenedMatches===row.close.trials && row.close.aborts===0
      : contract.storage==='localStorage' && contract.completion==='return' &&
        ['syncRead','delete','clear'].every(key=>adjusted(row[key])));
}

const browserVersion=value=>typeof value==='string' && /^\d+(?:\.\d+){1,4}$/.test(value);

export function geckoInstall(report,archive,version,builds=[]){
  const digest=s=>typeof s==='string' && /^[a-f0-9]{64}$/.test(s);
  return report?.engine==='firefox' && report.signed===true && report.rehearsal===false &&
    browserVersion(report.browserVersion) &&
    Array.isArray(builds) && builds.every(row=>row?.browserVersion===report.browserVersion) &&
    report.version===version && report.archive===archive && digest(archive) &&
    digest(report.installed) && digest(report.prior) && report.installed!==archive &&
    report.prior!==archive && report.prior!==report.installed && typeof report.previous==='string' &&
    /^\d+\.\d+\.\d+$/.test(report.previous) && report.previous.localeCompare(version,'en',{numeric:true})<0 &&
    ['fresh','upgrade'].every(name=>['permission','statistics','revoke'].every(k=>report[name]?.[k]===true));
}

export function gaps(binding) {
  const live=binding.signatures.filter(s=>!s.assetBase?.includes('/test-fixture/'));
  const out=[];
  if (!live.length) out.push('no-live-build');
  if (live.length!==binding.signatures.length) out.push('fixture-signature');
  const rows=binding.review?.builds;
  if (!Array.isArray(rows) || !rows.length) out.push('no-account-trials');
  else {
    if(!rows.every(verifiedCost))out.push('paired-cost');
    if(!rows.every(r=>installedTrial(r,binding.review)))out.push('installed-provenance');
  }
  if(binding.policy?.browser==='firefox' && (!Array.isArray(rows)||!rows.length ||
     !rows.every(r=>geckoTransitions(r,binding.contract))))out.push('gecko-transitions');
  if(binding.factory==='createGeckoGemini' || binding.factory==='createGeckoChat'){
    const review=binding.review;
    if(!geckoInstall(review?.install,review?.archive,pkg.version,rows))out.push('signed-install');
    if(binding.factory==='createGeckoGemini' && !geckoEvidence(binding))out.push('firefox-capture');
  }
  // v1.103 reproduced a lost pending write under IndexedDB contention.
  // A later green run cannot clear this incident automatically.
  if(binding.factory==='createGeckoChat')out.push('gecko-close-unresolved');
  const strategy=binding.contract?.strategy;
  if(strategy==='debounce'||strategy==='paired-throttle'){
    const checks=Array.isArray(rows)&&rows.length?rows:[null];
    for(const issue of new Set(checks.flatMap(r=>cadenceGaps(r,binding.review,binding.contract.nativeDelayMs,strategy))))
      out.push(issue);
  }
  if(['paired-throttle','debounce'].includes(strategy) && binding.policy?.channel==='stable' &&
    (!Array.isArray(rows) || !releaseReadiness(binding.review,binding.contract.nativeDelayMs,strategy,binding.policy.browser)))
    out.push(strategy==='debounce'?'gemini-release':'paired-release');
  return out;
}


// Record the requested gaps and the actual input starts. A rapid native
// debounce can already make one save. That is a separate safety observation.
export function cadence(interval, inputs) {
  if (!count(inputs) || inputs<2 || inputs>10000) throw Error('Invalid input count');
  const gaps=Array.isArray(interval)?Array.from(interval):Array(inputs-1).fill(interval);
  if(gaps.length!==inputs-1 || gaps.some(ms=>!count(ms)||ms<1||ms>60000))
    throw Error('Invalid cadence');
  return gaps;
}

function drift(starts,gaps) {
  if(!Array.isArray(starts)||starts.length!==gaps.length+1 || !count(starts[0]))return null;
  let worst=0;
  for(let i=0;i<gaps.length;i++){
    const actual=starts[i+1]-starts[i];
    if(!count(starts[i+1]) || actual<=0)return null;
    worst=Math.max(worst,Math.abs(actual-gaps[i]));
  }
  return worst;
}
function metric(r,gaps) {
  return {
    inputs:r.inputs,commits:r.commits,adjusted:r.adjusted,
    ...(r.callers===undefined?{}:{callers:r.callers,drained:r.drained}),
    ...(r.firstTimers===undefined?{}:{firstTimers:r.firstTimers,lateTimers:r.lateTimers,
      firstObserved:r.firstObserved,lateObserved:r.lateObserved,
      firstFinal:r.firstFinal,lateFinal:r.lateFinal}),
    ...(r.promptBytes===undefined?{}:{promptBytes:r.promptBytes}),
    failures:r.failures??null,mismatches:r.mismatches??null,
    cpuMs:Number.isFinite(r.cpuSeconds)?Math.round(r.cpuSeconds*1000):null,
    processBytes:r.osWriteTransferBytes??null,profileGrowth:r.profileGrowth??null,
    inputP95Ms:r.inputP95Ms??null,starts:Array.isArray(r.starts)?r.starts.slice():null,driftMs:drift(r.starts,gaps),
    firstMatch:r.firstMatch===true,lateMatch:r.lateMatch===true,
    firstCommits:r.firstCommits??null,lateCommits:r.lateCommits??null,
    pending:r.pending??null,lateDelayMs:r.lateDelayMs??null,
    startedAt:r.startedAt??null
  };
}

function ordered({control:a,active:b}) {
  if(!count(a?.startedAt)||!count(b?.startedAt)||a.startedAt===b.startedAt)return null;
  return a.startedAt<b.startedAt?'control':'active';
}
function complete(p) {
  const {control:a,active:b}=p;
  return !!p.first && p.first===ordered(p) && a.inputs===b.inputs && a.adjusted===0 &&
    [a,b].every(s=>count(s.commits)&&s.commits>0&&count(s.adjusted)&&count(s.failures)&&
      count(s.mismatches)&&count(s.cpuMs)&&s.cpuMs>0&&count(s.processBytes)&&s.processBytes>0&&
      count(s.profileGrowth)&&count(s.inputP95Ms)&&count(s.driftMs)&&s.driftMs<=100);
}

function classify(pair) {
  const {control:a,active:b}=pair;
  if([a,b].some(s=>s.failures>0||s.mismatches>0))return 'unsafe';
  if(!complete(pair))return 'incomplete';
  if(b.inputP95Ms>a.inputP95Ms+10)
    return 'unsafe';
  if(!b.adjusted)return a.commits===1 && b.commits===1?'native-sufficient':'no-adjustment';
  return 'adjusted';
}

export function report(samples, run) {
  if(!Array.isArray(samples)||!samples.length)throw Error('Missing pairs');
  const baseline=samples[0].off;
  const pairs=samples.map(({off,adaptive},id)=>{
    if(!off||!adaptive||off.version!==adaptive.version||off.version!==baseline.version||
        off.tabs!==adaptive.tabs||off.kib!==adaptive.kib||off.inputs!==adaptive.inputs||
        off.tabs!==baseline.tabs||off.kib!==baseline.kib)throw Error('Unmatched runs');
    const gaps=cadence(off.interval,off.inputs);
    if(cadence(adaptive.interval,adaptive.inputs).some((v,i)=>v!==gaps[i]))throw Error('Unmatched cadence');
    const pair={id,gaps,control:metric(off,gaps),active:metric(adaptive,gaps)};
    pair.first=ordered(pair);
    return {...pair,outcome:classify(pair)};
  });
  const sum=(side,key)=>pairs.reduce((n,p)=>n+p[side][key],0);
  const result={...run,schema:2,version:run.version??baseline.version,browserVersion:baseline.version,pairs,
    before:sum('control','commits'),after:sum('active','commits'),
    failureDelta:pairs.every(p=>count(p.control.failures)&&count(p.active.failures))?
      sum('active','failures')-sum('control','failures'):null};
  const deltas=pairs.map(p=>p.active.cpuMs-p.control.cpuMs).sort((a,b)=>a-b);
  const cpu=sum('control','cpuMs');
  const nativeTrials=pairs.filter(p=>p.outcome==='native-sufficient').length;
  const decision=pairs.some(p=>p.outcome==='unsafe')?'reject':
    pairs.some(p=>p.outcome==='incomplete')?'incomplete':
    nativeTrials===pairs.length?'native-sufficient':
    run.execution!=='isolated'?'incomplete':
    pairs.some(p=>p.outcome!=='adjusted')?'reject':
    sum('active','cpuMs')>cpu && sum('active','cpuMs')<=cpu*1.02?'repeat':
    paired(result)?'pass':'reject';
  return {...result,nativeTrials,decision,...(decision==='native-sufficient'?{savingsPercent:0}:{}),
    cpuMedianDeltaMs:pairs.every(p=>count(p.control.cpuMs)&&count(p.active.cpuMs))?deltas[Math.floor(deltas.length/2)]:null};
}

function validTiming(pair) {
  try {
    const gaps=cadence(pair.gaps,pair.control.inputs);
    return Array.isArray(pair.gaps) && [pair.control,pair.active].every(s=>drift(s.starts,gaps)===s.driftMs);
  } catch { return false; }
}
export function verifiedCost(row) {
  return row?.schema===2 && row.execution==='isolated' && row.source==='live' &&
    row.decision==='pass' && typeof row.version==='string' && !!row.version &&
    paired(row) && row.pairs.every(p=>validTiming(p)&&classify(p)==='adjusted');
}

// A smoke test or a modified fixture cannot qualify a live build.
export function installedTrial(row,review){
  return row?.schema===2 && row.source==='live' && row.install==='unmodified' &&
    typeof review?.archive==='string' && /^[a-f0-9]{64}$/.test(review.archive) &&
    row.archive===review.archive && row.version===review.version && !!row.version &&
    row.fingerprint===review.fingerprint && !!row.fingerprint &&
    row.lifecycle?.archive===row.archive && row.lifecycle.source==='live' &&
    row.lifecycle.fingerprint===row.fingerprint && row.lifecycle.version===row.version &&
    ['consent','activation','revoke','restore'].every(k=>row.lifecycle[k]===true) &&
    row.idle?.trials>0 && count(row.idle.trials) && row.idle.adjusted===0 &&
    Array.isArray(row.pairs) && row.pairs.length>=5 &&
    row.pairs.every((p,i)=>p?.id===i && p.first===ordered(p) &&
      p.first===(i%2?'active':'control') && (!i || Math.min(p.control.startedAt,p.active.startedAt)>
        Math.max(row.pairs[i-1].control.startedAt,row.pairs[i-1].active.startedAt)));
}

// Preserve the v1.67 developer API.
export function debounceGaps(row,review,delay){
  return cadenceGaps(row,review,delay,'debounce');
}

// Never pool fast edits and mixed pauses. For paired timers a completed
// transaction can arrive even after a matching first read. Reconcile the
// later count and require the second sample to have drained both lanes.
export function cadenceGaps(row,review,delay,strategy){
  const throttle=strategy==='paired-throttle';
  const missing=[];
  const rapid=row?.rapid;
  const sameBuild=sample=>!!sample && /^[a-f0-9]{64}$/.test(row.signature) && /^[a-f0-9]{64}$/.test(row.build) &&
    sample.build===row.build && sample.signature===row.signature &&
    sample.lifecycle?.build===row.build && installedTrial(sample,review);
  const checked=(sample,accept)=>sameBuild(sample) && sample.pairs.every(p=>
    validTiming(p) && [p.control,p.active].every(s=>
      Array.isArray(s.starts) && count(s.driftMs) && s.inputs===p.gaps.length+1 &&
      s.firstMatch===true && s.lateMatch===true &&
      (!throttle || (sample.lanes===2 && count(s.firstCommits) && s.firstCommits>0 &&
        s.firstCommits<=s.lateCommits && s.lateCommits===s.commits &&
        count(s.lateDelayMs) && s.lateDelayMs>=3000 && s.pending===0)) &&
      accept(s.starts.slice(1).map((t,i)=>t-s.starts[i]))));
  if(!verifiedCost(row)||!checked(row,ms=>ms.some(n=>n<delay)&&ms.some(n=>n>delay)))
    missing.push('mixed-saves');
  if(throttle){
    if(!verifiedCost(rapid)||rapid.after*5>rapid.before*4||!rapid.browserVersion||rapid.browserVersion!==row.browserVersion||
      !checked(rapid,ms=>ms.every(n=>n<delay)))missing.push('rapid-saves');
  }else if(rapid?.decision!=='native-sufficient'||rapid.execution!=='isolated'||
    !rapid.browserVersion||rapid.browserVersion!==row.browserVersion||!checked(rapid,ms=>ms.every(n=>n<delay))||
    rapid.failureDelta!==0 || rapid.nativeTrials!==rapid.pairs.length ||
    rapid.before!==rapid.pairs.length || rapid.after!==rapid.pairs.length ||
    rapid.savingsPercent!==0 ||
    rapid.pairs.reduce((delta,p)=>delta+p.active.cpuMs-p.control.cpuMs,0)>0 ||
    !rapid.pairs.every(p=>p.outcome==='native-sufficient' && classify(p)==='native-sufficient'))
    missing.push('rapid-native');
  return missing;
}

// One UTF-8 prompt per completed target transaction or successful synchronous save.
// Never substitute write counts, serialized database size or OS transfers.
export function promptTotals(row){
  if(!Array.isArray(row?.pairs)||!row.pairs.length)return null;
  let before=0,after=0;
  for(const p of row.pairs){
    const a=p?.control?.promptBytes,b=p?.active?.promptBytes;
    if(!count(a)||!count(b)||!a||!b)return null;
    before+=a;
    after+=b;
  }
  if(!count(before*10)||!count(after*10))return null;
  return {before,after,targetMet:after*10<=before*3};
}

export const transitions = ['ime','paste','delete','offline','tabs','conversation','account','send','close','reload'];

export function transitionProof(t, row, route, channel='stable') {
  const required=channel==='stable' && route==='https://gemini.google.com/app'
    ? [...transitions,'syncRead'] : transitions;
  return !!t && t.schema===1 && t.route===route && t.engine==='chrome' && t.scope==='new-chat' &&
    t.source==='live' && t.install==='unmodified' && t.accounts===2 && t.sendConsent===true &&
    t.unsupportedAdjustments===0 && t.idle?.adjusted===0 && count(t.idle.trials) && t.idle.trials>=2 &&
    ['engine','scope','archive','version','fingerprint','signature','build','browserVersion'].every(k=>
      !!row[k] && t[k]===row[k]) &&
    ['consent','activation','revoke','restore'].every(k=>t.lifecycle?.[k]===true) &&
    required.every(k=>t[k]?.trials===1 && t[k].mismatches===0 && t[k].pending===0 &&
      t[k].firstMatch===true && t[k].lateMatch===true && count(t[k].lateDelayMs) &&
      t[k].lateDelayMs>=3000 && count(t[k].adjusted) && t[k].adjusted>0);
}

// Both caller stacks must be idle on both reads. Count completed transactions
// for the final edit separately, without assigning asynchronous writes by order.
export function drainedPair(row) {
  const idle=timers=>Array.isArray(timers) && timers.length===2 && timers[0]===0 && timers[1]===0;
  return Array.isArray(row?.pairs) && row.pairs.length>=5 && row.pairs.every(p=>
    p.active?.firstObserved===p.active?.commits && p.active?.lateObserved===p.active?.commits &&
    [p.control,p.active].every(s=>s?.callers===3 && s.drained===true && count(s.lateDelayMs) && s.lateDelayMs>=5000 &&
      idle(s.firstTimers) && idle(s.lateTimers) && count(s.firstFinal) && s.firstFinal>=2 &&
      s.firstFinal===s.lateFinal && s.firstFinal<=s.commits && s.pending===0 &&
      s.firstCommits===s.lateCommits && s.lateCommits===s.commits));
}

export function drainedRapid(row) {
  return drainedPair(row) && count(row.before) && count(row.after) && row.after>0 &&
    row.after*5<=row.before*4;
}

export function pairedReadiness(review,delay){
  return releaseReadiness(review,delay,'paired-throttle');
}

export function releaseReadiness(review,delay,strategy,engine='chrome',channel='stable'){
  const lanes=strategy==='debounce'?1:2;
  const ids=new Set();
  return !!review?.builds?.length && review.builds.every(row=>{
    if(!browserVersion(row?.browserVersion) || row.browserVersion!==review.builds[0]?.browserVersion)return false;
    if(!row || !verifiedCost(row) || !installedTrial(row,review))return false;
    const normal=row.normal;
    const route=lanes===2?'https://chatgpt.com/':'https://gemini.google.com/app';
    if(row.engine!==engine || !['chrome','firefox'].includes(engine))return false;
    if(engine==='firefox'){
      if(strategy!=='debounce' || row.route!==route || row.scope!=='new-chat' ||
        !geckoTransitions(row,{storage:'localStorage',completion:'return'}))return false;
    }else if(!transitionProof(row.transitions,row,route,channel) || (lanes===2 &&
      (!drainedRapid(row.rapid) || !drainedPair(normal) || !drainedPair(row))))return false;
    if(!promptTotals(row)?.targetMet || !verifiedCost(normal) || !installedTrial(normal,review) ||
      normal.browserVersion!==row.browserVersion || normal.lifecycle.build!==row.build ||
      cadenceGaps(row,review,delay,strategy).length)return false;
    return [row,normal,row.rapid].every(r=>r.lanes===lanes && r.engine===row.engine &&
      r.scope===row.scope && r.signature===row.signature && r.build===row.build &&
      r.pairs.every(p=>[p.control,p.active].every(s=>{
        if(ids.has(s.startedAt))return false;
        ids.add(s.startedAt);
        return s.pending===0 && s.firstMatch===true && s.lateMatch===true &&
          count(s.firstCommits) && s.firstCommits>0 && s.firstCommits<=s.commits &&
          s.lateCommits===s.commits && count(s.lateDelayMs) && s.lateDelayMs>=3000 &&
          (lanes!==1 || s.firstCommits===s.lateCommits) &&
          (r!==normal || s.starts.slice(1).every((t,i)=>t-s.starts[i]>delay));
      })));
  });
}
