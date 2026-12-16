import test from 'node:test';
import assert from 'node:assert/strict';
import {openFirefox} from './firefox.mjs';
import {build} from 'rolldown';
import {observePage} from '../.generated/observer.js';
import {setTimeout as delay} from 'node:timers/promises';

// Use the installed extension's MAIN bridge with a local-only harness.
// Neither the matcher nor the synthetic record can authorize a live build.
test('Firefox installed bridge compares adaptive writes and restores timers on loopback', {timeout:70000},async t=>{
 const {run,origin,send,navigate,page}=await openFirefox(t);
 const {output}=await build({input:'adapters/firefox-runtime.ts',write:false,tsconfig:false,output:{format:'iife',name:'trial',minify:true}});
 const target=await run('browser.tabs.create({url:"'+origin+'/",active:true}).then(t=>t.id)');
 const {context}=(await send('browsingContext.getTree')).contexts.find(c=>c.context!==page);
 const script=`async function(allowed,enabled){
   if(location.origin!==allowed||location.hostname!=='127.0.0.1')throw Error();
   ${output[0].code}
   document.body.innerHTML='<div contenteditable="true" role="textbox"></div>';
   const box=document.querySelector('div');
   box.focus();
   const db=await new Promise(resolve=>{
     const req=indexedDB.open('codex-browser-host',1);
     req.onupgradeneeded=()=>req.result.createObjectStore('records');
     req.onsuccess=()=>resolve(req.result);
   });
   const key='codex.browser.persistedAtomState';
   const save=()=>new Promise(resolve=>{
     const tx=db.transaction('records','readwrite');
     tx.oncomplete=()=>resolve(true);
     tx.objectStore('records').put({'composer-prompt-drafts-v2':{text:box.textContent},'chatgpt-conversation-prompt-drafts-v2':{pad:'한'.repeat(40000)}},key);
   });
   window.native=setTimeout;
   let timer;
   function saveFixture(){save()}
   box.oninput=()=>{clearTimeout(timer);timer=setTimeout(saveFixture,250)};
   window.link=()=>({enable:enabled,route:location.href,create:trial.gecko(location.href,undefined,
      (_,fn)=>fn===saveFixture.toString())});
   (${observePage})(location.host,'start',null,'http:',true,null,true,'link',true);
   await save();await save();
   window.result=async()=>{
     const s=window[Symbol.for('save-my-ssd.observer.v7')](true);
     const record=await new Promise(resolve=>{
       const r=db.transaction('records').objectStore('records').get(key);
       r.onsuccess=()=>resolve(r.result);
     });
     return JSON.stringify([s.pilot.writes-2,s.pilot.adjusted,s.pilot.confirmed,record['composer-prompt-drafts-v2'].text===box.textContent,setTimeout===native,box.textContent.length]);
   };
   return true;
 }`;
 const counts=[];
 for(const enabled of [false,true]){
   await navigate(context,origin+'/'+enabled);
   assert.ok(await run('browser.scripting.executeScript({target:{tabId:'+target+'},world:"MAIN",func:'+script+',args:'+JSON.stringify([origin,enabled])+'}).then(r=>r[0].result)'));
   await delay(300);
   for(const c of 'abcdef'){
     await send('input.performActions',{context,actions:[{type:'key',id:'typing',actions:[{type:'keyDown',value:c},{type:'keyUp',value:c}]}]});
     await delay(350);
   }
   await delay(1300);
   const row=JSON.parse((await send('script.evaluate',{target:{context},expression:'result()',awaitPromise:true})).result.value);
   t.diagnostic(JSON.stringify(row));
   assert.deepEqual(row.slice(2),[enabled,true,true,6]);
   assert.equal(row[1]>0,enabled);
   counts.push(row[0]);
 }
 assert.ok(counts[1]>0 && counts[1]<counts[0]);
});
