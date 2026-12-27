import assert from 'node:assert/strict';
import {previewRoute} from '../adapters/preview-route.ts';
import {files,positiveGrowth} from './profile.mjs';
import {processSample,transferDelta} from './process.mjs';

export const pilot=page=>page.evaluate(()=>window[Symbol.for('save-my-ssd.observer.v7')]?.(false)?.pilot);

export async function editor(page,url,selector,expected='',clear=false){
  assert.ok(previewRoute(page.url())===url,'Trial route changed');
  await page.locator(selector).waitFor({state:'visible'});
  const ok=await page.evaluate(({selector,expected,clear})=>{
    const el=document.querySelector(selector);
    if(!el || !el.isContentEditable || el.querySelector('img,video,audio,[contenteditable=false]') ||
      el.textContent!==expected || (expected && el.innerText!==expected))return false;
    if(!expected)el.focus();
    if(document.activeElement!==el)return false;
    if(clear && expected){
      const range=document.createRange();
      range.selectNodeContents(el);
      const s=getSelection();
      s.removeAllRanges();
      s.addRange(range);
      return document.execCommand('delete');
    }
    return true;
  },{selector,expected,clear});
  assert.ok(ok,'Unexpected composer contents or focus');
}

async function cost(cdp,profile){
  const [sizes,os,{processInfo}]=await Promise.all([
    files(profile),processSample(),cdp.send('SystemInfo.getProcessInfo')
  ]);
  return {sizes,os,cpu:new Map(processInfo.map(p=>[p.id,p.cpuTime]))};
}

export async function sample({page,cdp,profile,selector,url,fixture,active,interval,last}){
  await editor(page,url,selector);
  const idle=await pilot(page);
  if(active){
    assert.equal(idle?.targetOnly,true);
    assert.equal(idle.adjusted,0);
  }else assert.equal(idle,undefined);
  const marker='smscheck'+Date.now();
  const before=await cost(cdp,profile);
  await page.evaluate(m=>window.smsTrial.start(m),marker);
  const startedAt=Date.now(),times=[];
  let text='',next=performance.now();
  const read=()=>page.evaluate(value=>window.smsTrial.sample(value),text);
  try{
    for(let i=0;i<=interval.length;i++){
      if(i)await page.waitForTimeout(Math.max(0,next-performance.now()));
      await editor(page,url,selector,text);
      const chunk=i?'a':marker+'한글'.repeat(1700);
      const t=performance.now();
      await page.keyboard.insertText(chunk);
      times.push(Math.ceil(performance.now()-t));
      text+=chunk;
      next=t+interval[i];
    }
    await page.waitForTimeout(fixture?1100:2400);
    const first=await read();
    const firstPilot=await pilot(page);
    const then=performance.now();
    await page.waitForTimeout(fixture?250:3100);
    const late=await read();
    const lateDelayMs=Math.floor(performance.now()-then);
    const state=await pilot(page);
    const after=await cost(cdp,profile);
    await editor(page,url,selector,text);
    if(active)assert.ok(state?.targetOnly);
    else assert.equal(state,undefined);
    const pending=late.pending+(state?.pending??0);
    const mismatches=Number(!first.match)+Number(!late.match);
    if(mismatches || pending || first.pending || firstPilot?.pending || late.failures || !late.commits)throw Error('Draft verification failed');
    if(last)await last(read);
    let cpuSeconds=0;
    for(const [id,time] of after.cpu)if(before.cpu.has(id))cpuSeconds+=Math.max(0,time-before.cpu.get(id));
    return {tabs:1,kib:10,version:page.context().browser().version(),startedAt,interval,
      inputs:interval.length+1,commits:late.commits,promptBytes:late.promptBytes,adjusted:state?.adjusted??0,failures:late.failures,
      mismatches,cpuSeconds,osWriteTransferBytes:transferDelta(before.os,after.os),
      profileGrowth:positiveGrowth(before.sizes,after.sizes),inputP95Ms:times.sort((a,b)=>a-b)[Math.ceil(times.length*.95)-1],
      callers:late.callers,drained:first.callers===late.callers && first.pending===0 && late.pending===0 &&
        (!active || [firstPilot,state].every(p=>p?.confirmed===true && p.pending===0 && p.state==='active')),
      starts:late.starts,firstMatch:first.match,lateMatch:late.match,firstCommits:first.commits,
      lateCommits:late.commits,pending,lateDelayMs};
  }finally{
    if(text){
      await editor(page,url,selector,text,true);
      await page.waitForTimeout(fixture?600:3200);
      await editor(page,url,selector);
    }
  }
}
