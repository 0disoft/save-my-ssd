// The opt-in artifact is verified separately and cannot enter release planning.
import {auditRules} from './rule-audit.mjs';
import {previewGroups} from './preview-catalog.mjs';
import {auditManifest} from './manifest.mjs';
import {base,pkg} from './sources.mjs';
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {findPackageJSON} from 'node:module';
import {previewArchive} from './preview-archive.mjs';
import {globSync,readFileSync,writeFileSync} from 'node:fs';
import {join} from 'node:path';


// Prepare the normal module entry first on clean checkouts.
if (spawnSync(process.execPath,['scripts/engine.mjs'],{stdio:'inherit',env:{...process.env,SMS_DRAFT_PREVIEW:'0'}}).status!==0)
  throw Error('Base build failed');
// The compact grant UI only handles the new-chat delay rule.
for (const {items} of previewGroups) for (const {policy} of items) {
  assert.equal(policy.scope,'new-chat');
  assert.equal(policy.action,'delay-draft');
  assert.ok(!policy.experimental);
}
const env={...process.env,SMS_DRAFT_PREVIEW:'1'};
// The review harness exercises single-timer routes which the preview excludes.
// Keep the normal harness even if preview generation fails partway through.
const harness='.generated/review.js';
const normal=readFileSync(harness);
try {
  if(spawnSync(process.execPath,['scripts/engine.mjs'],{env,stdio:'inherit'}).status!==0)
    throw Error('Preview engine build failed');
} finally {
  writeFileSync(harness,normal);
}
if(spawnSync(process.execPath,[process.env.npm_execpath,'exec','--offline','--','wxt','build','-b','chrome'],{env,stdio:'inherit'}).status!==0)
  throw Error('Preview build failed');
const cwd='.output/preview/chrome-mv3';
const files=Object.fromEntries(globSync('**/*',{cwd,withFileTypes:true}).filter(f=>f.isFile()).map(f=>{
  const path=join(f.parentPath,f.name);
  return [path.replaceAll('\\','/').split('chrome-mv3/').at(-1),readFileSync(path)];
}));
if(!files['policies/0.js']||files['policies/1.js']||!JSON.parse(files['manifest.json']).name.includes('Preview'))throw Error('Missing preview adapters');
const manifest=JSON.parse(files['manifest.json']);
assert.equal(manifest.name,'Save My SSD · Draft Preview');
auditManifest({...manifest,name:'Save My SSD'},'chrome',pkg.version);
const total=Object.entries(files).reduce((sum,[path,data])=>sum+(path.endsWith('.js')?data.length:0),0);
const policy=files['policies/0.js'].length;
auditRules(files,previewGroups.flatMap(g=>g.items));
assert.ok(policy<=10500 && total<=79500,'Preview exceeds its independent script budget');
assert.ok(79500-total>=2048,'Preview needs 2048 B of headroom, remaining: '+(79500-total)+' B');
const name=base+'-draft-preview.zip';
const {archive,entries,sha256}=previewArchive(files);
const tools={node:process.version, ...Object.fromEntries(['wxt','rolldown','fflate'].map(name=>
  [name,JSON.parse(readFileSync(findPackageJSON(name,import.meta.url),'utf8')).version]))};
writeFileSync('.output/'+name,archive);
writeFileSync('.output/'+base+'-preview.json',JSON.stringify({name,sha256,total,policy,entries,tools},null,2));
