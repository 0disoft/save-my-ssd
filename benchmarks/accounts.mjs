// Interactive baseline only. No credentials, real IDs, URLs or draft text in output.
import {geminiIsolation} from './gemini-isolation.mjs';
import {conversationTrial} from './conversation.mjs';
import {createInterface} from 'node:readline/promises';
import {chromium,firefox} from 'playwright';
import {routeKey,conversationUrl} from '../adapters/conversation.ts';
const engine=process.argv[2];
if(!['chrome','firefox'].includes(engine)||!process.stdin.isTTY) throw Error('Interactive Chrome or Firefox required');
const gemini=process.argv.includes('--gemini');
const root=gemini?'https://gemini.google.com/app':'https://chatgpt.com/';
if(gemini && process.argv.includes('--compare'))throw Error('Gemini thread storage ownership unverified');
const isolation=process.argv.includes('--new-chat');
if(isolation && (engine!=='chrome' || process.argv.includes('--send') || !gemini && !process.argv.includes('--compare')))
  throw Error('Use chrome --new-chat with --gemini or --compare, without sending');
const browser=await (engine==='chrome'?chromium:firefox).launch({headless:false,...(engine==='chrome'?{channel:'chrome'}:{})});
const control=createInterface({input:process.stdin,output:process.stdout});
const result={engine,service:gemini?'gemini':'chatgpt',source:'manual-baseline',eligible:false};
try {
  const page=await browser.newPage();
  await page.goto(root,{waitUntil:'domcontentloaded'});
  async function confirm(label){
    if(await control.question(label+' [YES] ')!=='YES') throw Error();
  }
  if(isolation){
    result.scope='new-chat';
    if(gemini)Object.assign(result,await geminiIsolation(page,confirm));
    else{
      const {chatSample}=await import('./chat-sample.mjs');
      await confirm('Open a blank ChatGPT new chat in a test account. Compare temporary drafts without sending?');
      result.source='direct-preview';
      result.runs=[];
      for(const interval of [150,[380,380,150,150,323,150,380,380,150,150,323]]){
        for(const active of Array.isArray(interval)?[true,false]:[false,true]){
          const sample=await chatSample(page,active,interval,12);
          result.runs.push(sample);
          if(sample.mismatches || sample.pending!==0 || sample.failures)throw Error('Unsafe result');
        }
      }
    }
  }else{
    const box=page.locator('textarea:visible,[contenteditable=true]:visible');
    async function exact(text) {
      await box.waitFor({timeout:15000});
      await page.waitForTimeout(1800);
      return box.evaluate((el,t)=>(el.value??el.innerText).trim()===t,text);
    }
    await confirm('Log into test account A and open a disposable existing chat with an empty composer.');
    const url=page.url();
    if((gemini?!/^https:\/\/gemini\.google\.com\/app\/[a-f0-9]{16}$/.test(url):routeKey(url)!==conversationUrl) || !await exact('') || page.url()!==url) throw Error();
    if(process.argv.includes('--compare')){
      await confirm('Compare baseline and adaptive drafts in this blank test chat? No trial text is sent.');
      result.runs=[];
      for (const active of [false,true]){
        const row=await conversationTrial(page,engine,active);
        result.runs.push(row);
        if(!row.valid || page.url()!==url || !await exact('')) throw Error();
      }
    }
    const marker='SSD trial '+crypto.randomUUID();
    await box.fill(marker);
    if(!await exact(marker)||page.url()!==url) throw Error();
    await page.reload({waitUntil:'domcontentloaded'});
    result.reload=await exact(marker)&&page.url()===url;
    if(!result.reload) throw Error();
    await confirm('Switch to test account B and open a blank new chat.');
    result.account=await exact('')&&page.url()===root;
    if(!result.account) throw Error();
    await confirm('Switch back to A and reopen the same disposable chat.');
    result.restore=await exact(marker)&&page.url()===url;
    if(!result.restore) throw Error();
    if(process.argv.includes('--send')){
      await confirm('Send the test marker to this disposable chat?');
      if(!await exact(marker)||page.url()!==url) throw Error();
      await box.press('Enter');
      await page.waitForTimeout(5000);
      result.sent=await page.locator(gemini?'user-query .query-text':'[data-message-author-role=user]').evaluateAll((els,m)=>els.some(e=>e.innerText.trim()===m),marker);
      if(!result.sent) throw Error();
    } else {
      if(page.url()!==url || !await exact(marker))throw Error();
      await box.fill('');
    }
    if(!await exact('')||page.url()!==url) throw Error();
    await page.reload({waitUntil:'domcontentloaded'});
    result.cleared=await exact('')&&page.url()===url;
    if(!result.cleared) throw Error();
  }
} catch { result.incomplete=true;process.exitCode=1; }
finally { console.log(JSON.stringify(result));control.close();await browser.close(); }
