import {firefox} from 'playwright';
import {mkdir,writeFile} from 'node:fs/promises';
import {base,hash} from '../scripts/sources.mjs';
import {geminiRoute} from '../adapters/preview-route.ts';
import {installMeter} from './installed-meter.mjs';

// Export only static asset coordinates and recognized timer shapes.
// The wrapper forwards every timer with its original arguments and return value.
export function geckoProbe(chat){
  const timers=new Map(),original=window.setTimeout;
  let at=-Infinity,observed=0,local=0,put=0;
  addEventListener('input',e=>{if(e.isTrusted)at=performance.now()},true);
  const set=Storage.prototype.setItem,store=IDBObjectStore.prototype.put;
  Storage.prototype.setItem=function(){
    const result=Reflect.apply(set,this,arguments);
    if(this===localStorage)local++;
    return result;
  };
  IDBObjectStore.prototype.put=function(){
    const result=Reflect.apply(store,this,arguments);
    put++;
    return result;
  };
  window.setTimeout=function(fn,delay){
    const result=Reflect.apply(original,this,arguments);
    if(delay===(chat?250:300)&&performance.now()-at<100 && typeof fn==='function'){
      observed++;
      try{
        const frames=(new Error().stack??'').split('\n').slice(1,chat?5:4);
        const site=chat?'https://chatgpt.com/':'https://gemini.gstatic.com/';
        const points=frames.map(frame=>{
          const m=/^([\w.$<>]*)@(https:\/\/[^#\s]+):(\d+):(\d+)$/.exec(frame);
          if(!m || !m[2].startsWith(site))return;
          const url=new URL(m[2]);
          if(chat){
            if(!/^\/cdn\/assets\/(?:[\w.-]+\/)*[\w.-]+\.js$/.test(url.pathname)||url.search)return;
            return url.origin+url.pathname+':'+m[3]+':'+m[4];
          }
          let h=2166136261;
          for(const c of url.pathname)h=Math.imul(h^c.charCodeAt(0),16777619)>>>0;
          return {path:String(h),label:m[1]+':'+m[3]+':'+m[4]};
        });
        const callback=Function.prototype.toString.call(fn);
        if(points.length===(chat?4:3)&&points.every(Boolean)&&
          /^\(\)=>\{(?:[\w$]+\.[\w$]+=void 0;)?[\w$]+\([\w$,]+\)\}$/.test(callback)){
          const [a,b,c,d]=points;
          const rule=chat?{assetBase:site+'cdn/assets/',scheduler:a,update:b,draft:c,callers:[d],callback}:
            a.path===b.path&&a.path===c.path?{assetBase:site,scheduler:a.label,update:b.label,draft:c.label,callers:[a.path],callback}:null;
          if(rule)timers.set(JSON.stringify(rule),rule);
        }
      }catch{ /* A nonstandard timer must still return its native handle. */ }
    }
    return result;
  };
  window.geckoResult=()=>({observed,put,local,rules:[...timers.values()]});
}

async function guest(browser,chat){
  const root=chat?'https://chatgpt.com/':'https://gemini.google.com/app';
  const origin=new URL(root).origin;
  const page=await browser.newPage();
  const row={origin,engine:'firefox',version:browser.version(),source:'guest',eligible:false};
  let step="navigate";
  try{
    await page.goto(root,{waitUntil:'domcontentloaded',timeout:30000});
    step='composer';
    if(geminiRoute(page.url())!==root)return {...row,status:'unsupported-route'};
    const box=page.locator(chat?'#prompt-textarea[contenteditable=true]:visible,textarea#mobile-composer-prompt:visible':'.ql-editor[contenteditable=true]:visible');
    await box.waitFor({timeout:30000});
    row.editor=await box.evaluate(e=>e.isContentEditable?'textbox':'textarea');
    const exact=value=>box.evaluate((e,v)=>(e.value??e.textContent)===v,value);
    if(geminiRoute(page.url())!==root || !await exact(''))return {...row,status:'not-blank'};
    await box.focus();
    step='meter';
    await page.evaluate(installMeter,{origin,chat});
    step='timers';
    await page.evaluate(geckoProbe,chat);
    const marker='smscheck'+Date.now();
    await page.evaluate(m=>window.smsTrial.start(m),marker);
    step='input';
    let text='';
    for(const part of [marker+'한글'.repeat(1700),...'abcdef']){
      if(geminiRoute(page.url())!==root||!await exact(text)||!await box.evaluate(e=>e===document.activeElement))
        return {...row,status:'editor-changed'};
      await page.keyboard.insertText(part);
      text+=part;
      await page.waitForTimeout(380);
    }
    await page.waitForTimeout(1800);
    step='read';
    const result=await page.evaluate(async text=>{
      const exists=!location.hostname.startsWith('chatgpt')||
        (await indexedDB.databases()).some(db=>db.name==='codex-browser-host');
      const sample=exists?await window.smsTrial.sample(text):null;
      return {...window.geckoResult(),commits:sample?.commits??0,match:sample?.commits?sample.match:null,
        pending:sample?.pending??0,failures:sample?.failures??0};
    },text);
    step='cleanup';
    if(geminiRoute(page.url())===root && await exact(text))await box.fill('');
    return {...row,...result,status:row.editor==='textbox'&&result.match&&result.commits>1&&result.rules.length?'needs-review':'insufficient'};
  }catch(e){return {...row,step,error:e.name,status:e.name==='TimeoutError'?'unavailable':'interrupted'}}
  finally{await page.close()}
}

if(import.meta.main){
  const browser=await firefox.launch();
  try{
    const results=[];
    for(const chat of [true,false])results.push(await guest(browser,chat));
    const data=JSON.stringify({results,digest:hash(JSON.stringify(results))},null,2);
    await mkdir('.output',{recursive:true});
    await writeFile('.output/'+base+'-firefox-guest.json',data+'\n');
    console.log(data);
  }finally{await browser.close()}
}
