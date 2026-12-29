import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { isDeepStrictEqual } from 'node:util';
import { grant, selectGecko } from '../core/catalog.ts';
import { hash, pkg } from './sources.mjs';
import { archive } from './review-matrix.mjs';
import { frozen } from './candidate.mjs';
import { firefoxGemini as binding } from './candidate-build.mjs';
import { fingerprint, plan, reviewedBuilds } from './policies.mjs';
import { signatureId } from './build-selection.mjs';
import { capturedSignature } from './gecko-proof.mjs';
import { gaps, geckoInstall } from './trials.mjs';

// Read-only. A discovery capture never adds a rule or authorizes execution.
export function inspectGecko({zip,captures=[],install,review,current,previous}) {
  const version=pkg.version, runtime=fingerprint(binding);
  const browserVersion=install?.browserVersion??captures[0]?.browserVersion;
  const expected={archive:zip,version,browserVersion,fingerprint:runtime};
  const issues=new Set();
  if(!zip)issues.add('missing-archive');
  const observed=new Set();
  for(const capture of captures) {
    const id=capturedSignature(capture,expected);
    if(!id)issues.add('invalid-capture');
    else if(observed.has(id))issues.add('duplicate-capture');
    else observed.add(id);
  }
  const required=binding.signatures.map(signatureId);
  if(!observed.size)issues.add('attended-capture');
  const missing=required.filter(id=>!observed.has(id));
  if(missing.length)issues.add('missing-signature');
  if([...observed].some(id=>!required.includes(id)))issues.add('unreviewed-signature');
  if(!geckoInstall(install,zip,version,review?.builds))issues.add('signed-install');
  if(!current || !previous || current!==install?.installed || previous!==install?.prior)
    issues.add('xpi-files');
  if(!review || review.version!==version || review.archive!==zip ||
      review.fingerprint!==runtime || !isDeepStrictEqual(install,review.install) ||
      !isDeepStrictEqual(captures,review.captures))issues.add('review-identity');
  const target={...binding,review};
  for(const reason of gaps(target))issues.add(reason);
  if(!reviewedBuilds(target))issues.add('build-review');
  if(!issues.size){
    const selected=selectGecko(new Map([[grant(binding.policy),review]]));
    try {
      assert.equal(selected.length,1);
      plan(selected);
    }catch{issues.add('policy-proof')}
  }
  return {version,engine:'firefox',browserVersion:typeof browserVersion==='string' &&
      /^\d+(?:\.\d+){1,4}$/.test(browserVersion)?browserVersion:null,
    archive:zip,fingerprint:runtime,required,missing,observed:[...observed],
    issues:[...issues],status:issues.size?'blocked':'reviewed'};
}

if(import.meta.main){
  const args=process.argv.slice(2);
  const options={captures:[]};
  let candidate=false;
  const read=file=>JSON.parse(readFileSync(file,'utf8'));
  while(args.length){
    const flag=args.shift();
    if(flag==='--candidate'){candidate=true;continue}
    const file=args.shift();
    assert.ok(file,'Missing evidence file');
    if(flag==='--capture')options.captures.push(read(file));
    else if(flag==='--install' && !options.install)options.install=read(file);
    else if(flag==='--current' && !options.current)options.current=hash(readFileSync(file));
    else if(flag==='--previous' && !options.previous)options.previous=hash(readFileSync(file));
    else if(flag==='--dossier' && !options.review){
      const {results,digest}=read(file);
      assert.ok(Array.isArray(results) && results.length===1 && hash(JSON.stringify(results))===digest &&
        results[0].approval===grant(binding.policy) && Array.isArray(results[0].review?.builds),'Invalid Firefox dossier');
      options.review=results[0].review;
    }else throw Error('Unexpected or duplicate evidence option');
  }
  const zip=candidate?frozen('firefox-gemini').meta.archive:archive('firefox');
  const result=inspectGecko({...options,zip});
  console.log(JSON.stringify(result,null,2));
  if(result.status!=='reviewed')process.exitCode=1;
}
