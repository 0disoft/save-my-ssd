// Packaged extension smoke checks on intercepted pages, no live account.
import test from 'node:test';
import assert from 'node:assert/strict';
import {unpackPreview as unpack} from './preview-package.mjs';
import {mkdtemp,readFile,writeFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {openPopup} from '../tests/chromium.mjs';
import {setupDraftFixture} from '../tests/draft-fixture.mjs';
import {previewGroups} from '../scripts/preview-catalog.mjs';

for (const {origin,items} of previewGroups) test('opt-in preview registration at '+origin,async t=>{
  const dir=await mkdtemp(join(tmpdir(),'sms-preview-'));
  let close;
  t.after(async()=>{try{await close?.();}finally{await rm(dir,{recursive:true,force:true,maxRetries:5})}});
  await unpack(dir);
  const path=join(dir,'manifest.json');
  assert.match(await readFile(join(dir,'popup.html'),'utf8'),/1\.3초/);
  assert.match(await readFile(join(dir,'options.html'),'utf8'),/1\.3초/);
  const manifest=JSON.parse(await readFile(path,'utf8'));
  assert.match(manifest.name,/Preview/);
  assert.equal(manifest.host_permissions,undefined);
  manifest.host_permissions=[origin+'/*'];
  await writeFile(path,JSON.stringify(manifest));
  const chat=origin==='https://chatgpt.com';
  const rule=items[0].signatures.findLast(r=>r.nested)??items[0].signatures[0];
  const open=async p=>{
    if(chat)await setupDraftFixture(p,{...rule,nestedCaller:true});
    else {
      await p.route('**/*',r=>r.fulfill({contentType:'text/html',body:'<div role="textbox" contenteditable="true"></div>'}));
      await p.goto(origin+'/app?hl=ko');
    }
  };
  const {page,evaluatePopup}=await openPopup({after:f=>{close=f}},open,dir);
  await evaluatePopup('');
  assert.equal(await page.evaluate(()=>!!window[Symbol.for('save-my-ssd.observer.v7')]),false);
  await evaluatePopup(`
    const quick=document.querySelector('#quick');
    if(!quick.offsetWidth) throw Error('No timing consent');
    quick.click();
    while(document.querySelector('#mode').disabled)await new Promise(r=>setTimeout(r,30));
  `);
  await open(page);
  await page.waitForFunction(()=>window[Symbol.for('save-my-ssd.observer.v7')]?.(false).pilot.targetOnly,null,{timeout:6000});
  await page.locator('div').focus();
  if(chat){
    await page.evaluate(async nested=>{
      // Reproduce the reviewed editor's synchronous nested dispatch.
      document.querySelector('div').oninput=null;
      const editor=new EventTarget();
      editor.addEventListener('prosemirrorDispatchTransaction',()=>{
        clearTimeout(window.second);
        window.second=nestedCaller();
      });
      document.addEventListener('input',()=>{
        if(window.throttle && window.busy)return;
        window.busy=true;
        window.started=performance.now();
        clearTimeout(window.first);
        window.first=caller();
        if(!window.single){
          if(nested)editor.dispatchEvent(new Event('prosemirrorDispatchTransaction'));
          else {clearTimeout(window.second);window.second=nestedCaller()}
        }
      },true);
      window.elapsed=[];
      window.k=()=>{
        elapsed.push(performance.now()-window.started);
        if(elapsed.length%2===0)window.busy=false;
        window.saved=write('async',document.querySelector('div').textContent);
      };
      for(let i=0;i<5;i++)await write('save','x'.repeat(80000));
    },rule.nested);
  }else{
    await page.evaluate(()=>{
      localStorage.setItem('other','unchanged');
      for(let i=0;i<3;i++)localStorage.setItem('gemini_chat_drafts_1','x'.repeat(8192));
    });
  }
  await page.waitForFunction(()=>window[Symbol.for('save-my-ssd.observer.v7')](false).pilot.state==='active',null,{timeout:3000});
  await page.keyboard.type(chat?'a':'ab');
  const snap=()=>page.evaluate(()=>window[Symbol.for('save-my-ssd.observer.v7')](false));
  if(chat){
    const {adjusted,pending}= (await snap()).pilot;
    assert.deepEqual([adjusted,pending],[2,2]);
    await page.waitForFunction(()=>elapsed.length===2);
    assert.ok(await page.evaluate(()=>elapsed.every(ms=>ms>=460 && ms<1100)));
    // The tiny fixture write clears pressure. Rebuild it before testing blur.
    await page.evaluate(async()=>{
      await saved;
      for(let i=0;i<5;i++)await write('save','x'.repeat(80000));
    });
    await page.keyboard.type('b');
    assert.equal((await snap()).pilot.pending,2);
    await page.keyboard.press('Tab');
    await page.evaluate(()=>saved);
    assert.equal((await snap()).pilot.pending,0);
    assert.equal(await page.evaluate(()=>readDraft()),'ab');
    // Unlike a debounce, the app retains a pending pair across edits.
    // Later edits re-arm the quiet timer but cannot extend the hard deadline.
    await page.locator('div').focus();
    await page.evaluate(async()=>{
      window.throttle=true;
      window.elapsed=[];
      for(let i=0;i<5;i++)await write('save','x'.repeat(80000));
    });
    await page.waitForTimeout(300);
    await page.keyboard.type('cdefgh',{delay:180});
    await page.waitForFunction(()=>elapsed.length===2,null,{timeout:1800});
    assert.ok(await page.evaluate(()=>elapsed.every(ms=>ms>=1250 && ms<1800)));
    assert.equal((await snap()).pilot.pending,0);
    assert.equal((await snap()).pilot.adjusted,6);
    await page.evaluate(()=>saved);
    assert.equal(await page.evaluate(()=>readDraft()),'abcdefgh');
    // A partial pair must fall back to the original 250 ms deadline.
    await page.evaluate(async()=>{
      window.single=true;
      for(let i=0;i<5;i++)await write('save','x'.repeat(80000));
    });
    await page.keyboard.type('i');
    await page.waitForFunction(()=>elapsed.length===3,null,{timeout:1100});
    assert.equal((await snap()).pilot.adjusted,7);
    assert.ok(await page.evaluate(()=>elapsed[2]>=220 && elapsed[2]<1000));
    await page.evaluate(()=>saved);
    assert.equal(await page.evaluate(()=>readDraft()),'abcdefghi');
    // Outlive the last watchdog. The synthetic writer must satisfy liveness,
    // while a successful read-modify-write cannot prove a particular run.
    await page.waitForTimeout(5200);
    assert.equal((await snap()).pilot.state,'active');
    assert.equal(await page.evaluate(()=>elapsed.length),3);
    assert.equal((await snap()).pilot.confirmed,false);
    await page.evaluate(async()=>{
      for(let i=0;i<5;i++)await write('save','x'.repeat(80000));
      window.busy=false;
      window.single=false;
    });
    await page.keyboard.type('j');
    assert.equal((await snap()).pilot.pending,2);
    await page.evaluate(()=>write('reset'));
    assert.equal((await snap()).pilot.reason,'reset');
    await page.waitForTimeout(1400);
    assert.equal(await page.evaluate(()=>readDraft()),null);
    assert.equal(await page.evaluate(()=>elapsed.length),3);
  }
  else {
    assert.equal((await snap()).pilot.writes,3);
    assert.equal((await snap()).localStorage.sets,3);
    await page.evaluate(()=>localStorage.setItem('gemini_chat_drafts_2','changed'));
    assert.equal((await snap()).pilot.reason,'reset');
  }
});


test('unaltered archive has no automatic access before consent',async t=>{
  const dir=await mkdtemp(join(tmpdir(),'sms-unmodified-'));
  let close;
  t.after(async()=>{try{await close?.()}finally{await rm(dir,{recursive:true,force:true,maxRetries:5})}});
  await unpack(dir);
  const {page,evaluatePopup}=await openPopup({after:f=>{close=f}},async p=>{
    await p.route('**/*',r=>r.fulfill({contentType:'text/html',body:'<div></div>'}));
    await p.goto('https://gemini.google.com/app');
  },dir);
  await evaluatePopup('');
  await evaluatePopup(`if((await chrome.permissions.getAll()).origins.length)throw Error('Unexpected grant')`);
  assert.equal(await page.evaluate(()=>!!window[Symbol.for('save-my-ssd.observer.v7')]),false);
});

test('new chat comparison refuses existing drafts and cleans up its own text',async t=>{
  const {chromium}=await import('playwright');
  const {chatSample}=await import('./chat-sample.mjs');
  const browser=await chromium.launch();
  t.after(()=>browser.close());
  const page=await browser.newPage();
  await setupDraftFixture(page);
  await page.evaluate(()=>{
    const el=document.querySelector('div');
    el.className='ProseMirror';
    el.textContent='existing';
    el.oninput=()=>{window.saved=write('save',el.textContent)};
    window.before=IDBObjectStore.prototype.put;
  });
  await assert.rejects(chatSample(page,false,150,3),/nonempty/);
  const box=page.locator('div');
  assert.equal(await box.innerText(),'existing');
  await box.fill('');
  for(const active of [false,true]){
    const result=await chatSample(page,active,150,3);
    assert.equal(result.mismatches,0);
    assert.equal(result.commits,3);
    assert.equal(result.adjusted,0);
    assert.equal(result.pending,0);
    assert.equal(await box.textContent(),'');
    assert.ok(await page.evaluate(()=>before===IDBObjectStore.prototype.put &&
      !window[Symbol.for('save-my-ssd.observer.v7')]));
  }
});

// Hold the result of a real, pre-authorized request until the popup is gone.
// This is a disposable fixture, not evidence of interaction with native UI.
test('Chromium saves the explicit grant after the toolbar popup closes',async t=>{
  const dir=await mkdtemp(join(tmpdir(),'sms-dismiss-'));
  let close;
  t.after(async()=>{try{await close?.()}finally{await rm(dir,{recursive:true,force:true,maxRetries:5})}});
  await unpack(dir);
  const origin=previewGroups[0].origin;
  const path=join(dir,'manifest.json');
  const manifest=JSON.parse(await readFile(path,'utf8'));
  manifest.host_permissions=[origin+'/*'];
  await writeFile(path,JSON.stringify(manifest));
  // Chromium can expose redundant and active workers with identical URLs.
  // Instrument only this fixture copy and signal through its options page.
  const background=join(dir,manifest.background.service_worker);
  const hold=()=>{
    const request=chrome.permissions.request.bind(chrome.permissions);
    chrome.permissions.request=async options=>{
      const allowed=await request(options);
      if(!allowed)return false;
      return new Promise(resolve=>{
        const resume=(changes,area)=>{
          if(area==='local' && changes.resume?.newValue){
            chrome.storage.onChanged.removeListener(resume);
            resolve(true);
          }
        };
        chrome.storage.onChanged.addListener(resume);
        void chrome.storage.local.set({received:true});
      });
    };
  };
  await writeFile(background,'('+hold+')();\n'+await readFile(background,'utf8'));
  let control;
  const {ctx,url,clickQuick,evaluatePopup}=await openPopup({after:f=>close=f},async(page,ctx,options)=>{
    control=await ctx.newPage();
    await control.goto(options);
    await page.bringToFront();
    await page.route('**/*',r=>r.fulfill({contentType:'text/html',body:'<main></main>'}));
    await page.goto(previewGroups[0].items[0].policy.url);
  },dir);
  await evaluatePopup('');
  await evaluatePopup('if(!document.querySelector("#quick").offsetWidth)throw Error("Missing button")');
  await clickQuick();
  const key='auto:'+origin;
  const wait=async probe=>{
    for(let i=0;i<100;i++){
      if(await probe())return;
      await new Promise(r=>setTimeout(r,50));
    }
    assert.fail('Popup lifecycle timeout');
  };
  await wait(()=>control.evaluate(async()=> (await chrome.storage.local.get('received')).received));
  assert.equal(await control.evaluate(async k=>(await chrome.storage.local.get(k))[k],key),undefined);
  const session=await ctx.browser().newBrowserCDPSession();
  const popup=async()=>(await session.send('Target.getTargets')).targetInfos.find(t=>t.url===url);
  const target=await popup();
  if(target)await session.send('Target.closeTarget',{targetId:target.targetId});
  await wait(async()=>!await popup());
  await session.detach();
  await control.evaluate(()=>chrome.storage.local.set({resume:true}));
  await wait(()=>control.evaluate(async k=>{
    const s=(await chrome.storage.local.get(k))[k];
    return s?.monitoring==='adaptive' && s.grants.length===1 &&
      (await chrome.scripting.getRegisteredContentScripts()).length===1;
  },key));
});
