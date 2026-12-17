// Only intercepted origins in disposable Chromium profiles. The interactive
// path deliberately leaves host consent to the browser's own permission UI.
import assert from 'node:assert/strict';
import {mkdtemp,rm,readFile,writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {base} from '../scripts/sources.mjs';
import {fingerprint} from '../scripts/policies.mjs';
import {previewGroups} from '../scripts/preview-catalog.mjs';
import {openPopup} from '../tests/chromium.mjs';
import {setupDraftFixture} from '../tests/draft-fixture.mjs';
import {unpackPreview} from './preview-package.mjs';

const fixture=process.argv.includes('--fixture');
const install=fixture?'modified-fixture':'unmodified';
const name='.output/'+base+'-'+install+'.json';
const results=[];
await rm(name,{force:true});
for(const {origin,items:[binding]} of previewGroups){
  const chat=origin==='https://chatgpt.com';
  const dir=await mkdtemp(join(tmpdir(),'sms-archive-'));
  let close;
  try{
    const {archive,version,verify}=await unpackPreview(dir);
    if(fixture){
      const path=join(dir,'manifest.json');
      const manifest=JSON.parse(await readFile(path,'utf8'));
      await writeFile(path,JSON.stringify({...manifest,host_permissions:[origin+'/*']}));
    }
    const visit=async page=>{
      if(chat)return setupDraftFixture(page,binding.signatures[0]);
      await page.route('**/*',r=>r.fulfill({contentType:'text/html',body:'<div role="textbox" contenteditable="true"></div>'}));
      await page.goto(origin+'/app?hl=ko');
    };
    let options;
    const {page,evaluatePopup,reopen,clickQuick}=await openPopup({after:f=>close=f},async(p,ctx,url)=>{
      options=await ctx.newPage();
      await options.goto(url);
      await p.bringToFront();
      await visit(p);
    },dir,'',fixture);
    const state=()=>page.evaluate(()=>window[Symbol.for('save-my-ssd.observer.v7')]?.(false)?.pilot);
    await evaluatePopup('');
    assert.equal(await state(),undefined);
    if(!fixture){
      await evaluatePopup("if((await chrome.permissions.getAll()).origins.length)throw Error('Unexpected initial host access')");
      console.log('임시 Chromium에서 '+origin+' 시험용 사이트 접근 요청을 확인하세요.');
    }
    await evaluatePopup("if(!document.querySelector('#quick').offsetWidth)throw Error('No opt-in')");
    await clickQuick();
    const deadline=Date.now()+(fixture?15000:300000);
    let granted=false, allowedAt=0, retried=false;
    while(Date.now()<deadline && !granted){
      const [allowed,enabled]=await options.evaluate(async origin=>{
        const key='auto:'+origin;
        const setting=(await chrome.storage.local.get(key))[key];
        return [await chrome.permissions.contains({origins:[origin+'/*']}),
          setting?.monitoring==='adaptive' && setting.grants?.length===1];
      },origin);
      if(allowed&&!allowedAt){
        console.log(origin,'host allowed');
        allowedAt=Date.now();
      }
      granted=allowed&&enabled;
      // The native dialog can close the toolbar before its save handler
      // resumes. Reopen only after the actual host grant has been verified.
      if(allowed && !enabled && !retried && Date.now()-allowedAt>1500){
        retried=true;
        console.log(origin,'resuming popup after permission dialog');
        await options.bringToFront();
        await page.bringToFront();
        const again=await reopen();
        await again.evaluatePopup('');
        await again.clickQuick();
      }
      if(!granted)await page.waitForTimeout(250);
    }
    assert.ok(granted,allowedAt?'No confirmed popup approval':'No host permission');
    console.log(origin,'popup enabled');
    await page.bringToFront();
    await visit(page);
    await page.waitForFunction(()=>window[Symbol.for('save-my-ssd.observer.v7')]?.(false).pilot.targetOnly);
    const marker='trial';
    await page.evaluate(async chat=>{
      window.nativeTimers=[setTimeout,clearTimeout];
      const box=document.querySelector('div');
      if(chat){
        window.k=()=>{window.saved=write('async',box.textContent)};
        box.oninput=()=>{clearTimeout(window.timer);window.timer=caller()};
        for(let i=0;i<5;i++)await write('save','x'.repeat(80000));
      }else{
        // This fixture has no reviewed Gemini script signature. It must
        // retain native saves even when pressure activates the timer hook.
        const key='gemini_chat_drafts_1';
        for(let i=0;i<3;i++)localStorage.setItem(key,'x'.repeat(8192));
        box.oninput=()=>{clearTimeout(window.timer);window.timer=setTimeout(()=>localStorage.setItem(key,box.textContent),300)};
      }
      box.focus();
    },chat);
    await page.waitForFunction(()=>window[Symbol.for('save-my-ssd.observer.v7')](false).pilot.state==='active');
    assert.equal((await state()).adjusted,0);
    await page.keyboard.type(marker);
    await page.waitForFunction(()=>setTimeout!==nativeTimers[0]);
    const read=()=>page.evaluate(chat=>chat?readDraft():localStorage.getItem('gemini_chat_drafts_1'),chat);
    for(let i=0;i<60 && await read()!==marker;i++)await page.waitForTimeout(50);
    assert.ok(await read()===marker,'Uncommitted draft');
    const adjusted=(await state()).adjusted;
    assert.equal(adjusted>0,chat);
    await options.bringToFront();
    await page.bringToFront();
    const action=await reopen();
    await action.evaluatePopup('');
    await action.evaluatePopup(`
      const revoke=document.querySelector('#revoke');
      if(revoke.hidden)throw Error('Missing grant');
      revoke.click();
      while(revoke.disabled)await new Promise(r=>setTimeout(r,30));
    `);
    await page.waitForFunction(()=>window[Symbol.for('save-my-ssd.observer.v7')](false).pilot.reason==='manual' &&
      setTimeout===nativeTimers[0] && clearTimeout===nativeTimers[1]);
    assert.ok(await read()===marker,'Draft changed');
    await page.reload();
    await page.waitForFunction(()=>window[Symbol.for('save-my-ssd.observer.v7')]?.(false).pilot.state==='off');
    if(chat)await setupDraftFixture(page,binding.signatures[0]);
    assert.ok(await read()===marker,'Draft changed');
    if(!fixture)await verify();
    results.push({origin,source:'fixture',install,archive,version,fingerprint:fingerprint(binding),
      adjusted,idle:{trials:1,adjusted:0},lifecycle:{archive,version,source:'fixture',fingerprint:fingerprint(binding),consent:true,activation:true,revoke:true,restore:true}});
    console.log(origin,install,'OK');
  }finally{
    try{await close?.()}finally{await rm(dir,{recursive:true,force:true,maxRetries:5})}
  }
}
await writeFile(name,JSON.stringify(results,null,2)+'\n');
