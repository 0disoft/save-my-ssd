// Disposable profiles only. Signed files must pass Firefox's own startup checks.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { setTimeout as sleep } from 'node:timers/promises';
import { unzipSync } from 'fflate';
import { openFirefox } from '../tests/firefox.mjs';
import { frozen } from '../scripts/candidate.mjs';
import { base, hash, pkg } from '../scripts/sources.mjs';

const args=process.argv.slice(2);
const candidate=args.at(-1)==='--candidate';
if(candidate)args.pop();
const [mode,previous,current,original,...extra]=args;
assert.ok(!candidate || mode==='--signed','Candidate verification requires signed XPIs');
const signed=mode!=='--zip', rehearsal=mode==='--rehearsal';
assert.ok(!extra.length && previous && (mode==='--zip' && !current && !original ||
  mode==='--signed' && current && !original || rehearsal && current && original),
  'Use --zip previous.zip, --signed previous.xpi current.xpi or --rehearsal old.xpi newer.xpi newer.zip');
const executable=process.env.FIREFOX_BIN || (process.platform==='win32'?
  join(process.env.ProgramFiles,'Mozilla Firefox','firefox.exe'):'/usr/bin/firefox');
const id='save-my-ssd@save-my-ssd.local';
async function artifact(file){
  const bytes=await readFile(file), files=unzipSync(bytes);
  const manifest=JSON.parse(Buffer.from(files['manifest.json']).toString());
  assert.equal(manifest.browser_specific_settings.gecko.id,id);
  assert.match(manifest.version,/^\d+\.\d+\.\d+$/);
  return {file:resolve(file),version:manifest.version,digest:hash(bytes),files,manifest};
}
const zip=await artifact(candidate?frozen('firefox-gemini').file:original??'.output/'+base+'-firefox.zip');
const next=signed?await artifact(current):zip, old=await artifact(previous);
if(!rehearsal)assert.equal(next.version,pkg.version);
assert.ok(old.version.localeCompare(next.version,'en',{numeric:true})<0);
assert.deepEqual(next.manifest,zip.manifest);
const contents=a=>Object.keys(a.files).filter(n=>!n.startsWith('META-INF/')).sort();
assert.deepEqual(contents(next),contents(zip));
for(const name of contents(zip))if(name!=='manifest.json')assert.equal(hash(next.files[name]),hash(zip.files[name]));
const report={engine:'firefox',version:next.version,previous:old.version,archive:zip.digest,
  installed:next.digest,prior:old.digest,signed,rehearsal};
async function wait(test,label){
  for(let i=0;i<120;i++){
    if(await test())return;
    await sleep(100);
  }
  throw Error(label);
}
async function scenario(upgrade){
  const profile=await mkdtemp(join(tmpdir(),'sms-gecko-update-')),uuid=randomUUID();
  let close;
  const start=async (app,upgrade=false)=>openFirefox({
    after:fn=>close=fn,
    diagnostic:message=>{
      report.browserVersion??=message.slice(8);
      assert.equal(report.browserVersion,message.slice(8));
    }
  },true,app.file,executable,signed?{profile,uuid,file:app.file,version:app.version,upgrade}:undefined);
  try{
    let browser=await start(upgrade?old:next);
    const origin=browser.origin;
    const settings='browser.storage.local.get("auto:'+origin+'").then(JSON.stringify)';
    const counts='browser.storage.local.get(null).then(data=>JSON.stringify(Object.entries(data).filter(([k])=>k.startsWith("v1:daily:"))))';
    const permission='browser.permissions.contains({origins:["http://127.0.0.1/*"]})';
    assert.equal(await browser.run('browser.runtime.getManifest().version'),upgrade?old.version:next.version);
    assert.equal(await browser.run(permission),true);
    assert.equal(await browser.setMode('diagnose'),true);
    const before=await browser.run(settings);
    assert.match(before,/diagnose/);
    await wait(()=>browser.run("!!document.querySelector('#enabled')"),'statistics switch missing');
    await browser.run("document.querySelector('#enabled').click();true");
    await wait(()=>browser.run("browser.storage.local.get('v1:consent').then(x=>!!x['v1:consent'])"),'statistics disabled');
    const {context}=await browser.send('browsingContext.create',{type:'tab'});
    await browser.navigate(context,origin+'/sample');
    await wait(()=>browser.evaluate(context,'!!window[Symbol.for("save-my-ssd.observer.v7")]'),'monitor missing');
    await browser.evaluate(context,"localStorage.setItem('sample','abc');true");
    await browser.navigate(context,'about:blank');
    await wait(async()=>JSON.parse(await browser.run(counts)).some(([,r])=>
      r.calls===1 && r.sessions===1 && !r.partial && !Object.keys(r.open).length),'statistics not finalized');
    const saved=await browser.run(counts);
    if(upgrade){
      if(signed){
        await close();
        close=undefined;
        browser=await start(next,true);
      }else{
        await browser.navigate(browser.page,'about:blank');
        const addon=await browser.send('webExtension.install',{extensionData:{type:'path',path:next.file}});
        assert.equal(addon.extension,id);
        await browser.navigate(browser.page,browser.options);
      }
      assert.equal(await browser.run('browser.runtime.getManifest().version'),next.version);
      assert.equal(await browser.run(permission),true);
      assert.equal(await browser.run(settings),before);
      assert.deepEqual(JSON.parse(await browser.run(counts)),JSON.parse(saved));
    }
    const registered='browser.scripting.getRegisteredContentScripts().then(rows=>rows.length)';
    await wait(async()=>await browser.run(registered)===1,'missing registration');
    assert.equal(await browser.run('browser.runtime.sendMessage('+JSON.stringify({type:'set-mode',origin,mode:'off'})+')'),true);
    await wait(async()=>!(await browser.run(permission)) && await browser.run(registered)===0,'permission or registration persisted');
    assert.equal(await browser.run(settings),'{}');
    assert.deepEqual(JSON.parse(await browser.run(counts)),JSON.parse(saved));
    return {permission:true,statistics:true,revoke:true};
  }finally{
    try{await close?.()}finally{await rm(profile,{recursive:true,force:true,maxRetries:12})}
  }
}
const output='.output/'+base+'-gecko-'+mode.slice(2)+(candidate?'-candidate':'')+'.json';
await rm(output,{force:true});
report.fresh=await scenario(false);
report.upgrade=await scenario(true);
for(const a of [old,next,zip])assert.equal(hash(await readFile(a.file)),a.digest);
await writeFile(output,JSON.stringify(report,null,2)+'\n');
console.log(output,report.browserVersion,old.version,next.version);
