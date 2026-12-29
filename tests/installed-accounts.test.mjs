import test from 'node:test';
import assert from 'node:assert/strict';
import { chromium } from 'playwright';
import { accountTrial } from '../benchmarks/installed-accounts.mjs';
import { installMeter } from '../benchmarks/installed-meter.mjs';
import { transitions } from '../scripts/trials.mjs';

test('isolated Gemini rehearsal checks both draft owners, real reload and close; no network or external send',async t=>{
  const browser=await chromium.launch({channel:'chromium'});
  t.after(()=>browser.close());
  const ctx=await browser.newContext();
  const url='https://gemini.google.com/app',selector='[contenteditable]';
  await ctx.addInitScript(installMeter,{origin:new URL(url).origin,chat:false});
  await ctx.route('**/*',route=>route.fulfill({contentType:'text/html',body:`
    <div contenteditable="true"></div><user-query><span class="query-text"></span></user-query>
    <script>
      const box=document.querySelector('div');
      const key='gemini_chat_drafts_'+(localStorage.owner||'1');
      const root=location.pathname==='/app';
      box.textContent=root?(localStorage.getItem(key)||''):'';
      let adjusted=0;
      window[Symbol.for('save-my-ssd.observer.v7')]=()=>({pilot:{
        targetOnly:root,state:root?'active':'off',pending:0,adjusted
      }});
      box.oninput=()=>{adjusted++;localStorage.setItem(key,box.textContent)};
      box.onkeydown=e=>{
        if(e.key==='Enter'){
          e.preventDefault();
          localStorage.sent=box.textContent;
          localStorage.removeItem(key);
          location.href='/app/1111111111111111';
        }
      };
      if(!root)document.querySelector('span').textContent=localStorage.sent||'';
    </script>`}));
  const options=await ctx.newPage(),page=await ctx.newPage();
  let step=0;
  const visit=async p=>{await p.goto(url); await p.locator(selector).focus()};
  const confirm=async(_,token)=>{
    switch(++step){
      case 1:
        // Simulate only the operator gesture. No system clipboard access.
        await page.keyboard.insertText('sms-paste');
        await page.evaluate(()=>window.smsPasted=true);
        break;
      case 2: await page.goto(url+'/2222222222222222');break;
      case 3: await page.evaluate(()=>localStorage.owner='2');break;
      case 4: await page.evaluate(()=>localStorage.owner='1');break;
      case 5: assert.equal(token,'SEND');break;
      default: assert.fail('unexpected prompt');
    }
  };
  const {cases:result,idle}=await accountTrial({page,options,selector,url,chat:false,visit,confirm,
    checkBuild:p=>assert.equal(p.url(),url)});
  assert.equal(step,5);
  assert.deepEqual(idle,{trials:5,adjusted:0});
  assert.deepEqual(Object.keys(result).sort(),[...transitions].sort());
  assert.doesNotMatch(JSON.stringify(result),/smscheck|sms-paste|한글/);
  for(const value of Object.values(result)){
    assert.ok(value.firstMatch && value.lateMatch && value.lateDelayMs>=3000);
    assert.ok(value.adjusted>0 && value.pending===0 && value.mismatches===0);
  }
  assert.equal(await page.evaluate(()=>[1,2].every(n=>!localStorage.getItem('gemini_chat_drafts_'+n))),true);
});

import { setupDraftFixture } from './draft-fixture.mjs';
import { liveRules } from '../adapters/live-chat.ts';

test('ChatGPT meter distinguishes both callers on the final trusted edit and completed IndexedDB saves',async t=>{
  const browser=await chromium.launch();
  t.after(()=>browser.close());
  const page=await browser.newPage();
  const rule=liveRules[0];
  await page.addInitScript(installMeter,{origin:'https://chatgpt.com',chat:true,callers:rule.callers});
  await setupDraftFixture(page,{...rule,nestedCaller:true});
  await page.evaluate(()=>{
    const box=document.querySelector('div');
    box.focus();
    window.smsTrial.start('smscheck');
    window.k=()=>write('async',box.textContent);
    box.oninput=()=>{
      caller();
      if(box.textContent==='smscheck')nestedCaller();
    };
  });
  await page.keyboard.insertText('smscheck');
  async function settled(text,n){
    const deadline=Date.now()+5000;
    while(Date.now()<deadline){
      const row=await page.evaluate(t=>smsTrial.sample(t),text);
      // sample retains timers queued before its async read. Start a fresh read after commit.
      if(row.commits>=n)return page.evaluate(t=>smsTrial.sample(t),text);
      await page.waitForTimeout(50);
    }
    assert.fail('IndexedDB commit timeout');
  }
  const a=await settled('smscheck',2);
  assert.equal(a.callers,3);
  assert.deepEqual(a.timers,[0,0]);
  assert.equal(a.finalCommits,2);
  assert.deepEqual([a.match,a.commits,a.pending,a.failures],[true,2,0,0]);
  await page.keyboard.insertText('z');
  const b=await settled('smscheckz',3);
  assert.equal(b.callers,1);
  assert.deepEqual(b.timers,[0,0]);
  assert.equal(b.finalCommits,1);
  assert.deepEqual([b.match,b.commits,b.pending,b.failures],[true,3,0,0]);
  assert.doesNotMatch(JSON.stringify(b),/smscheck|https:/);
  await page.evaluate(()=>{
    const box=document.querySelector('div');
    box.oninput=()=>{
      const first=caller(), second=nestedCaller();
      window.both=smsTrial.sample(box.textContent);
      clearTimeout(first);
      window.rest=smsTrial.sample(box.textContent);
      clearTimeout(second);
    };
  });
  await page.keyboard.insertText('x');
  const [both,rest]=await page.evaluate(()=>Promise.all([window.both,window.rest]));
  assert.deepEqual(both.timers,[1,1]);
  assert.deepEqual(rest.timers,[0,1]);
});
