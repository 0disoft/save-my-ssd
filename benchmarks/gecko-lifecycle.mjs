import {readFile,writeFile,rm} from 'node:fs/promises';
import {base,hash,pkg} from '../scripts/sources.mjs';
import {existsSync} from 'node:fs';
import {join} from 'node:path';
import assert from 'node:assert/strict';
import {setTimeout as delay} from 'node:timers/promises';
import {build} from 'rolldown';
import {openFirefox} from '../tests/firefox.mjs';
import {observePage} from '../.generated/observer.js';

// Fresh readers inspect persisted data. A restored DOM or a timer count alone
// is not evidence that a final transaction reached storage.
async function records(){
  const db=await new Promise((resolve,reject)=>{
    const req=indexedDB.open('codex-browser-host',1);
    req.onupgradeneeded=()=>req.result.createObjectStore('records');
    req.onsuccess=()=>resolve(req.result);
    req.onerror=()=>reject(req.error);
  });
  return db;
}
async function persisted(web){
  if(web)return localStorage.getItem('gemini_chat_drafts_1');
  const db=await records();
  try{
    const req=db.transaction('records').objectStore('records').get('codex.browser.persistedAtomState');
    return await new Promise((resolve,reject)=>{
      req.onsuccess=()=>resolve(req.result?.['composer-prompt-drafts-v2'].text);
      req.onerror=()=>reject(req.error);
    });
  }finally{db.close()}
}

async function measure(t){
  const rows=[];
  // Playwright's patched Firefox can keep background documents visible.
  // Prefer a stock build for visibility, never manufacture lifecycle events.
  const executable=process.env.FIREFOX_BIN || [
    process.env.ProgramFiles && join(process.env.ProgramFiles,'Mozilla Firefox','firefox.exe'),
    '/usr/bin/firefox','/Applications/Firefox.app/Contents/MacOS/firefox'
  ].find(p=>p && existsSync(p));
  const {run,origin,send,navigate,page,evaluate}=await openFirefox(t,true,undefined,executable);
  const {output}=await build({input:'adapters/firefox-runtime.ts',write:false,tsconfig:false,
    output:{format:'iife',name:'trial',minify:true}});
  const inject=`async function(origin,web,marker){
    if(location.origin!==origin||location.hostname!=='127.0.0.1')throw Error('Expected loopback');
    ${output[0].code}
    ${records}
    document.body.innerHTML='<div contenteditable="true" role="textbox"></div>';
    const box=document.querySelector('div');
    const db=web?null:await records();
    const save=()=>{
      const text=marker+box.textContent;
      if(web)return localStorage.setItem('gemini_chat_drafts_1',text);
      const tx=db.transaction('records','readwrite');
      tx.objectStore('records').put({'composer-prompt-drafts-v2':{text},
        'chatgpt-conversation-prompt-drafts-v2':{pad:'x'.repeat(80000)}},'codex.browser.persistedAtomState');
      return new Promise((resolve,reject)=>{tx.oncomplete=()=>resolve();tx.onabort=()=>reject(tx.error)});
    };
    function saveFixture(){save()}
    const match=(_,fn)=>fn===saveFixture.toString();
    const native=setTimeout;
    let timer;
    box.oninput=()=>{clearTimeout(timer);timer=setTimeout(saveFixture,web?300:250)};
    window.link=()=>({enable:true,route:location.href,
      timing:web?[300,600,900,3000,4096,2400,8,12,6000,'debounce']:undefined,
      create:web?trial.guarded(location.href,trial.webFixture(match)):trial.gecko(location.href,undefined,match)});
    (${observePage})(location.host,'start',null,'http:',true,null,true,'link',true);
    await save();await save();
    box.focus();
    window.statusOfTrial=()=>{
      const pilot=window[Symbol.for('save-my-ssd.observer.v7')]?.(false).pilot;
      return [pilot?.state,pilot?.pending,pilot?.adjusted,setTimeout===native];
    };
    return true;
  }`;
  const readerId=await run('browser.tabs.create({url:"'+origin+'/reader",active:false}).then(t=>t.id)');
  const reader=(await send('browsingContext.getTree')).contexts.find(c=>c.context!==page).context;
  await navigate(reader,origin+'/reader');
  for(const web of [false,true])for(const action of ['background','reload','back','close','tabs','settled-close']){
    t.diagnostic((web?'web':'idb')+' '+action);
    const marker=(web?'w':'i')+action+'x'.repeat(4200);
    const tab=await run('browser.tabs.create({url:"'+origin+'/before",active:true}).then(t=>t.id)');
    const {context}=(await send('browsingContext.getTree')).contexts.find(c=>c.context!==page&&c.context!==reader);
    await navigate(context,origin+'/before');
    await navigate(context,origin+'/editor');
    assert.ok(await run('browser.scripting.executeScript({target:{tabId:'+tab+'},world:"MAIN",func:'+inject+
      ',args:'+JSON.stringify([origin,web,marker])+'}).then(r=>r[0].result)'));
    const state=async()=>JSON.parse(await evaluate(context,'JSON.stringify(statusOfTrial())'));
    for(let i=0;i<60&&(await state())[0]!=='active';i++)await delay(50);
    assert.equal((await state())[0],'active');
    for(const c of 'ab'){
      await send('input.performActions',{context,actions:[{type:'key',id:'typing',actions:[
        {type:'keyDown',value:c},{type:'keyUp',value:c}]}]});
      if(c==='a')await delay(web?360:100);
    }
    const [,pending,adjusted]=await state();
    assert.ok(pending===1 && adjusted>0,action+' requires an adjusted save in flight');
    if(action==='settled-close'){
      for(let i=0;i<60 && !await evaluate(context,"window[Symbol.for('save-my-ssd.observer.v7')](false).pilot.confirmed");i++)await delay(50);
      assert.equal(await evaluate(context,"window[Symbol.for('save-my-ssd.observer.v7')](false).pilot.confirmed"),true);
    }
    if(action==='tabs'){
      // A second observer announces its presence through the browser's
      // actual cross-tab channel. Do not move focus or change the draft.
      const monitor=`function(origin){
        if(location.origin!==origin||location.hostname!=='127.0.0.1')throw Error('Expected loopback');
        ${output[0].code}
        window.link=()=>({enable:false,route:location.href,create:trial.gecko(location.href)});
        (${observePage})(location.host,'start',null,'http:',true,null,true,'link',true);
        return true;
      }`;
      assert.ok(await run('browser.scripting.executeScript({target:{tabId:'+readerId+'},world:"MAIN",func:'+monitor+',args:'+JSON.stringify([origin])+'}).then(r=>r[0].result)'));
      for(let i=0;i<40&&(await state())[0]!=='paused';i++)await delay(50);
      const [status,left,,restored]=await state();
      assert.deepEqual([status,left,restored],['paused',0,true]);
      assert.equal(await evaluate(context,"window[Symbol.for('save-my-ssd.observer.v7')](false).pilot.reason"),'conflict');
      await evaluate(reader,"window[Symbol.for('save-my-ssd.observer.v7')](true);true");
    }else if(action==='background'){
      assert.ok(await run('browser.tabs.update('+readerId+',{active:true}).then(t=>t.active)'));
      const snapshot=()=>run('browser.scripting.executeScript({target:{tabId:'+tab+'},world:"MAIN",func:()=>[document.hidden,...statusOfTrial()]}).then(r=>JSON.stringify(r[0].result))');
      let result=JSON.parse(await snapshot());
      for(let i=0;!result[0]&&i<40;i++){await delay(50);result=JSON.parse(await snapshot())}
      const [hidden,status,left,,restored]=result;
      assert.ok(hidden,'editor must be hidden');
      assert.deepEqual([status,left,restored],['paused',0,true]);
      await run('browser.tabs.update('+tab+',{active:true}).then(t=>t.active)');
    }else if(action==='reload')await send('browsingContext.reload',{context,wait:'complete'});
    else if(action==='back'){
      await send('browsingContext.traverseHistory',{context,delta:-1});
      for(let i=0;i<50&&await evaluate(context,'location.pathname')!=='/before';i++)await delay(50);
      assert.equal(await evaluate(context,'location.pathname'),'/before');
    }else await send('browsingContext.close',{context});
    const exact=()=>evaluate(reader,'(async()=>{'+records+';return await ('+persisted+')('+web+')==='+JSON.stringify(marker+'ab')+'})()');
    for(let i=0;i<40&&!await exact();i++)await delay(50);
    const firstMatch=await exact();
    await delay(1050);
    const lateMatch=await exact();
    const storage=web?'localStorage':'indexedDB';
    const failed=!firstMatch || !lateMatch;
    rows.push({storage,action,adjusted,firstMatch,lateMatch,failed});
    if(failed)console.error('REJECT',storage,action,'last draft mismatch');
    if(!action.endsWith('close'))await send('browsingContext.close',{context});
  }
  return rows;
}

const file='.output/'+base+'-gecko-lifecycle.json';
await rm(file,{force:true});
let close,browserVersion;
try{
  const rows=await measure({after:f=>close=f,diagnostic:message=>{
    if(message.startsWith('Firefox '))browserVersion=message.slice(8);
    console.log(message);
  }});
  const archive=hash(await readFile('.output/'+base+'-firefox.zip'));
  const report={engine:'firefox',browserVersion,archive,version:pkg.version,source:'fixture',eligible:false,rows};
  await writeFile(file,JSON.stringify(report,null,2)+'\n');
  assert.equal(rows.length,12);
  for(const row of rows){
    assert.ok(row.firstMatch,row.storage+' '+row.action+' lost the last edit');
    assert.ok(row.lateMatch,row.storage+' '+row.action+' stale replay');
  }
}finally{await close?.()}
