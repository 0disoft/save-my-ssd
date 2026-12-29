import { findPackageJSON } from 'node:module';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { basename, dirname, join, resolve } from 'node:path';
import { unzipSync } from 'fflate';
import { pairedRoute, geminiCandidate, bindings, grant, geckoCatalog } from '../core/catalog.ts';
import { base, pkg, sources, hash } from './sources.mjs';
import { plan, fingerprint } from './policies.mjs';
import { previewArchive } from './preview-archive.mjs';
import { packageGroups } from './preview-catalog.mjs';
import { auditManifest } from './manifest.mjs';
import {geckoRule} from './gecko-proof.mjs';
import { auditRules } from './rule-audit.mjs';

export const routes = Object.freeze({chatgpt:pairedRoute, gemini:geminiCandidate});
export const firefoxGemini=geckoCatalog.bindings.find(b=>b.factory==='createGeckoGemini');
export function routeFor(site) {
  if(site==='firefox-gemini'){
    assert.ok(firefoxGemini.signatures.length && firefoxGemini.signatures.every(geckoRule),'No reviewed Firefox Gemini rule. Keep diagnostics only.');
    return firefoxGemini;
  }
  assert.ok(Object.hasOwn(routes,site), 'Expected chatgpt or gemini');
  return routes[site];
}
export function privateRoute(site) {
  const cwd = process.cwd();
  assert.ok(/^candidate-[\w-]+$/.test(basename(cwd)) && basename(dirname(cwd)) === '.output'
    && readFileSync('.measurement-only','utf8') === site, 'Isolated candidate directory required');
  return routeFor(site);
}

export function rebuild(site, engine='chrome') {
  const target=site && routeFor(site);
  const browser=target?.policy.browser??engine;
  assert.ok(['chrome','firefox'].includes(browser));
  mkdirSync('.output',{recursive:true});
  const cwd = mkdtempSync(resolve('.output','candidate-'));
  try {
    for (const [name,bytes] of sources()) {
      const file = join(cwd,name);
      mkdirSync(dirname(file),{recursive:true});
      writeFileSync(file,bytes);
    }
    if (site) writeFileSync(join(cwd,'.measurement-only'),site);
    const run = (...args) => execFileSync(process.execPath,args,{
      cwd,windowsHide:true,env:{...process.env,SMS_DRAFT_PREVIEW:'0'},timeout:120000,
    });
    run('scripts/engine.mjs',...(site ? ['--private-candidate',site] : []));
    run(join(dirname(findPackageJSON('wxt',import.meta.url)),'bin/wxt.mjs'),'zip','-b',browser,...(browser==='firefox'?['--mv3']:[]));
    const files = unzipSync(readFileSync(join(cwd,'.output',base+'-'+browser+'.zip')));
    auditManifest(JSON.parse(Buffer.from(files['manifest.json']).toString()),browser,pkg.version);
    const included = packageGroups().filter(g=>g.browser===browser).flatMap(g=>g.items);
    const expected = target ? [...included.filter(b=>b.policy.url!==target.policy.url),target] : included;
    auditRules(files,expected);
    const scripts = Object.entries(files).filter(([name])=>/^policies\/\d+\.js$/.test(name))
      .map(([,bytes])=>Buffer.from(bytes).toString());
    assert.equal(scripts.length,expected.length);
    for (const b of expected) assert.ok(scripts.some(s=>s.includes(grant(b.policy))), 'Candidate grant missing');
    return previewArchive(files);
  } finally {
    rmSync(cwd,{recursive:true,force:true,maxRetries:5});
  }
}

export function approvedRoutes(browser) {
  return plan(bindings).filter(g=>g.browser===browser).flatMap(g=>g.items)
    .filter(b=>[...Object.values(routes),firefoxGemini].some(r=>grant(b.policy)===grant(r.policy)));
}

export function matchApproved(items,bytes,independent) {
  const digest = hash(bytes);
  for (const binding of items) {
    assert.equal(binding.review.version,pkg.version,'Expired review version');
    assert.equal(binding.review.fingerprint,fingerprint(binding),'Changed runtime');
    assert.equal(binding.review.archive,digest,'Approved ZIP differs');
  }
  assert.equal(independent.sha256,digest,'Independent rebuild differs');
}
