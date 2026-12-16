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
  return out;
}


// A synthetic report cannot authorize a live binding. Keep missing evidence null.
export function report(samples, run) {
  const metric = (r) => ({
    inputs:r.inputs, commits:r.commits, adjusted:r.adjusted,
    failures:r.failures ?? null, mismatches:r.mismatches ?? null,
    cpuMs:Number.isFinite(r.cpuSeconds)? Math.round(r.cpuSeconds*1000):null,
    processBytes:r.osWriteTransferBytes ?? null,
    inputP95Ms:r.inputP95Ms ?? null,
    driftMs:Array.isArray(r.starts)&&r.starts.length===r.inputs&&r.interval>0?
      Math.ceil(r.starts.slice(1).reduce((v,x,i)=>Math.max(v,Math.abs(x-r.starts[i]-r.interval)),0)):null
  });
  const pairs=samples.map(({off,adaptive},id)=>{
    if (!off || !adaptive || off.version!==adaptive.version || off.interval!==adaptive.interval ||
      off.tabs!==adaptive.tabs || off.kib!==adaptive.kib || off.version!==samples[0].off.version)
      throw Error('Unmatched runs');
    return {id,first:Object.keys(samples[id]).indexOf('off')<Object.keys(samples[id]).indexOf('adaptive')?'control':'active',control:metric(off),active:metric(adaptive)};
  });
  const sum=(side,key)=>pairs.reduce((n,p)=>n+p[side][key],0);
  const result={schema:1,...run,version:samples[0]?.off.version,pairs,
    before:sum('control','commits'),after:sum('active','commits'),
    failureDelta: pairs.every(p=>count(p.control.failures)&&count(p.active.failures)) ?
      sum('active','failures')-sum('control','failures'):null};
  const deltas=pairs.map(p=>p.active.cpuMs-p.control.cpuMs).sort((a,b)=>a-b);
  const cpu=sum('control','cpuMs');
  return {...result,cpuMedianDeltaMs:deltas[Math.floor(deltas.length/2)]??null,
    decision:run.execution!=='isolated'||!cpu||pairs.some(p=>[p.control,p.active].some(m=>
      !count(m.driftMs)||m.driftMs>100||!count(m.cpuMs)||!count(m.mismatches)||!count(m.failures)||!count(m.processBytes)))?'incomplete':
      sum('active','cpuMs')>cpu && sum('active','cpuMs')<=cpu*1.02?'repeat':
      paired(result)?'pass':'reject'};
}

export function verifiedCost(row) {
  return row?.schema===1 && row.execution==='isolated' && row.source==='live' &&
    row.decision==='pass' && typeof row.version==='string' && !!row.version &&
    paired(row) && row.pairs.every(({control:a,active:b})=>a.adjusted===0 && a.cpuMs>0 && b.cpuMs>0 &&
      count(a.driftMs) && a.driftMs<=100 && count(b.driftMs) && b.driftMs<=100 &&
      count(a.inputP95Ms) && count(b.inputP95Ms) && b.inputP95Ms<=a.inputP95Ms+10);
}


// Bind all safety and cost rows to one unchanged installed archive.
// Alternating order reduces warm-up bias. A retry needs a fresh complete run.
export function installedTrial(row,review){
  return row?.source==='live' && row.install==='unmodified' &&
    typeof review?.archive==='string' && /^[a-f0-9]{64}$/.test(review.archive) &&
    row.archive===review.archive && row.version===review.version && !!row.version &&
    row.fingerprint===review.fingerprint && !!row.fingerprint &&
    row.idle?.trials>0 && count(row.idle.trials) && row.idle.adjusted===0 &&
    Array.isArray(row.pairs) && row.pairs.length>=5 &&
    row.pairs.every((pair,i)=>pair?.id===i && pair.first===(i%2?'active':'control'));
}
