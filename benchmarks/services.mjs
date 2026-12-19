// Fresh guest contexts only. No Enter, upload, sign-in or saved user profile.
import {inventory,frameProbe} from './assets.mjs';
import {previewCatalog} from '../core/catalog.ts';
import {signatureId} from '../scripts/build-selection.mjs';
import {chromium,firefox} from 'playwright';
import {observePage} from '../.generated/observer.js';
import {base} from '../scripts/sources.mjs';
import {writeFile} from 'node:fs/promises';
const results=[];
const only=process.argv.find(arg=>arg.startsWith('--only='))?.slice(7);
const targets = [
 ['chatgpt.com','/','textarea#mobile-composer-prompt,#prompt-textarea[contenteditable=true]'],
 ['gemini.google.com','/app','rich-textarea [contenteditable=true]'],
 ['chat.deepseek.com','/','textarea'],
 ['grok.com','/','.ProseMirror[contenteditable=true][role=textbox]'],
 ['claude.ai','/new','[contenteditable=true].ProseMirror'],
];
if(only && !targets.some(([host])=>host===only))throw Error('Unknown service');
for (const [engine,type] of [['chrome',chromium],['firefox',firefox]]) {
  const browser=await type.launch({headless:!process.argv.includes('--headed'),...(engine==='chrome'?{channel:'chrome'}:{})});
  try {
    for (const [host,path,selector] of targets) {
      if(only && only!==host)continue;
      if(process.argv.includes('--new') && ['gemini.google.com','chatgpt.com'].includes(host))continue;
      const page=await browser.newPage();
      const result={host,engine,version:browser.version(),status:'editor-unavailable'};
      let probe;
      try {
        const response=await page.goto('https://'+host+path,{waitUntil:'domcontentloaded',timeout:20000});
        result.http=response?.status();
        if(response && !response.ok()){result.status='http-error';continue}
        const editor=page.locator(selector).filter({visible:true});
        await editor.first().waitFor({timeout:22000});
        const url=page.url();
        const same=()=>page.url()===url && new URL(url).origin==='https://'+host;
        if (!same() || await editor.count()!==1 ||
          !await editor.evaluate(e=>!(e.value??e.innerText).trim()) || !await editor.isEditable()) continue;
        const target=previewCatalog.bindings.find(b=>b.policy.browser===engine && new URL(b.policy.url).hostname===host);
        if(target){
          result.assets=(await inventory(page,target.signatures)).map((a,i)=>({...a,signature:signatureId(target.signatures[i])}));
          probe=await page.evaluateHandle(frameProbe,{rules:target.signatures,nativeDelayMs:target.contract.nativeDelayMs});
        }
        await editor.focus({timeout:5000});
        const sample=async (type,task)=>{
          if (!same()) throw Error();
          await page.evaluate('('+observePage+')('+JSON.stringify(host)+',"start")');
          await task();
          await page.waitForTimeout(1800);
          result[type]=await page.evaluate(()=>{
            const s=window[Symbol.for('save-my-ssd.observer.v7')](true);
            return ['indexedDB','localStorage'].map(k=>({puts:s[k].sets,completed:s[k].succeeded,
              failed:s[k].failed,estimated:s.traffic[k].completedBytes,unknown:s.traffic[k].unknown,
              repeats:s.traffic[k].repeats,candidates:s.traffic[k].candidates}));
          });
        };
        await sample('idle',()=>page.waitForTimeout(2500));
        const focused=()=>editor.evaluate(e=>e===document.activeElement);
        if (!await focused()) await editor.focus({timeout:3000});
        if (!await focused() || !same()) continue;
        const exact=expected=>editor.evaluate((el,text)=>(el.value??el.textContent).replaceAll('\u00a0',' ')===text,expected);
        if(!await exact(''))continue;
        let text='test'.repeat(5000);
        await sample('typing',async()=>{
          await page.keyboard.insertText(text);
          for(let i=0;i<10;i++) {
            if(!same() || !await focused() || !await exact(text))throw Error();
            await page.keyboard.insertText('a');
            text+='a';
            await page.waitForTimeout(350);
          }
        });
        if(!same() || !await focused() || !await exact(text))throw Error();
        await editor.press('ControlOrMeta+a');
        await editor.press('Backspace');
        await page.waitForTimeout(300);
        if(!await exact(''))throw Error();
        result.status='measured';
      } catch(e) { result.status=e.name==='TimeoutError'?'timeout':'incomplete'; }
      finally {
        if(probe)result.frames=await probe.evaluate(stop=>stop()).catch(()=>null);
        results.push(result);
        console.log(JSON.stringify(result));await page.close();
      }
    }
  } finally {await browser.close();}
}
await writeFile('.output/'+base+(only?'-'+only:process.argv.includes('--new')?'-new-services':'-services')+'.json',JSON.stringify({source:'guest',eligible:false,results},null,2)+'\n');
