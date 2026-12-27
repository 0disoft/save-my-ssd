// Runs in the disposable page. Only counts and equality flags cross this boundary.
export function installMeter({origin,chat,callers=[]}){
  if(window!==top || location.origin!==origin)return;
  const atom='codex.browser.persistedAtomState',name='codex-browser-host';
  const seen=new WeakSet(),starts=[];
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
    // Observe the two reviewed scheduling frames. Never replace a site callback.
    const timer=window.setTimeout;
    if(callers.length===2)window.setTimeout=function(fn,ms){
      if(marker && mask!==3 && typeof fn==='function' && arguments.length===2 &&
        window.event?.type && ['input','prosemirrorDispatchTransaction'].includes(window.event.type)){
        const stack=new Error().stack??'';
        for(let i=0;i<2;i++)if(stack.includes(callers[i]))mask|=1<<i;
      }
      return Reflect.apply(timer,this,arguments);
    };
    const put=IDBObjectStore.prototype.put;
    IDBObjectStore.prototype.put=function(value,key){
      const req=Reflect.apply(put,this,arguments);
      const tx=req.transaction;
      if(marker && key===atom && this.name==='records' && tx.db.name===name &&
        !seen.has(tx)){
        const [prompt]=texts(value);
        if(!prompt)return req;
        const bytes=new TextEncoder().encode(prompt).length;
        seen.add(tx);
        pending++;
        tx.addEventListener('complete',()=>{pending--;commits++;promptBytes+=bytes},{once:true});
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
      const values=texts(await read());
      return {callers:mask,promptBytes,commits,pending,failures,starts,match:values.length>0 && values.every(v=>v===expected)};
    }
  };
}
