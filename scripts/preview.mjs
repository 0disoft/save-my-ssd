// The opt-in artifact is verified separately and cannot enter release planning.
import {signatures} from '../adapters/chatgpt.ts';
import {auditManifest} from './manifest.mjs';
import {base,hash,pkg} from './sources.mjs';
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {zipSync} from 'fflate';
import {globSync,readFileSync,writeFileSync} from 'node:fs';
import {join} from 'node:path';


// Prepare the normal module entry first on clean checkouts.
if (spawnSync(process.execPath,['scripts/engine.mjs'],{stdio:'inherit',env:{...process.env,SMS_DRAFT_PREVIEW:'0'}}).status!==0)
  throw Error('Base build failed');
const env={...process.env,SMS_DRAFT_PREVIEW:'1'};
for(const args of [['scripts/engine.mjs'],[process.env.npm_execpath,'exec','--offline','--','wxt','build','-b','chrome']]){
  const r=spawnSync(process.execPath,args,{env,stdio:'inherit'});
  if(r.status!==0)throw Error('Preview build failed');
}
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
for(const rule of signatures)
  assert.ok(!files['policies/0.js'].includes(rule.scheduler.slice(rule.assetBase.length)), 'Legacy scheduler in preview');
assert.ok(policy<=10500 && total<=79500,'Preview exceeds its independent script budget');
const name=base+'-draft-preview.zip';
const archive=zipSync(files);
writeFileSync('.output/'+name,archive);
writeFileSync('.output/'+base+'-preview.json',JSON.stringify({name,sha256:hash(archive),total,policy},null,2));
