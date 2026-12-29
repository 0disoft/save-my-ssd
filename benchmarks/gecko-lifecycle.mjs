import {readFile,writeFile,rm} from 'node:fs/promises';
import {base,hash,pkg} from '../scripts/sources.mjs';
import {existsSync} from 'node:fs';
import {join} from 'node:path';
import assert from 'node:assert/strict';
import {setTimeout as delay} from 'node:timers/promises';
import {build} from 'rolldown';
import {openFirefox} from '../tests/firefox.mjs';
import {observePage} from '../.generated/observer.js';

import {closeCases,closeProof} from './gecko-close.mjs';

const contention=process.argv.includes('--contention');
const study=contention || process.argv.includes('--close-study');
const rounds=study?3:1;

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
// Hold a read/write transaction on the same store, without writing a value.
// The editor can enqueue a put but cannot finish it until the reader releases.
async function prepareContention(){
  const db=await records();
  window.hold=id=>{
    const tx=db.transaction('records','readwrite');
    const store=tx.objectStore('records');
    const end=performance.now()+200;
    window.receipt(id,'hold');
    const next=()=>{if(performance.now()<end)store.get('unused').onsuccess=next};
    tx.oncomplete=()=>window.receipt(id,'unlock');
    tx.onabort=()=>window.receipt(id,'hold-abort');
    next();
  };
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
  const inject=`async function(origin,web,marker,phase,id,wait,mode){
    if(location.origin!==origin||location.hostname!=='127.0.0.1')throw Error('Expected loopback');
    ${output[0].code}
    ${records}
    document.body.innerHTML='<div contenteditable="true" role="textbox"></div>';
    const box=document.querySelector('div');
    const db=web?null:await records();
    // The opener survives even when Gecko tears down the editor before oncomplete.
    const record=event=>window.opener?.receipt(id,event);
    if(window.opener){
      for(const name of ['pagehide','beforeunload','blur'])
        window.addEventListener(name,()=>record(name),true);
      document.addEventListener('visibilitychange',()=>{if(document.hidden)record('hidden')},true);
    }
    box.addEventListener('input',()=>{if(box.textContent==='ab')record('input')});
    const save=()=>{
      const text=marker+box.textContent;
      if(web)return localStorage.setItem('gemini_chat_drafts_1',text);
      const tx=db.transaction('records','readwrite');
      const request=tx.objectStore('records').put({'composer-prompt-drafts-v2':{text},
        'chatgpt-conversation-prompt-drafts-v2':{pad:'x'.repeat(80000)}},'codex.browser.persistedAtomState');
      const final=box.textContent==='ab';
      const signal=event=>{
        if(!final)return;
        record(event);
        if(phase===event+'-close'){
          record('close');
          window.close();
        }
      };
      const done=new Promise((resolve,reject)=>{
        tx.oncomplete=()=>{signal('complete');resolve()};
        tx.onabort=()=>{signal('abort');reject(tx.error)};
      });
      request.onsuccess=()=>signal('success');
      request.onerror=()=>signal('error');
      signal('request');
      return done;
    };
    function saveFixture(){
      if(window.opener && box.textContent==='ab')record(mode==='native'?'native-run':statusOfTrial()[1]===0?'released':'still-pending');
      save();
    }
    const match=(_,fn)=>fn===saveFixture.toString();
    const native=setTimeout;
    let timer;
    box.oninput=()=>{clearTimeout(timer);timer=setTimeout(saveFixture,web?300:250);
      if(window.opener && box.textContent==='ab')record(mode==='native'?'native-set':statusOfTrial()[1]===1?'scheduled':'not-pending');
    };
    window.link=()=>({enable:true,route:location.href,
      timing:web?[300,600,900,3000,4096,2400,8,12,6000,'debounce']:undefined,
      create:web?trial.guarded(location.href,trial.webFixture(match)):trial.gecko(location.href,undefined,match)});
    if(mode!=='native')(${observePage})(location.host,'start',null,'http:',true,null,true,'link',true);
    await save();await save();
    box.focus();
    if(phase==='pending-close')window.closePending=()=>native(()=>{
      if(mode==='blocked'||mode==='native')window.opener.hold(id);
      record('close');
      window.close();
    },wait);
    window.statusOfTrial=()=>{
      const pilot=window[Symbol.for('save-my-ssd.observer.v7')]?.(false).pilot;
      return [pilot?.state,pilot?.pending,pilot?.adjusted,setTimeout===native];
    };
    return true;
  }`;
  const readerId=await run('browser.tabs.create({url:"'+origin+'/reader",active:false}).then(t=>t.id)');
  const reader=(await send('browsingContext.getTree')).contexts.find(c=>c.context!==page).context;
  await navigate(reader,origin+'/reader');
  const common=['background','reload','back','close','tabs','settled-close'];
  if(contention)await evaluate(reader,'(async()=>{'+records+';await ('+prepareContention+')();return true})()');
  const cases=contention?['control','blocked','native'].map(mode=>({action:'pending-close',wait:340,mode})):study?closeCases:[...common.map(action=>({action})),
    ...['pending-close','request-close','complete-close'].map(action=>({action})),
    ...[...common,'syncRead','delete','clear'].map(action=>({action,web:true}))];
  for(let round=1;round<=rounds;round++)for(const {action,web=false,wait=80,mode} of cases){
    const id=crypto.randomUUID();
    const boundary=closeCases.some(c=>c.action===action);
    t.diagnostic((web?'web':'idb')+' '+action+' '+(mode??(action==='pending-close'?wait:''))+' #'+round);
    const marker=id+'x'.repeat(4200);
    if(boundary){
      await evaluate(reader,`window.events=[];window.receipt=(id,event)=>{
        if(id===${JSON.stringify(id)})events.push({event,at:performance.now()});
      };!!window.open('/before','_blank')`).then(ok=>assert.ok(ok,'Missing editor opener'));
    }
    let tab=boundary?null:await run('browser.tabs.create({url:"'+origin+'/before",active:true}).then(t=>t.id)');
    const {context}=(await send('browsingContext.getTree')).contexts.find(c=>c.context!==page&&c.context!==reader);
    await navigate(context,origin+'/before');
    await navigate(context,origin+'/editor');
    if(boundary){
      tab=await run('browser.tabs.query({}).then(list=>list.find(t=>t.url==="'+origin+'/editor").id)');
      await run('browser.tabs.update('+tab+',{active:true}).then(t=>t.active)');
      assert.equal(await evaluate(context,'!!window.opener'),true);
    }
    assert.ok(await run('browser.scripting.executeScript({target:{tabId:'+tab+'},world:"MAIN",func:'+inject+
      ',args:'+JSON.stringify([origin,web,marker,action,id,wait,mode])+'}).then(r=>r[0].result)'));
    const state=async()=>JSON.parse(await evaluate(context,'JSON.stringify(statusOfTrial())'));
    if(mode!=='native'){
      for(let i=0;i<60&&(await state())[0]!=='active';i++)await delay(50);
      assert.equal((await state())[0],'active');
    }
    for(const c of 'ab'){
      await send('input.performActions',{context,actions:[{type:'key',id:'typing',actions:[
        {type:'keyDown',value:c},{type:'keyUp',value:c}]}]});
      if(c==='a')await delay(web?360:100);
    }
    const [,pending,adjusted]=mode==='native'?[null,0,0]:await state();
    if(mode!=='native')assert.ok(pending===1 && adjusted>0,action+' requires an adjusted save in flight');
    if(action==='settled-close'){
      for(let i=0;i<60 && !await evaluate(context,"window[Symbol.for('save-my-ssd.observer.v7')](false).pilot.confirmed");i++)await delay(50);
      assert.equal(await evaluate(context,"window[Symbol.for('save-my-ssd.observer.v7')](false).pilot.confirmed"),true);
    }
    if(boundary){
      if(action==='external-close'){
        await evaluate(reader,'receipt('+JSON.stringify(id)+',"close");true');
        await send('browsingContext.close',{context});
      }
      if(action==='pending-close')await evaluate(context,'closePending();true');
      for(let i=0;i<100;i++){
        if(!(await send('browsingContext.getTree')).contexts.some(c=>c.context===context))break;
        await delay(40);
      }
      assert.ok(!(await send('browsingContext.getTree')).contexts.some(c=>c.context===context),'Editor did not close at '+action);
    }else if(action==='syncRead'){
      await delay(330);
      assert.equal((await state())[1],1);
      await evaluate(context,"localStorage.getItem('gemini_chat_drafts_2');true");
      assert.equal((await state())[1],1,'unrelated read flushed a pending draft');
      await evaluate(context,"window.syncValue=localStorage.getItem('gemini_chat_drafts_1');true");
      assert.deepEqual(await state(),['paused',0,adjusted,true]);
    }else if(action==='delete'||action==='clear'){
      await evaluate(context,action==='delete'?"localStorage.removeItem('gemini_chat_drafts_1');true":"localStorage.clear();true");
      assert.equal((await state())[1],0);
    }else if(action==='tabs'){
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
    const expected=action==='delete'||action==='clear'?null:marker+'ab';
    const exact=(target=reader)=>evaluate(target,'(async()=>{'+records+';return await ('+persisted+')('+web+')==='+JSON.stringify(expected)+'})()');
    const firstMatch=action==='syncRead'?await evaluate(context,'syncValue==='+JSON.stringify(expected)):await exact();
    const start=performance.now();
    let reopenedMatch;
    if(action.endsWith('close')){
      const fresh=await send('browsingContext.create',{type:'tab',background:true});
      try{
        await navigate(fresh.context,origin+'/reopen');
        reopenedMatch=await exact(fresh.context);
      }finally{await send('browsingContext.close',{context:fresh.context})}
    }
    await delay(3100);
    const lateMatch=await exact();
    const lateDelayMs=Math.floor(performance.now()-start);
    const storage=web?'localStorage':'indexedDB';
    const events=boundary?JSON.parse(await evaluate(reader,'JSON.stringify(events)')):[];
    const trace=events.map(({event,at})=>({event,ms:at-events[0].at}));
    const names=trace.map(e=>e.event);
    const proof=!boundary || closeProof(action,trace,mode);
    const failed=!firstMatch || reopenedMatch===false || !lateMatch || !proof || names.includes('abort');
    rows.push({id,storage,action,round,mode,wait:action==='pending-close'?wait:undefined,proof,pending,adjusted,trace,firstMatch,reopenedMatch,lateMatch,lateDelayMs,failed});
    if(failed)console.error('REJECT',storage,action,
      !proof ? 'incomplete trace '+names.join(',') : 'last draft mismatch');
    if(!action.endsWith('close'))await send('browsingContext.close',{context});
  }
  return rows;
}

const file='.output/'+base+(contention?'-gecko-contention.json':study?'-gecko-close.json':'-gecko-lifecycle.json');
await rm(file,{force:true});
let close,browserVersion;
try{
  const zip='.output/'+base+'-firefox.zip';
  const archive=hash(await readFile(zip));
  const rows=await measure({after:f=>close=f,diagnostic:message=>{
    if(message.startsWith('Firefox '))browserVersion=message.slice(8);
    console.log(message);
  }});
  assert.equal(hash(await readFile(zip)),archive);
  const report={engine:'firefox',browserVersion,archive,version:pkg.version,source:'fixture',eligible:false,rows};
  await writeFile(file,JSON.stringify(report,null,2)+'\n');
  assert.equal(rows.length,contention?rounds*3:study?rounds*closeCases.length:18);
  for(const row of rows){
    assert.ok(!row.failed && row.lateDelayMs>=3000,row.storage+' '+row.action+' incomplete boundary');
    assert.ok(row.firstMatch,row.storage+' '+row.action+' lost the last edit');
    assert.ok(row.lateMatch,row.storage+' '+row.action+' stale replay');
  }
}finally{await close?.()}
