// Fresh guest contexts only. No Enter, upload, sign-in or saved user profile.
import {inventory,frameProbe} from './assets.mjs';
import {previewCatalog} from '../core/catalog.ts';
import {signatureId} from '../scripts/build-selection.mjs';
import {chromium,firefox} from 'playwright';
import {observePage} from '../.generated/observer.js';
const targets = [
 ['gemini.google.com','/app','rich-textarea [contenteditable=true]'],
 ['chat.deepseek.com','/','textarea'],
 ['grok.com','/','textarea,[contenteditable=true][role=textbox]'],
 ['claude.ai','/new','[contenteditable=true].ProseMirror'],
];
for (const [engine,type] of [['chrome',chromium],['firefox',firefox]]) {
  const browser=await type.launch({headless:false,...(engine==='chrome'?{channel:'chrome'}:{})});
  try {
    for (const [host,path,selector] of targets) {
      const page=await browser.newPage();
      const result={host,engine,version:browser.version(),status:'editor-unavailable'};
      let probe;
      try {
        await page.goto('https://'+host+path,{waitUntil:'domcontentloaded',timeout:20000});
        const editor=page.locator(selector).filter({visible:true});
        await editor.first().waitFor({timeout:8000});
        const same=()=>new URL(page.url()).origin==='https://'+host;
        if (!same() || await editor.count()!==1 ||
          !await editor.evaluate(e=>!(e.value??e.innerText).trim()) || !await editor.isEditable()) continue;
        const target=previewCatalog.bindings.find(b=>b.policy.browser===engine && new URL(b.policy.url).hostname===host);
        if(target){
          result.assets=(await inventory(page,target.signatures)).map((a,i)=>({...a,signature:signatureId(target.signatures[i])}));
          probe=await page.evaluateHandle(frameProbe,{rules:target.signatures,nativeDelayMs:target.contract.nativeDelayMs});
        }
        await editor.click({timeout:3000});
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
        await sample('typing',async()=>{
          await page.keyboard.insertText('test '.repeat(4000));
          for(let i=0;i<10;i++) {
            if(!same() || !await focused()) throw Error();
            await page.keyboard.insertText('a');
            await page.waitForTimeout(350);
          }
        });
        if (same() && await focused()) {
          await editor.press('ControlOrMeta+a');
          await editor.press('Backspace');
        }
        result.status='measured';
      } catch(e) { result.status=e.name==='TimeoutError'?'timeout':'incomplete'; }
      finally {
        if(probe)result.frames=await probe.evaluate(stop=>stop()).catch(()=>null);
        console.log(JSON.stringify(result));await page.close();
      }
    }
  } finally {await browser.close();}
}
