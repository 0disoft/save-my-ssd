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
  assert.match(await readFile(join(dir,'popup.html'),'utf8'),/2\.1초/);
  assert.match(await readFile(join(dir,'options.html'),'utf8'),/2\.1초/);
  for(const file of ['popup.html','options.html']){
    const html=await readFile(join(dir,file),'utf8');
    assert.match(html,/ChatGPT 최대 2\.1초 · Gemini 최대 900ms/);
    assert.match(html,/ChatGPT up to 2\.1 s · Gemini up to 900 ms/);
    assert.doesNotMatch(html,/__DRAFT_LIMIT_/);
  }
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
  const popup=await openPopup({after:f=>{close=f}},open,dir);
  const {page,evaluatePopup}=popup;
  await evaluatePopup('');
  assert.equal(await page.evaluate(()=>!!window[Symbol.for('save-my-ssd.observer.v7')]),false);
  const allowed=await evaluatePopup(`
    const quick=document.querySelector('#quick');
    if(!quick.offsetWidth) throw Error('No timing consent');
    quick.click();
    while(document.querySelector('#mode').disabled)await new Promise(r=>setTimeout(r,30));
  `);
  assert.match(allowed,/조정 허용됨/);
  assert.match(allowed,/사이트 기본 저장.*다음 새 채팅부터/);
  assert.doesNotMatch(allowed,/자동 최적화 .실험/);
  assert.doesNotMatch(allowed,/관측을 시작하고 평소처럼|최적화 중/);
  await evaluatePopup(`
    if(document.querySelector('#quick').offsetWidth ||
       document.querySelector('#pilot-counts').offsetWidth) throw Error('Saved settings shown as live');
  `);
  await popup.close();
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
    // Schedule from the first key so slow automation round trips don't
    // accumulate on top of the 180 ms input cadence.
    const start=performance.now();
    for(const [index,key] of [...'cdefgh'].entries()){
      const remaining=start+index*180-performance.now();
      if(remaining>0)await page.waitForTimeout(remaining);
      await page.keyboard.type(key);
    }
    await page.waitForFunction(()=>elapsed.length===2,null,{timeout:1800});
    const elapsedPair=await page.evaluate(()=>elapsed);
    assert.equal(elapsedPair.length,2);
    assert.ok(elapsedPair.every(ms=>ms>=1250 && ms<1800),JSON.stringify(elapsedPair));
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
    const report=await popup.reopen();
    await report.evaluatePopup('');
    const finished=await report.evaluatePopup("document.querySelector('#retry').click()");
    assert.match(finished,/조정 후 저장 미확인/);
    assert.doesNotMatch(finished,/기본 간격|조정 후 저장 호출 완료|대기 중인 저장 예약|조정 후 저장 확인|자동 최적화 중/);
    await report.evaluatePopup(`
      if (document.querySelector('#adjusted').textContent!=='7' ||
          document.body.scrollWidth>innerWidth) throw Error('Incorrect timing readout');
    `);
    await report.close();
    await page.evaluate(async()=>{
      for(let i=0;i<5;i++)await write('save','x'.repeat(80000));
      window.busy=false;
      window.single=false;
    });
    await page.keyboard.type('j');
    assert.equal((await snap()).pilot.pending,2);
    await page.evaluate(()=>write('reset'));
    assert.equal((await snap()).pilot.reason,'reset');
    await page.waitForTimeout(2200);
    assert.equal(await page.evaluate(()=>readDraft()),null);
    assert.equal(await page.evaluate(()=>elapsed.length),3);
  }
  else {
    const report=await popup.reopen();
    await report.evaluatePopup('');
    const native=await report.evaluatePopup("document.querySelector('#retry').click()");
    await report.close();
    assert.match(native,/기본 간격/);
    assert.doesNotMatch(native,/조정 이력 있음|최적화 중|조정 후 저장/);
    assert.equal((await snap()).pilot.writes,3);
    assert.equal((await snap()).localStorage.sets,3);
    await page.evaluate(()=>localStorage.setItem('gemini_chat_drafts_2','changed'));
    assert.equal((await snap()).pilot.reason,'reset');
    for(const method of ['removeItem','clear']){
      await page.goto(origin+'/app?hl=en-US');
      await page.waitForFunction(()=>window[Symbol.for('save-my-ssd.observer.v7')]?.(false).pilot.targetOnly);
      assert.deepEqual(await page.evaluate(method=>{
        const key='gemini_chat_drafts_1';
        const set=localStorage.setItem(key,'초안');
        const text=localStorage.getItem(key);
        const removed=method==='clear'?localStorage.clear():localStorage.removeItem(key);
        return [set===undefined,text,removed===undefined,localStorage.getItem(key)];
      },method),[true,'초안',true,null]);
      assert.equal((await snap()).pilot.reason,'reset');
      assert.equal((await snap()).pilot.adjusted,0);
    }
  }
});


test('Gemini thread monitoring stays readable and stoppable after a local draft write',async t=>{
  const dir=await mkdtemp(join(tmpdir(),'sms-thread-'));
  let close;
  t.after(async()=>{try{await close?.()}finally{await rm(dir,{recursive:true,force:true,maxRetries:5})}});
  await unpack(dir);
  const {page,evaluatePopup}=await openPopup({after:f=>{close=f}},async p=>{
    await p.route('**/*',r=>r.fulfill({contentType:'text/html',body:'<div></div>'}));
    await p.goto('https://gemini.google.com/app/thread');
  },dir);
  await evaluatePopup('');
  const toggle="document.querySelector('#toggle').click()";
  assert.match(await evaluatePopup(toggle),/관측 중/);
  const counts=await page.evaluate(()=>{
    localStorage.setItem('gemini_chat_drafts_1','sample');
    const s=window[Symbol.for('save-my-ssd.observer.v7')](false);
    return [s.pilot.state,s.pilot.writes,s.localStorage.sets,s.indexedDB.sets];
  });
  assert.deepEqual(counts,['off',1,1,0]);
  const report=await evaluatePopup("document.querySelector('#retry').click()");
  assert.match(report,/조정 미지원/);
  assert.match(report,/관측 중지/);
  assert.match(await evaluatePopup(toggle),/관측 종료/);
  assert.equal(await page.evaluate(()=>!!window[Symbol.for('save-my-ssd.observer.v7')]),false);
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
  const missing = await evaluatePopup(`
    const rule=document.querySelector('#grants input');
    if(!rule || rule.checked || !rule.value.includes('gemini-preview'))throw Error('Wrong preview grant');
    await chrome.storage.local.set({'auto:https://gemini.google.com':{
      monitoring:'adaptive',timing:2,grants:[rule.value]
    }});
    document.querySelector('#retry').click();
  `);
  assert.match(missing,/사이트 권한/);
  assert.doesNotMatch(missing,/조정 허용됨|자동 최적화 중|자동 최적화 .실험/);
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
  const {ctx,url,clickQuick,evaluatePopup,reopen,page}=await openPopup({after:f=>close=f},async(page,ctx,options)=>{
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
  // Reopening the toolbar after approval must show the persisted decision
  // without claiming that the current, already loaded tab is optimizing.
  await control.evaluate(()=>chrome.storage.local.set({language:'en'}));
  await page.bringToFront();
  const again=await reopen();
  const view=await again.evaluatePopup('');
  assert.match(view,/Timing allowed/);
  assert.doesNotMatch(view,/Start monitoring, then type|Adjusting/);
  const pause=paused=>control.evaluate(({origin,paused})=>
    chrome.runtime.sendMessage({type:'pause',origin,paused}),{origin,paused});
  assert.equal(await pause(true),true);
  const disabled=await again.evaluatePopup(`
    const revoke=document.querySelector('#revoke');
    revoke.click();
    while(revoke.disabled)await new Promise(r=>setTimeout(r,25));
    if(!document.querySelector('#quick').hidden)throw Error('Paused shortcut');
  `);
  assert.doesNotMatch(disabled,/Timing allowed|Allow adaptive timing for new chats/);
  assert.equal(await pause(false),true);
  assert.match(await again.evaluatePopup("document.querySelector('#retry').click()"),/Allow adaptive timing for new chats/);
});

test('generated ChatGPT route bridges one large commit and compares drained activity without a direct receipt',async t=>{
  const {chromium}=await import('playwright');
  const {grant}=await import('../core/catalog.ts');
  const {stage0,observePage}=await import('../.generated/preview-observer.js');
  const {items:[binding]}=previewGroups.find(g=>g.origin==='https://chatgpt.com');
  const rule=binding.signatures.findLast(r=>r.nested);
  const browser=await chromium.launch();
  t.after(()=>browser.close());
  const page=await browser.newPage();
  await setupDraftFixture(page,{...rule,nestedCaller:true});
  await page.evaluate(()=>{
    const box=document.querySelector('div');
    box.oninput=null;
    const editor=new EventTarget();
    editor.addEventListener('prosemirrorDispatchTransaction',()=>nestedCaller());
    document.addEventListener('input',()=>{
      if(!window.initial){window.initial=write('save',box.textContent);return}
      caller();
      editor.dispatchEvent(new Event('prosemirrorDispatchTransaction'));
    },true);
    window.k=()=>{window.saved=write('async',box.textContent)};
    addEventListener('receipt',e=>{if(e.detail.startsWith('F'))window.summary=JSON.parse(e.detail.slice(1))});
    box.focus();
  });
  await page.evaluate(stage0,'test-stage');
  await page.evaluate('('+observePage+')("chatgpt.com","start",'+JSON.stringify(grant(binding.policy))+',"https:",true,"receipt",true,"test-stage",true,2100)');
  await page.keyboard.insertText('x'.repeat(40000));
  assert.ok(await page.evaluate(()=>initial));
  await page.waitForFunction(()=>window[Symbol.for('save-my-ssd.observer.v7')](false).pilot.state==='active');
  await page.waitForTimeout(380);
  await page.keyboard.insertText('a');
  const snap=end=>page.evaluate(stop=>window[Symbol.for('save-my-ssd.observer.v7')](stop).pilot,end);
  assert.equal((await snap(false)).pending,2);
  await page.waitForFunction(()=>window[Symbol.for('save-my-ssd.observer.v7')](false).pilot.writes===3);
  assert.ok(await page.evaluate(async()=>await readDraft()===document.querySelector('div').textContent));
  assert.equal((await snap(true)).confirmed,false);
  assert.deepEqual(await page.evaluate(()=>[summary.inputs,summary.writes,summary.failed]),[2,3,0]);
});

test('preview worker, popup and options share the same site and completed daily totals', async t => {
  const dir = await mkdtemp(join(tmpdir(),'sms-preview-history-'));
  let close, options;
  t.after(async () => {
    try { await close?.(); }
    finally { await rm(dir,{recursive:true,force:true,maxRetries:5}); }
  });
  await unpack(dir);
  const origin = 'https://gemini.google.com';
  const {page,evaluatePopup} = await openPopup({after:f=>{close=f}}, async (tab,ctx,url) => {
    options = await ctx.newPage();
    await options.goto(url);
    await options.locator('#sites p').waitFor();
    await options.locator('#enabled').check();
    await options.locator('#history').waitFor();
    await tab.route('**/*',r=>r.fulfill({contentType:'text/html',body:'<main></main>'}));
    await tab.goto(origin+'/app');
    await tab.bringToFront();
  },dir);
  await evaluatePopup('');
  await evaluatePopup("document.querySelector('#toggle').click()");
  await page.evaluate(() => localStorage.setItem('fixture','draft'));
  await evaluatePopup("document.querySelector('#toggle').click()");
  await options.locator('#ranking .inspect').click();
  await options.locator('#profile[open] #verdict.insufficient').waitFor();
  assert.equal(await options.locator('#address').innerText(),origin);
  assert.equal(await options.locator('#activeDays').innerText(),'1 / 1');
  const row = await options.evaluate(async () =>
    Object.entries(await chrome.storage.local.get(null)).find(([key]) => key.startsWith('v1:daily:'))[1]);
  assert.equal(row.calls,1);
  assert.equal(row.detail.completed,1);
  assert.equal(row.detail.localStorage,1);
  assert.equal(row.insight.detailedCalls,1);

  const decision = options.locator('#decision');
  assert.match(await decision.innerText(), /900ms.*최근 7일.*비교 가능 0일/);
  const {day,dailyKey,originPrefix,consent} = await import('../core/history-schema.ts');
  const {grant,cycleKey} = await import('../core/registry.ts');
  const policy = previewGroups.find(g=>g.origin===origin).items[0].policy;
  const stored = await options.evaluate(()=>chrome.storage.local.get(null));
  const id = stored[originPrefix+origin], cycle = cycleKey(grant(policy));
  const identity = grant(policy)+'@'+(stored[cycle]??'');
  const date = day(-8);
  const segment = {calls:20,failed:0,pending:0,segments:1,paused:0,bytes:1,missing:0,other:0,incomplete:0};
  row.insight.targets = {[identity+'/4']:segment,[identity+'/3']:{...segment,failed:2}};
  await options.bringToFront();
  await options.evaluate(data=>chrome.storage.local.set(data),{[dailyKey(date,id)]:row});
  await options.waitForFunction(date=>document.querySelector('#decision').textContent.includes(date),date);
  assert.match(await decision.innerText(),/조정 중단.*최근 30일.*실패율/);
  assert.match(await options.locator('#verdict').innerText(),/자료 부족/);
  await options.keyboard.press('Escape');
  await options.locator('#period').selectOption('30');
  await options.locator('#ranking .inspect').click();
  assert.match(await options.locator('#verdict').innerText(),/실패율 상승/);
  assert.match(await decision.innerText(),/조정 중단/);
  await options.evaluate(key=>chrome.storage.local.set({[key]:crypto.randomUUID()}),cycle);
  await options.waitForFunction(()=>document.querySelector('#decision').textContent.includes('900ms'));
  await options.evaluate(key=>chrome.storage.local.remove(key),consent);
  await decision.waitFor({state:'hidden'});
  assert.equal(await decision.textContent(),'');
});

test('Draft Preview exposes only trial grants for both new chat routes',async()=>{
  const {packageRoutes} = await import('../scripts/review-matrix.mjs');
  const catalog = await import('../.generated/preview-chrome-catalog.js');
  const routes = packageRoutes('draft-preview',catalog);
  assert.deepEqual(routes.filter(r=>r.channel==='preview').map(r=>r.policy).sort(),['chat-preview','gemini-preview']);
  assert.ok(routes.every(r=>r.channel==='preview'||r.channel==='diagnostic'));
});
