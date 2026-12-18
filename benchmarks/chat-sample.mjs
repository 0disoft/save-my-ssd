import {chatMeter} from './chat-meter.mjs';
import {grant} from '../core/catalog.ts';
import {previewGroups} from '../scripts/preview-catalog.mjs';
import {cadence} from '../scripts/trials.mjs';

const root='https://chatgpt.com/';
const selector='div.ProseMirror[contenteditable=true]';
export async function chatSample(page,active,interval,inputs){
  const gaps=cadence(interval,inputs);
  const {observe}=await import('../.generated/preview-observer.js');
  const binding=previewGroups.find(g=>g.origin==='https://chatgpt.com')?.items[0];
  if(!binding || page.url()!==root)throw Error('No matching new chat');
  const key='trial'+crypto.randomUUID(),marker='smscheck'+Date.now();
  const box=page.locator(selector);
  const exact=expected=>box.evaluate((el,{expected,root})=>location.href===root &&
    document.activeElement===el && !el.querySelector('img,video,[contenteditable=false]') &&
    (el.innerText===expected || (!expected && el.innerText==='\n')),{expected,root});
  await box.focus();
  if(!await exact('') || await page.evaluate(()=>!!window[Symbol.for('save-my-ssd.observer.v7')]))
    throw Error('Existing observer or nonempty editor');
  let expected=marker+'한글'.repeat(1650);
  const stats=action=>page.evaluate(({action,key,expected})=>window[key](action,expected),{key,action,expected});
  await page.evaluate(chatMeter,{key,marker});
  let started=false;
  try{
    const args=['chatgpt.com','start',active?grant(binding.policy):null,'https:',true,null,true,null,true,binding.contract.allowedDelaysMs[1]];
    started=!!await page.evaluate('('+observe.toString()+')(...'+JSON.stringify(args)+')');
    if(!started || !await exact(''))throw Error('Trial unavailable');
    await page.keyboard.insertText(expected);
    await page.waitForTimeout(1500);
    if(!(await stats('check')).match)throw Error('Initial value missing');
    await stats('reset');
    for(let i=0;i<inputs;i++){
      if(!await exact(expected))throw Error('Draft changed');
      const start=performance.now();
      await page.keyboard.insertText('a');
      expected+='a';
      if(i<gaps.length)await page.waitForTimeout(Math.max(0,gaps[i]+start-performance.now()));
    }
    await page.waitForTimeout(1500);
    const first=await stats('check');
    const time=performance.now();
    await page.waitForTimeout(3000);
    const late=await stats('check');
    if(!await exact(expected)||late.starts.length!==inputs)throw Error('Unexpected edits');
    return {active,inputs,interval,starts:late.starts,firstMatch:first.match,lateMatch:late.match,
      firstCommits:first.writes,lateCommits:late.writes,lateDelayMs:Math.round(performance.now()-time),
      commits:late.writes,promptBytes:late.bytes,failures:late.failures,adjusted:late.adjusted,
      pending:late.pending+late.timers,mismatches:Number(!first.match)+Number(!late.match)};
  }finally{
    try{
      if(started)await page.evaluate(()=>{window[Symbol.for('save-my-ssd.observer.v7')]?.(true)});
      if(await exact(expected)){
        await box.evaluate((el,{expected,root})=>{
          if(location.href!==root || document.activeElement!==el || el.innerText!==expected)return;
          const range=document.createRange();
          range.selectNodeContents(el);
          getSelection().removeAllRanges();
          getSelection().addRange(range);
          document.execCommand('delete');
        },{expected,root});
        await page.waitForTimeout(1500);
        if(!await exact('') || (await stats('check')).records)throw Error('Cleanup incomplete');
      }else throw Error('Changed draft left untouched');
    }finally{
      await page.evaluate(k=>window[k]?.('stop'),key);
    }
  }
}
