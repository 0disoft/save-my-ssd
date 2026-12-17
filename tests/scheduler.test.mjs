import assert from 'node:assert/strict';
import test from 'node:test';
import { build } from 'rolldown';
import { chromium, firefox } from 'playwright';
import { observePage } from '../.generated/observer.js';
import { candidate } from '../core/classifier.ts';
import { traffic } from '../core/counters.ts';
import { policyFor } from '../core/registry.ts';

test('costly write discovery is per persistent store, needs complete automatic evidence and grants nothing', () => {
  const stats = { automatic:true, pilot:{state:'off'}, traffic:{
    indexedDB:traffic(), localStorage:traffic(), sessionStorage:traffic(),
  }};
  const sample = (key,n,bytes) => Object.assign(stats.traffic[key],{candidates:n,candidateBytes:bytes});
  sample('sessionStorage',8,1e6);
  sample('indexedDB',2,1e6);
  sample('localStorage',5,262144);
  assert.equal(candidate(stats,true),undefined);
  sample('indexedDB',4,262144);
  assert.equal(candidate(stats,true),'indexedDB');
  sample('localStorage',4,500000);
  assert.equal(candidate(stats,true),'localStorage');
  assert.equal(candidate(stats,false),undefined);
  for (const patch of [{light:true},{automatic:false},{compare:true},{pilot:{state:'paused'}}])
    assert.equal(candidate({...stats,...patch},true),undefined);
  for (const engine of ['chrome','firefox']) for (const url of ['https://claude.ai/new','https://notes.example/'])
    assert.equal(policyFor(url,engine),undefined);
});

for (const engine of [chromium,firefox]) {
  test(engine.name() + ' unapproved costly writes are visible without timer changes', async t => {
    const browser = await engine.launch();
    t.after(()=>browser.close());
    const page = await browser.newPage();
    await page.route('**/*',r=>r.fulfill({contentType:'text/html',body:'<main></main>'}));
    await page.goto('https://claude.ai/new');
    await page.evaluate(()=>{ window.original = [setTimeout,clearTimeout]; });
    await page.evaluate('(' + observePage + ')("claude.ai","start",null,"https:",true)');
    const stats = await page.evaluate(()=>{
      for (let i=0;i<5;i++) localStorage.setItem('private-key','z'.repeat(100000)+i);
      if (localStorage.getItem('private-key').at(-1)!=='4' || original[0]!==setTimeout || original[1]!==clearTimeout)
        throw Error('changed native behavior');
      return window[Symbol.for('save-my-ssd.observer.v7')](true);
    });
    assert.equal(candidate(stats,true),'localStorage');
    assert.equal(stats.localStorage.succeeded,5);
    assert.equal(stats.pilot.adjusted,0);
    assert.ok(!JSON.stringify(stats).includes('private-key'));
  });
}

test('isolated notes editor uses a separate 150 to 600 ms rule and restores timers on reset', async t => {
  const browser = await chromium.launch();
  t.after(()=>browser.close());
  const page = await browser.newPage();
  const script = 'function debounce(){return setTimeout(()=>save(),150)}';
  await page.route('**/*',r=>r.fulfill(r.request().url().endsWith('editor.js') ?
    {contentType:'application/javascript',body:script} :
    {contentType:'text/html',body:'<div role="textbox" contenteditable="true"></div><script src="/editor.js"></script>'}));
  await page.goto('https://notes.example/');
  const {output} = await build({input:'optimizers/scheduler.ts',write:false,tsconfig:false,
    output:{format:'iife',name:'trial'}});
  await page.addScriptTag({content:output[0].code});
  await page.evaluate(async()=>{
    const db = await new Promise(resolve=>{
      const open = indexedDB.open('notes',1);
      open.onupgradeneeded = ()=>open.result.createObjectStore('pages');
      open.onsuccess = ()=>resolve(open.result);
    });
    const box = document.querySelector('div');
    window.original = [setTimeout,clearTimeout];
    window.save = (reset=false)=>new Promise(resolve=>{
      const tx = db.transaction('pages','readwrite');
      tx.oncomplete = ()=>resolve();
      const store = tx.objectStore('pages');
      if (reset) store.delete(7);
      else store.put({body:box.textContent},7);
    });
    window.read = ()=>new Promise(resolve=>{
      const req = db.transaction('pages').objectStore('pages').get(7);
      req.onsuccess = ()=>resolve(req.result?.body);
    });
    box.oninput = ()=>{clearTimeout(window.timer);window.timer=debounce();};
    window.stageNotes = approval=>({
      enable:approval==='notes-test',route:location.href,
      create:(stats,hooks,now)=>trial.createScheduler(stats,hooks,now,{route:'https://notes.example/',nativeMs:150,delayMs:600,matchTimer:
        (stack,fn)=>fn==='()=>save()' && stack.includes('at debounce (https://notes.example/editor.js:1:28)'),
        database:{isTarget:(method,store,args)=>method==='sets' && store.name==='pages' && store.transaction.db.name==='notes' && args[1]===7,
        validRecord:(store,value)=>store.transaction.db.version===1 && typeof value?.body==='string',
        resets:(method,store,args)=>method==='deletes' && store.name==='pages' && args[0]===7}}),
    });
  });
  await page.evaluate('('+observePage+')("notes.example","start","notes-test","https:",false,null,false,"stageNotes")');
  await page.evaluate(()=>save());
  await page.waitForFunction(()=>window[Symbol.for('save-my-ssd.observer.v7')](false).pilot.state==='active');
  await page.locator('div').focus();
  for (const c of 'abc') {
    await page.keyboard.insertText(c);
    await page.waitForTimeout(210);
  }
  const snapshot = ()=>page.evaluate(()=>window[Symbol.for('save-my-ssd.observer.v7')](false).pilot);
  assert.equal((await snapshot()).adjusted,3);
  assert.equal(await page.evaluate(()=>read()),'');
  await page.waitForFunction(()=>window[Symbol.for('save-my-ssd.observer.v7')](false).pilot.confirmed);
  assert.equal(await page.evaluate(()=>read()),'abc');
  assert.equal((await snapshot()).writes,2);
  await page.evaluate(()=>save(true));
  assert.equal((await snapshot()).reason,'reset');
  assert.ok(await page.evaluate(()=>original[0]===setTimeout && original[1]===clearTimeout));
});

test('independent timing contract drives pressure and rejects illegal ranges',async()=>{
  const {timingTuple}=await import('../scripts/policies.mjs');
  const {pressure}=await import('../core/adaptive.ts');
  const contract={strategy:'single-throttle',nativeDelayMs:150,allowedDelaysMs:[300,600],maximumExtraDelayMs:1800,minimumWriteBytes:8192};
  let clock=0;
  const gate=pressure(()=>clock,600,timingTuple(contract));
  const type=ms=>{clock=ms;gate.input({inputType:'insertText'});return gate.delay()};
  gate.completed(8192);gate.completed(8192);
  assert.deepEqual([type(0),type(200),type(400)],[150,300,600]);
  gate.completed(8191);
  assert.equal(type(610),150);
  for(const bad of [[100,600],[300,1200],[300,300],[300,600,700]])
    assert.throws(()=>timingTuple({...contract,allowedDelaysMs:bad}));
});

test('explicit request receipts survive reverse completion and reject stale or reused requests',async()=>{
  const {receipts}=await import('../optimizers/receipts.ts');
  const r=receipts(), a={},b={},old={};
  let failed=0;
  const fail=()=>failed++;
  r.observe(old);
  r.invoke(async()=>{await Promise.resolve();r.observe(a);return a},1,fail);
  r.invoke(async()=>{r.observe(b);return b},2,fail);
  r.invoke(async()=>old,3,fail);
  await new Promise(resolve=>setImmediate(resolve));
  assert.deepEqual(r.take(b),{run:2,observed:false});
  assert.equal(r.take(b),undefined);
  assert.deepEqual(r.take(a),{run:1,observed:false});
  assert.equal(r.take(old),undefined);
  assert.equal(failed,1);
});

test('localStorage contract only delays the app timer and preserves synchronous reads and resets', async t=>{
  const {isSnapshot}=await import('../core/metrics.ts');
  const browser=await chromium.launch();
  t.after(()=>browser.close());
  const page=await browser.newPage();
  await page.route('**/*',r=>r.fulfill({contentType:'text/html',body:'<div contenteditable="true" role="textbox"></div>'}));
  await page.goto('https://notes.example/');
  const {output}=await build({input:'optimizers/scheduler.ts',write:false,tsconfig:false,output:{format:'iife',name:'trial'}});
  await page.addScriptTag({content:output[0].code});
  await page.evaluate(()=>{
    const box=document.querySelector('div');
    function save(){localStorage.setItem('draft',box.textContent)}
    box.oninput=()=>{clearTimeout(window.timer);window.timer=setTimeout(save,150)};
    const no=()=>false;
    window.notes=()=>({enable:true,route:location.href,timing:[150,300,600,1800,2],
      create:(s,h,n)=>trial.createScheduler(s,h,n,{route:location.href,matchTimer:(_,fn)=>fn===save.toString(),nativeMs:150,delayMs:600,webKey:'draft'})});
  });
  await page.evaluate('('+observePage+')("notes.example","start","test","https:",true,null,true,"notes",true)');
  assert.equal(await page.evaluate(()=>{
    localStorage.setItem('draft','seed');localStorage.setItem('draft','seed2');
    localStorage.setItem('other','untouched');return localStorage.getItem('draft');
  }),'seed2');
  const snap=()=>page.evaluate(()=>window[Symbol.for('save-my-ssd.observer.v7')](false));
  await page.waitForFunction(()=>window[Symbol.for('save-my-ssd.observer.v7')](false).pilot.state==='active');
  assert.equal((await snap()).localStorage.sets,2);
  await page.locator('div').focus();
  await page.keyboard.type('ab');
  await page.waitForFunction(()=>window[Symbol.for('save-my-ssd.observer.v7')](false).pilot.confirmed,null,{timeout:3000});
  assert.ok(isSnapshot(await snap(),true));
  assert.equal(await page.evaluate(()=>localStorage.getItem('draft')),'ab');
  await page.keyboard.type('cd');
  await page.evaluate(()=>localStorage.removeItem('draft'));
  assert.equal((await snap()).pilot.reason,'reset');
  await page.waitForTimeout(650);
  assert.equal(await page.evaluate(()=>localStorage.getItem('draft')),null);
});
