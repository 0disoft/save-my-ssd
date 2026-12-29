import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {editor,pilot} from './installed-sample.mjs';
import {previewRoute} from '../adapters/preview-route.ts';

export function probeGeminiRead(expected){
  const state=()=>window[Symbol.for('save-my-ssd.observer.v7')](false).pilot;
  const before=state();
  if(before.pending!==1 || before.state!=='active')return 0;
  localStorage.getItem('sms-unrelated-read');
  if(state().pending!==1 || !window.smsTrial.readOwnerNow(expected))return 0;
  const after=state();
  return after.pending===0 && after.state==='paused' && after.reason==='lifecycle' &&
    after.writes===before.writes+1 ? before.adjusted : 0;
}

// This flow owns a disposable profile. Only counts and equality flags leave it.
export async function accountTrial({page,options,selector,url,chat,candidate=false,confirm,visit,checkBuild}) {
  const ctx=page.context(), cases={};
  let idleTrials=0;
  const prefixA='smscheck'+randomUUID();
  let prefix=prefixA;
  let text=prefix+'한글'.repeat(1700);
  const exact=async(p,value)=>{
    assert.equal(previewRoute(p.url()),url);
    await p.locator(selector).focus();
    await editor(p,url,selector,value);
    await checkBuild(p);
  };
  async function ready(p,value){
    await p.bringToFront();
    await p.waitForFunction(()=>window[Symbol.for('save-my-ssd.observer.v7')]?.(false).pilot.targetOnly);
    await exact(p,value);
    const state=await pilot(p);
    assert.equal(state.adjusted,0);
    idleTrials++;
    await p.evaluate(m=>window.smsTrial.start(m),prefix);
  }
  const stored=async(p,expected)=>{
    const ok=await p.evaluate(([m,value])=>window.smsTrial.restored(m,value),[prefix,expected]);
    assert.equal(ok,true,'Unexpected persisted draft');
  };
  async function verify(names,adjusted,check){
    assert.ok(adjusted>0);
    await check();
    const start=performance.now();
    await page.waitForTimeout(3100);
    await check();
    const lateDelayMs=Math.floor(performance.now()-start);
    for(const key of names)cases[key]={trials:1,mismatches:0,adjusted,pending:0,
      firstMatch:true,lateMatch:true,lateDelayMs};
  }
  async function drain(p=page){
    await p.waitForTimeout(2400);
    await exact(p,text);
    const state=await pilot(p);
    const sample=await p.evaluate(t=>window.smsTrial.sample(t),text);
    assert.ok(state.targetOnly && state.adjusted>0 && state.pending===0 &&
      sample.pending===0 && !sample.failures && sample.match && sample.commits>0);
    return state.adjusted;
  }
  async function warm(p=page,append=false){
    await exact(p,append?text:'');
    if(append)await p.keyboard.press('Control+End');
    else await p.keyboard.insertText(text);
    for(let i=0;i<12;i++){
      await p.waitForTimeout(380);
      await exact(p,text);
      await p.keyboard.insertText('x');
      text+='x';
    }
    return drain(p);
  }
  await visit(page);
  await ready(page,'');
  await warm();
  if(candidate && !chat){
    // Exercise a read after the native deadline while the candidate still holds a save.
    for(let i=0;i<6;i++){
      await page.waitForTimeout(380);
      await exact(page,text);
      await page.keyboard.insertText('y');
      text+='y';
      if((await pilot(page)).pending===1)break;
    }
    await page.waitForTimeout(330);
    const adjusted=await page.evaluate(probeGeminiRead,text);
    const flushed=await pilot(page);
    await verify(['syncRead'],adjusted,async()=>{
      await exact(page,text);
      await stored(page,text);
      const current=await pilot(page);
      assert.equal(current.pending,0);
      assert.equal(current.writes,flushed.writes);
    });
    await visit(page,text);
    await ready(page,text);
    await warm(page,true);
  }
  const ime=await ctx.newCDPSession(page);
  try {
    for(const value of ['ㅎ','하','한'])
      await ime.send('Input.imeSetComposition',{text:value,selectionStart:1,selectionEnd:1});
    await ime.send('Input.insertText',{text:'한'});
  } finally { await ime.detach(); }
  text+='한';
  await verify(['ime'],await drain(),drain);
  await page.evaluate(()=>{
    window.smsPasted=false;
    addEventListener('paste',e=>{window.smsPasted=e.isTrusted &&
      e.clipboardData?.getData('text/plain')==='sms-paste'}, {capture:true,once:true});
  });
  await confirm('시험 입력창 끝에 sms-paste 만 직접 붙여넣고 전송하지 마세요.');
  assert.equal(await page.evaluate(()=>window.smsPasted),true);
  text+='sms-paste';
  await verify(['paste'],await drain(),drain);
  await page.keyboard.press('Backspace');
  text=text.slice(0,-1);
  await verify(['delete'],await drain(),drain);
  await ctx.setOffline(true);
  try {
    await page.waitForFunction(()=>!navigator.onLine);
    await page.keyboard.insertText('z');
    text+='z';
    await drain();
  } finally { await ctx.setOffline(false); }
  await page.waitForFunction(()=>navigator.onLine);
  await verify(['offline'],await drain(),drain);
  const adjusted=await drain();
  // Playwright keeps background tabs focused by default. Verify a real focus handoff.
  const focus=await ctx.newCDPSession(page);
  try{
    await focus.send('Emulation.setFocusEmulationEnabled',{enabled:false});
    await page.waitForFunction(()=>document.hasFocus());
    await options.bringToFront();
    await page.waitForFunction(()=>!document.hasFocus(),null,{polling:100});
    await page.bringToFront();
    await page.waitForFunction(()=>document.hasFocus());
  } finally {await focus.detach();}
  await verify(['tabs'],adjusted,drain);

  const restored=async()=>{
    await exact(page,text);
    await stored(page,text);
    assert.equal((await pilot(page))?.pending??0,0);
  };
  await page.reload({waitUntil:'domcontentloaded'});
  await page.waitForTimeout(2400);
  await verify(['reload'],adjusted,restored);
  await page.goto('about:blank');
  const tab=await ctx.newPage();
  let closeAdjusted;
  try{
    await visit(tab,text);
    await ready(tab,text);
    await stored(tab,text);
    closeAdjusted=await warm(tab,true);
  } finally {await tab.close();}
  await visit(page,text);
  await verify(['close'],closeAdjusted,restored);
  await ready(page,text);
  const conversationAdjusted=await warm(page,true);

  const conversation=chat?/^https:\/\/chatgpt\.com\/c\/[a-z0-9-]+$/:/^https:\/\/gemini\.google\.com\/app\/[a-f0-9]{16}$/;
  await confirm('계정 A에서 비어 있는 시험용 기존 대화로 이동하세요.');
  assert.ok(conversation.test(page.url()));
  assert.equal(await page.locator(selector).evaluate(el=>el.textContent===''),true);
  const other=await pilot(page);
  assert.ok(!other || other.state!=='active' && other.adjusted<=conversationAdjusted);
  await visit(page,text);
  await verify(['conversation'],conversationAdjusted,restored);
  await confirm('별도 시험 계정 B로 전환하고 같은 탭에 빈 새 채팅을 여세요.');
  assert.equal(ctx.pages().length,2);
  prefix='smscheck'+randomUUID();
  await visit(page);
  await ready(page,'');
  const draftA=text;
  text=prefix+'B'+'나'.repeat(3400);
  const b=await warm();
  await page.reload({waitUntil:'domcontentloaded'});
  await page.waitForTimeout(2400);
  await restored();
  await editor(page,url,selector,text,true);
  await page.waitForTimeout(3200);
  await exact(page,'');
  await stored(page,null);
  await confirm('계정 A로 돌아와 같은 탭에 원래 새 채팅을 여세요.');
  assert.equal(ctx.pages().length,2);
  prefix=prefixA;
  text=draftA;
  await visit(page,text);
  await verify(['account'],b,restored);
  await editor(page,url,selector,text,true);
  await page.waitForTimeout(3200);
  await exact(page,'');
  await stored(page,null);

  // Send only a short, known marker after a separate, explicit confirmation.
  await visit(page);
  await ready(page,'');
  await warm();
  await editor(page,url,selector,text,true);
  await page.waitForTimeout(3200);
  await exact(page,'');
  text=prefix+' test';
  await page.keyboard.insertText(text);
  const sendAdjusted=await drain();
  await confirm('계정 A에 표시된 smscheck 시험 문구 한 건을 실제 전송합니다.', 'SEND');
  await exact(page,text);
  await page.keyboard.press('Enter');
  await page.waitForURL(conversation);
  const sent=chat?'[data-message-author-role=user]':'user-query .query-text';
  const cleared=async()=>{
    await page.locator(sent).last().waitFor();
    assert.ok(await page.locator(sent).evaluateAll((nodes,t)=>nodes.some(el=>el.innerText.trim()===t),text));
    assert.equal(await page.locator(selector).evaluate(el=>el.textContent===''),true);
    await stored(page,null);
  };
  await page.waitForTimeout(3000);
  await cleared();
  await page.reload({waitUntil:'domcontentloaded'});
  await page.waitForTimeout(3000);
  await verify(['send'],sendAdjusted,cleared);
  await visit(page);
  await stored(page,null);
  return {cases,idle:{trials:idleTrials,adjusted:0}};
}
