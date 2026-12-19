import {chromium,firefox} from 'playwright';
import {inventory} from './assets.mjs';
import {grant,reviewBindings} from '../core/catalog.ts';
import {geminiRoute} from '../adapters/preview-route.ts';

// Only the digest of public static paths leaves an empty guest page. No input,
// query strings, saved profiles, downloaded rules or account identifiers.
export async function assetDigest(page,bases){
  return page.evaluate(async bases=>{
    const paths=new Set();
    const urls=[...Array.from(document.scripts,s=>s.src),
      ...performance.getEntriesByType('resource').filter(e=>e.initiatorType==='script').map(e=>e.name)];
    for(const src of urls){
      if(!bases.some(base=>src.startsWith(base)))continue;
      const url=new URL(src);
      paths.add(url.origin+url.pathname);
    }
    if(!paths.size)return null;
    const digest=await crypto.subtle.digest('SHA-256',new TextEncoder().encode([...paths].sort().join('\n')));
    return Array.from(new Uint8Array(digest),x=>x.toString(16).padStart(2,'0')).join('');
  },bases);
}

export async function probeSites(){
  const seen={};
  for(const [engine,type] of [['chrome',chromium],['firefox',firefox]]){
    const routes=new Map();
    for(const b of reviewBindings){
      if(b.policy.browser!==engine || b.policy.scope!=='new-chat' ||
         !b.signatures.some(r=>!r.assetBase.includes('/test-fixture/')))continue;
      if(!routes.has(b.policy.url))routes.set(b.policy.url,[]);
      routes.get(b.policy.url).push(b);
    }
    if(!routes.size)continue;
    const browser=await type.launch(engine==='chrome'?{channel:'chrome'}:{});
    try{
      for(const [url,bindings] of routes){
        const page=await browser.newPage();
        try{
          const res=await page.goto(url,{waitUntil:'domcontentloaded',timeout:25000});
          if(!res?.ok())throw Error();
          await page.waitForTimeout(3500);
          if(geminiRoute(page.url())!==url)throw Error();
          for(const b of bindings){
            const rules=b.signatures.filter(r=>!r.assetBase.includes('/test-fixture/'));
            const found=await inventory(page,rules);
            const digest=await assetDigest(page,[...new Set(rules.map(r=>r.assetBase))]);
            const matches=found.flatMap((r,i)=>r.status==='assets-present'?[i]:[]);
            seen[grant(b.policy)]={digest,matches,status:!digest?'unknown':matches.length?'assets-present':'review-needed'};
          }
        }catch{
          for(const b of bindings)seen[grant(b.policy)]={status:'unavailable'};
        }finally{await page.close()}
      }
    }finally{await browser.close()}
  }
  return seen;
}
