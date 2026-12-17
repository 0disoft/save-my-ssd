// Direct developer trials only. Return counts and equality flags, never draft
// text, record keys or account identifiers. Reads stay inside the page.
export async function chatMeter({key,marker}){
  if(location.href!=='https://chatgpt.com/' || key in window || !/^smscheck\d+$/.test(marker))
    throw Error('Wrong trial context');
  const name='codex-browser-host',store='records',atom='codex.browser.persistedAtomState';
  if(!(await indexedDB.databases()).some(d=>d.name===name && d.version===1))throw Error('Unknown storage');
  const db=await new Promise((resolve,reject)=>{
    const req=indexedDB.open(name);
    req.onupgradeneeded=()=>req.transaction.abort();
    req.onerror=()=>reject(Error('Storage unavailable'));
    req.onsuccess=()=>resolve(req.result);
  });
  const proto=IDBObjectStore.prototype,original=proto.put;
  const starts=[];
  let writes=0,bytes=0,failures=0,pending=0;
  function prompts(record){
    const values=[];
    function walk(v,depth){
      if(typeof v==='string' && v.startsWith(marker))values.push(v);
      if(depth && v && typeof v==='object')for(const child of Object.values(v))walk(child,depth-1);
    }
    for(const field of ['composer-prompt-drafts-v2','chatgpt-conversation-prompt-drafts-v2'])
      walk(record?.[field],6);
    return values;
  }
  const seen=new WeakSet();
  function put(value,id){
    const req=Reflect.apply(original,this,arguments);
    try{
      const tx=req.transaction;
      if(id===atom && this.name===store && tx.db.name===name && !seen.has(tx)){
        const texts=prompts(value);
        if(texts.length){
          seen.add(tx);
          pending++;
          const size=new TextEncoder().encode(texts[0]).length;
          tx.addEventListener('complete',()=>{pending--;writes++;bytes+=size},{once:true});
          tx.addEventListener('abort',()=>{pending--;failures++},{once:true});
        }
      }
    }catch{failures++}
    return req;
  }
  const input=e=>{if(e.isTrusted)starts.push(Math.round(performance.now()))};
  function stop(){
    clearTimeout(watch);
    if(proto.put===put)proto.put=original;
    document.removeEventListener('beforeinput',input,true);
    db.close();
    delete window[key];
  }
  const watch=setTimeout(stop,60000);
  db.onversionchange=stop;
  proto.put=put;
  document.addEventListener('beforeinput',input,true);
  window[key]=async(action,expected)=>{
    if(action==='stop')return stop();
    if(action==='reset'){
      if(pending||failures)throw Error('Unsettled baseline');
      writes=bytes=starts.length=0;
      return;
    }
    const texts=await new Promise((resolve,reject)=>{
      const req=db.transaction(store).objectStore(store).get(atom);
      req.onsuccess=()=>resolve(prompts(req.result));
      req.onerror=()=>reject(Error('Read failed'));
    });
    const {adjusted,state,reason,pending:timers,confirmed}=window[Symbol.for('save-my-ssd.observer.v7')]?.(false)?.pilot??{};
    return {writes,bytes,failures,pending,timers,adjusted,state,reason,confirmed,
      starts:starts.map(t=>t-starts[0]),records:texts.length,
      match:texts.length>0 && texts.every(text=>text===expected)};
  };
}
