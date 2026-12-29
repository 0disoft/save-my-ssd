// Runs in the disposable page. Only counts and equality flags cross this boundary.
export function installMeter({origin,chat,callers=[]}){
  if(window!==top || location.origin!==origin)return;
  const atom='codex.browser.persistedAtomState',name='codex-browser-host';
  const seen=new WeakSet(),starts=[];
  const timers=[new Set(),new Set()];
  let finalCommits=0, editor;
  let mask=0,marker,owner,promptBytes=0,commits=0,pending=0,failures=0;
  function texts(record){
    const found=[];
    function walk(v,n){
      if(typeof v==='string' && marker && v.startsWith(marker))found.push(v);
      if(n && v && typeof v==='object')for(const child of Object.values(v))walk(child,n-1);
    }
    if(chat){
      for(const field of ['composer-prompt-drafts-v2','chatgpt-conversation-prompt-drafts-v2'])
        walk(record?.[field],6);
    }else{
      try{walk(JSON.parse(record),6)}catch{walk(record,0)}
    }
    return found;
  }
  if(chat){
    // Track the first timer on each reviewed stack per edit, not the scheduler's
    // subsequent quiet-time alarm. Preserve native handles and cancellation.
    if(callers.length===2){
      const timer=window.setTimeout, cancel=window.clearTimeout;
      window.setTimeout=function(fn,ms){
        if(marker && mask!==3 && typeof fn==='function' && arguments.length===2 &&
          ['input','prosemirrorDispatchTransaction'].includes(window.event?.type)){
          const stack=new Error().stack??'';
          const lane=callers.findIndex(frame=>stack.includes(frame));
          if(lane>=0 && !(mask & (1<<lane))){
            const active=timers[lane];
            const id=Reflect.apply(timer,this,[function(...args){
              active.delete(id);
              return Reflect.apply(fn,this,args);
            },ms]);
            active.add(id);
            mask|=1<<lane;
            return id;
          }
        }
        return Reflect.apply(timer,this,arguments);
      };
      window.clearTimeout=function(id){
        const result=Reflect.apply(cancel,this,arguments);
        for(const active of timers)active.delete(id);
        return result;
      };
    }
    const put=IDBObjectStore.prototype.put;
    IDBObjectStore.prototype.put=function(value,key){
      const req=Reflect.apply(put,this,arguments);
      const tx=req.transaction;
      if(marker && key===atom && this.name==='records' && tx.db.name===name &&
        !seen.has(tx)){
        const values=texts(value), [prompt]=values;
        if(!prompt)return req;
        const revision=starts.length;
        const current=values.every(text=>text===editor?.textContent);
        const bytes=new TextEncoder().encode(prompt).length;
        seen.add(tx);
        pending++;
        tx.addEventListener('complete',()=>{
          pending--;commits++;promptBytes+=bytes;
          if(current && revision===starts.length)finalCommits++;
        },{once:true});
        tx.addEventListener('abort',()=>{pending--;failures++},{once:true});
      }
      return req;
    };
  }else{
    const set=Storage.prototype.setItem;
    Storage.prototype.setItem=function(key,value){
      const target=marker && this===localStorage && /^gemini_chat_drafts_\d{1,32}$/.test(key) && texts(value)[0];
      try{Reflect.apply(set,this,arguments)}catch(e){if(target)failures++;throw e}
      if(target){
        if(owner && owner!==key)failures++;
        owner=key;
        promptBytes+=new TextEncoder().encode(target).length;
        commits++;
      }
    };
  }
  addEventListener('input',e=>{
    if(marker && e.isTrusted && e.target===document.activeElement){
      // A previous edit cannot stand in for a missing caller on the last edit.
      mask=0;
      finalCommits=0;
      editor=e.target;
      starts.push(Math.round(performance.now()));
    }
  },true);
  async function read(){
    if(!chat)return owner?localStorage.getItem(owner):null;
    return new Promise((resolve,reject)=>{
      const open=indexedDB.open(name);
      open.onupgradeneeded=()=>open.transaction.abort();
      open.onerror=()=>reject(Error('Unknown database'));
      open.onsuccess=()=>{
        const db=open.result;
        try{
          const get=db.transaction('records').objectStore('records').get(atom);
          get.onsuccess=()=>resolve(get.result);
          get.onerror=()=>reject(Error('Read failed'));
        }catch(e){reject(e)}finally{db.close()}
      };
    });
  }
  window.smsTrial={
    start(value){marker=value},
    readOwnerNow(expected){
      if(chat || !owner)return false;
      const values=texts(localStorage.getItem(owner));
      return values.length>0 && values.every(value=>value===expected);
    },
    async restored(prefix,expected){
      marker=prefix;
      const values=[];
      if(chat)values.push(...texts(await read()));
      else for(const key of Object.keys(localStorage)){
        if(/^gemini_chat_drafts_\d{1,32}$/.test(key))values.push(...texts(localStorage.getItem(key)));
      }
      return expected===null?!values.length:values.length>0 && values.every(v=>v===expected);
    },
    async sample(expected){
      // A callback may fire while the read is queued behind an IndexedDB write.
      const queued=timers.map(t=>t.size);
      const values=texts(await read());
      return {callers:mask,...(chat && callers.length===2 ? {timers:timers.map((t,i)=>Math.max(queued[i],t.size)),finalCommits} : {}),promptBytes,commits,pending,failures,starts,match:values.length>0 && values.every(v=>v===expected)};
    }
  };
}
