// All matching stays on the page. Return counts and fixed field names only.
export async function inventory(page,rules) {
  return page.evaluate(rules=>{
    const loaded=new Set([...Array.from(document.scripts,s=>s.src),
      ...performance.getEntriesByType('resource').map(e=>e.name)]);
    return rules.map(({scheduler,update,draft,callers,assetBase})=>{
      const local=[...loaded].filter(url=>url.startsWith(assetBase));
      const digests=callers.every(c=>/^\d+$/.test(c));
      const strip=s=>s.replace(/:\d+:\d+$/,'');
      const expected=new Set(digests?callers:[scheduler,update,draft,...callers].map(strip));
      const available=digests?new Set(local.flatMap(src=>{
        try{
          const url=new URL(src);
          if(url.origin+'/'!==assetBase||url.hash)return [];
          let h=2166136261;
          for(const c of url.pathname)h=Math.imul(h^c.charCodeAt(0),16777619)>>>0;
          return [String(h)];
        }catch{return []}
      })):loaded;
      const found=[...expected].filter(value=>available.has(value)).length;
      return {expected:expected.size,found,status:found && found===expected.size?'assets-present':
        local.length?'review-needed':'unknown'};
    });
  },rules);
}

// Isolated developer fixtures only. A call-site change never updates a rule.
// Skip callback source entirely and never export stack strings.
export function frameProbe({rules,nativeDelayMs}){
  const counts=rules.map(()=>({timers:0,scheduler:0,update:0,draft:0,caller:0}));
  const original=window.setTimeout;
  const proxy=new Proxy(original,{apply(fn,receiver,args){
    const result=Reflect.apply(fn,receiver,args);
    if(args[1]===nativeDelayMs){
      try{
        const frames=new Error().stack.split('\n').slice(1,16).map(f=>f.trim());
        rules.forEach((r,i)=>{
          const c=counts[i];
          if(c.timers>=10000 || !frames.some(f=>f.includes(r.assetBase)))return;
          c.timers++;
          const matches=(frame,tag)=>{
            if(!frame)return false;
            if(tag.startsWith(r.assetBase))return frame.endsWith('('+tag+')')||frame.endsWith('@'+tag);
            const n=tag.indexOf(':');
            return frame.startsWith('at '+tag.slice(0,n)+' ('+r.assetBase)&&frame.endsWith(tag.slice(n)+')');
          };
          const j=frames.findIndex(f=>matches(f,r.scheduler));
          if(j<0)return;
          c.scheduler++;
          if(!matches(frames[j+1],r.update))return;
          c.update++;
          if(!matches(frames[j+2],r.draft))return;
          c.draft++;
          if(r.callers.every(t=>/^\d+$/.test(t))){
            // Gemini identifies the script shared by all three frames by path.
            const source=(frame,tag)=>frame.slice(frame.indexOf(r.assetBase),-1-tag.slice(tag.indexOf(':')).length);
            const src=source(frames[j],r.scheduler);
            if(source(frames[j+1],r.update)!==src || source(frames[j+2],r.draft)!==src)return;
            const url=new URL(src);
            if(url.origin+'/'!==r.assetBase || url.href!==src || url.hash)return;
            let h=2166136261;
            for(const ch of url.pathname)h=Math.imul(h^ch.charCodeAt(0),16777619)>>>0;
            if(r.callers.includes(String(h)))c.caller++;
          }else if(r.callers.some(t=>matches(frames[j+3],t)))c.caller++;
        });
      }catch{ /* Never interfere with site timers. */ }
    }
    return result;
  }});
  window.setTimeout=proxy;
  return ()=>{
    const intact=window.setTimeout===proxy;
    if(intact)window.setTimeout=original;
    return {intact,counts};
  };
}
