import { isDeepStrictEqual } from 'node:util';
import assert from 'node:assert/strict';
import { mkdirSync, readFileSync, writeFileSync, existsSync } from 'node:fs';
import { grant, previewCatalog } from '../core/catalog.ts';
import { routeFor, rebuild } from './candidate-build.mjs';
import { base, hash, pkg } from './sources.mjs';
import { buildId, signatureId } from './build-selection.mjs';
import { fingerprintFiles, fingerprint, plan, reviewedBuilds } from './policies.mjs';
import { installedPlan, indexEvidence, cadences, copyRun } from './evidence.mjs';
import { releaseReadiness, transitionProof, transitions, gaps } from './trials.mjs';
import { archive, evidenceTable } from './review-matrix.mjs';

function identity(binding, digest) {
  return { version:pkg.version, archive:digest, fingerprint:fingerprint(binding),
    approval:grant(binding.policy), signatures:binding.signatures.map(signatureId) };
}

// Never overwrite a measured file. A new runtime or package gets a new directory.
export function frozen(site, create=false) {
  const binding=routeFor(site);
  const built=rebuild(site);
  const meta=identity(binding,built.sha256);
  const dir='.output/private/'+base+'/'+site+'/'+hash(JSON.stringify(meta));
  const file=dir+'/candidate.zip';
  if (create && !existsSync(file)) {
    mkdirSync(dir,{recursive:true});
    writeFileSync(file,built.archive,{flag:'wx'});
  }
  assert.ok(existsSync(file),'No matching frozen ZIP. Run npm run freeze:candidate -- '+site);
  const bytes=readFileSync(file);
  assert.equal(hash(bytes),built.sha256,'Frozen ZIP differs from isolated rebuild');
  return {bytes,file,meta};
}

export function candidateResult(site,data) {
  const binding=routeFor(site);
  assert.ok(Array.isArray(data?.results) && data.results.length===1 &&
    data.digest===hash(JSON.stringify(data.results)), 'Candidate measurement digest mismatch');
  const [result]=data.results;
  assert.ok(result?.approval===grant(binding.policy),'Expected a fresh candidate grant');
  assert.ok(cadences.some(name=>result[name]) && cadences.every(name=>!result[name] ||
    result[name].source==='live' && result[name].install==='unmodified'),'Live candidate measurements required');
  return result;
}

const anchor=r=>r.mixed??r.normal??r.rapid;
const browser=r=>/^\d+(?:\.\d+){1,4}$/.test(r) && typeof r==='string' ? r : null;

// Only validated numeric measurements and known provenance fields survive export.
function draftBuild({normal,rapid,transitions:t,...mixed}) {
  const pick=(row,keys)=>Object.fromEntries(keys.map(k=>[k,row[k]]));
  const trial=copyRun(mixed);
  const clean={
    ...trial, normal:copyRun(normal), rapid:copyRun(rapid),
    transitions:{
      ...pick(t,['archive','version','fingerprint','build','source','route','engine','scope',
        'signature','browserVersion','schema','install','accounts','sendConsent','unsupportedAdjustments']),
      idle:pick(t.idle,['trials','adjusted']),
      lifecycle:pick(t.lifecycle,['consent','activation','revoke','restore']),
      ...Object.fromEntries((t.route==='https://gemini.google.com/app'?[...transitions,'syncRead']:transitions).map(k=>[k,pick(t[k],['trials','mismatches','pending',
        'firstMatch','lateMatch','lateDelayMs','adjusted'])])),
    },
  };
  const allowed=new Set([trial.archive,trial.version,trial.fingerprint,trial.build,trial.signature,
    trial.browserVersion,t.route,'live','chrome','new-chat','isolated','unmodified','pass',
    'native-sufficient','adjusted','control','active']);
  return JSON.parse(JSON.stringify(clean,(_,v)=>{
    if (typeof v==='string') assert.ok(allowed.has(v),'Unexpected non-metric field');
    return v;
  }));
}

export function handoff(site,previewZip,zip,previews=[],measurements=[],review) {
  const binding=routeFor(site);
  const preview=previewCatalog.bindings.find(b=>b.policy.url===binding.policy.url);
  assert.notEqual(previewZip,zip,'Distinct archives required');
  const pre=identity(preview,previewZip), candidate=identity(binding,zip);
  const rows=evidenceTable({'draft-preview':previewZip},new Map([[pre.approval,previews]]))
    .filter(r=>r.policy===preview.policy.id);
  const ready=rows.length===pre.signatures.length && previews.length===rows.length &&
    rows.every(r=>r.allSignaturesReady && previews.filter(p=>anchor(p)?.signature===r.signature).length===1);
  const groups=new Map();
  for (const result of measurements) {
    const sig=anchor(result)?.signature;
    assert.ok(candidate.signatures.includes(sig),'Unrecognized candidate signature');
    assert.ok(!groups.has(sig),'Duplicate candidate signature');
    groups.set(sig,result);
  }
  const builds=[], seen=new Map(), repeated=new Set();
  if (ready) for (const preview of previews) for (const name of cadences)
    for (const pair of preview[name].pairs) for (const sample of [pair.control,pair.active])
      seen.set(sample.startedAt,null);
  const targets=candidate.signatures.map(signature=>{
    const result=groups.get(signature);
    const version=browser(anchor(result??{})?.browserVersion);
    const task=installedPlan(binding,result,zip,signature,version);
    const reasons=[...(task.expired??[]),...(task.blocked??[])];
    if (result && !version) reasons.push('browser-version');
    const transitions=!!result?.mixed && transitionProof(result.transitions,result.mixed,binding.policy.url);
    if (!task.runs.length && !reasons.length && transitions) {
      const {mixed,normal,rapid,transitions}=result;
      builds.push({...mixed,normal,rapid,transitions});
      for (const name of cadences) for (const pair of result[name].pairs)
        for (const {startedAt} of [pair.control,pair.active]) {
          if (seen.has(startedAt)) {
            repeated.add(signature);
            repeated.add(seen.get(startedAt));
          }
          seen.set(startedAt,signature);
        }
    }
    return {signature,build:buildId(candidate.fingerprint,signature),browserVersion:version,
      transitions,reasons,next:task.runs,
      evidence:result && transitions && !task.runs.length && !reasons.length ? hash(JSON.stringify(result)) : null};
  });
  const versions=new Set(builds.map(r=>r.browserVersion));
  const previewVersion=ready ? anchor(previews[0]).browserVersion : null;
  const versionMismatch=ready && targets.some(t=>t.browserVersion && t.browserVersion!==previewVersion);
  for (const row of targets) {
    if (repeated.has(row.signature)) row.reasons.push('reused-sample');
    if (row.browserVersion && (previewVersion ? row.browserVersion!==previewVersion : versions.size>1))
      row.reasons.push('browser-version-mismatch');
    if (row.reasons.length) row.next=[...cadences,'accounts'];
  }
  const measured=!versionMismatch && !repeated.size && builds.length===targets.length &&
    releaseReadiness({...candidate,builds},binding.contract.nativeDelayMs,binding.contract.strategy);
  if (!measured && targets.every(t=>!t.next.length)) for (const t of targets) {
    t.reasons.push('cross-build-proof');
    t.next=[...cadences,'accounts'];
  }
  const issues=[];
  const draft=ready && measured ? {approval:candidate.approval,review:{
    version:pkg.version,archive:zip,fingerprint:candidate.fingerprint,builds:builds.map(draftBuild),
  }} : null;
  if (!ready) issues.push('preview-incomplete');
  if (versionMismatch) issues.push('browser-version-mismatch');
  if (!measured) issues.push('candidate-incomplete');
  const target={...binding,review};
  if (!review || !reviewedBuilds(target)) issues.push('build-review');
  if (review && (review.archive!==zip || review.version!==pkg.version ||
      review.fingerprint!==candidate.fingerprint)) issues.push('review-identity');
  if (review && draft && !draft.review.builds.every(build=>{
    const approved=review.builds?.find(row=>row.signature===build.signature);
    return approved && Object.keys(build).every(k=>isDeepStrictEqual(approved[k],build[k]));
  })) issues.push('review-measurements');
  issues.push(...gaps(target));
  try { plan([target]); } catch { issues.push('policy-proof'); }
  const files=fingerprintFiles(binding), prior=fingerprintFiles(preview);
  return {site,preview:{...pre,allSignaturesReady:ready,targets:rows.map(row=>({
    signature:row.signature,build:row.build,state:row.promotion,reasons:row.reasons,next:row.next,
    browserVersion:browser(anchor(previews.find(p=>anchor(p)?.signature===row.signature)??{})?.browserVersion),
    transitions:row.promotion==='awaiting-review',
  }))},candidate:{...candidate,measured,targets},
    files:{added:files.filter(f=>!prior.includes(f)),removed:prior.filter(f=>!files.includes(f))},
    draft,previewRemeasure:rows.filter(r=>r.next.length).map(({signature,reasons,next})=>({signature,reasons,next})),
    remeasure:targets.filter(t=>t.next.length),issues:[...new Set(issues)],
    state:issues.length ? measured && ready ? 'awaiting-review' : 'blocked' : 'reviewed'};
}

if (import.meta.main) {
  const [command,site,...args]=process.argv.slice(2);
  assert.ok(command==='freeze' || command==='review');
  assert.ok(command==='freeze' || site!=='firefox-gemini','Use review:gecko-gemini for Firefox');
  const {file,meta}=frozen(site,command==='freeze');
  if (command==='freeze') {
    assert.equal(args.length,0);
    console.log(JSON.stringify({file,...meta},null,2));
  } else {
    const previews=[],measurements=[];
    let review,output;
    while (args.length) {
      const [flag,path]=args.splice(0,2);
      if (flag==='--draft') {
        assert.ok(path && !output,'Expected a single draft path');
        output=path;
        continue;
      }
      assert.ok(path && ['--preview','--candidate','--dossier'].includes(flag));
      const data=JSON.parse(readFileSync(path,'utf8'));
      if (flag==='--candidate') measurements.push(candidateResult(site,data));
      else if (flag==='--preview') {
        const rows=indexEvidence(data,previewCatalog.bindings);
        const result=rows.get(grant(previewCatalog.bindings.find(b=>b.policy.url===routeFor(site).policy.url).policy));
        assert.ok(result && !previews.some(r=>anchor(r)?.signature===anchor(result)?.signature),'Wrong or duplicate preview');
        previews.push(result);
      } else {
        assert.ok(!review && data.results?.length===1 && data.results[0].approval===meta.approval &&
          hash(JSON.stringify(data.results))===data.digest && Array.isArray(data.results[0].review?.builds),'Invalid dossier');
        review=data.results[0].review;
      }
    }
    const result=handoff(site,archive('draft-preview'),meta.archive,previews,measurements,review);
    const {draft,...summary}=result;
    if (output && draft) {
      const results=[draft];
      writeFileSync(output,JSON.stringify({results,digest:hash(JSON.stringify(results))},null,2)+'\n',{flag:'wx'});
    }
    console.log(JSON.stringify({...summary,draftAvailable:!!draft},null,2));
    if (result.state!=='reviewed') process.exitCode=1;
  }
}
