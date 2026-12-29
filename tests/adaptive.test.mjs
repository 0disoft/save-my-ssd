import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, cp, readFile, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pressure } from '../core/adaptive.ts';
import { openPopup } from './chromium.mjs';
import { setupDraftFixture } from './draft-fixture.mjs';
import { isSnapshot } from '../core/metrics.ts';

test('pressure needs repeated large commits or five unsized commits and expires without a timer', () => {
  let ms = 0;
  const gate = pressure(() => ms);
  for (let i = 0; i < 50; i++) gate.completed(65535);
  assert.equal(gate.ready(), false);
  gate.completed(65536);
  ms = 3001;
  gate.completed(65536);
  assert.equal(gate.ready(), false);
  ms += 3000;
  gate.completed(65536);
  assert.ok(gate.ready());
  ms += 10000;
  assert.equal(gate.ready(), false);
  for (let i = 0; i < 4; i++) gate.completed();
  assert.equal(gate.ready(), false);
  gate.completed();
  assert.ok(gate.ready());
  ms += 10001;
  gate.completed(1);
  assert.equal(gate.ready(), false);
});

test('tiers cap added delay until a current commit, and skip IME, paste and deletion', () => {
  let now = 0;
  const gate = pressure(() => now);
  const type = (at,inputType='insertText',isComposing=false) => {
    now=at;
    gate.input({inputType,isComposing});
    return gate.delay();
  };
  gate.completed(65536);
  gate.completed(65536);
  assert.equal(type(0),250);
  assert.equal(type(400),500);
  const old = gate.revision;
  assert.equal(type(800),1000);
  assert.equal(type(1500),1000);
  gate.completed(65536,old);
  assert.equal(type(2200),800);
  assert.equal(type(2800),250);
  assert.equal(type(3300),250);
  gate.completed(65536,gate.revision);
  assert.equal(type(3400),1000);
  assert.equal(type(3500,'insertText',true),250);
  assert.equal(type(3600),250);
  assert.equal(type(3700,'insertFromPaste'),250);
  assert.equal(type(3800,'deleteContentBackward'),250);
  assert.equal(type(5000),250);
  const unknown = pressure(() => now);
  for(let i=0;i<5;i++) unknown.completed();
  for(let i=0;i<4;i++) unknown.input({inputType:'insertText'});
  assert.equal(unknown.delay(),500);
});

test('installed adaptive mode gates real timers without history and keeps monitoring after revocation',
  { timeout: 30000 }, async t => {
  const dir = await mkdtemp(join(tmpdir(),'sms-adaptive-'));
  t.after(() => rm(dir, { recursive:true, force:true, maxRetries:5 }));
  await cp('.output/chrome-mv3',dir,{recursive:true});
  const path = join(dir,'manifest.json');
  const manifest = JSON.parse(await readFile(path,'utf8'));
  manifest.host_permissions = ['https://chatgpt.com/*'];
  await writeFile(path,JSON.stringify(manifest));
  const { page, evaluatePopup } = await openPopup(t, async p => {
    await p.addInitScript(() => {
      // The fixture's own setup can run after document_start hooks.
      window.originalSet = Storage.prototype.setItem;
      window.nativeTimers = [setTimeout, clearTimeout];
      const clock = performance.now.bind(performance);
      window.extraMs = 0;
      Object.defineProperty(performance,'now',{value:() => clock() + window.extraMs});
    });
    await setupDraftFixture(p);
  },dir);
  await evaluatePopup('');
  await evaluatePopup(`if(document.querySelector('#quick').hidden) throw Error('no shortcut')`);
  const enabled = await evaluatePopup(`
    if(!document.querySelector("#mode").checkVisibility())throw Error("Site settings must stay visible");
    const mode=document.querySelector('#mode');
    mode.value='adaptive';
    mode.dispatchEvent(new Event('change'));
    const rule=document.querySelector('#grants input');
    if (rule.checked) throw Error('implicit consent');
    mode.value='off';
    const apply = document.querySelector('#apply');
    let submissions = 0;
    apply.addEventListener('click', () => submissions++);
    document.querySelector('#quick').click();
    if (!mode.disabled || !apply.disabled || !rule.checked) throw Error('Missing pending approval');
    if(!document.querySelector("#mode").checkVisibility())throw Error("Site settings must stay visible");
    rule.click();
    apply.click();
    if (submissions !== 1) throw Error('Double submission during approval: ' + submissions);
    if (!rule.checked || !apply.disabled) throw Error('Approval changed while saving');
    if(!document.querySelector("#mode").checkVisibility())throw Error("Site settings must stay visible");
    while (mode.disabled) await new Promise(r=>setTimeout(r,25));
    if (document.querySelector('#grants input').disabled) throw Error('Grant still disabled');
  `);
  assert.match(enabled,/조정 허용됨/);
  assert.match(enabled,/대기/);
  assert.doesNotMatch(enabled,/조정 중/);
  assert.match(enabled,/초안을 복사한 뒤 새로고침/);
  assert.doesNotMatch(enabled,/관측을 시작하고 평소처럼|최적화 중/);
  assert.equal(await page.evaluate(()=>!!window[Symbol.for('save-my-ssd.observer.v7')]),false);
  await evaluatePopup('if(!document.querySelector("#mode").checkVisibility())throw Error("Site settings must stay visible");');
  assert.match(await evaluatePopup(''),/사이트 설정 · 자동 최적화/);
  const state = () => page.evaluate(() => window[Symbol.for('save-my-ssd.observer.v7')](false));
  async function visit() {
    await setupDraftFixture(page);
    await page.waitForFunction(() => !!window[Symbol.for('save-my-ssd.observer.v7')],null,{timeout:4000});
    await page.locator('div').focus();
  }
  const large = () => page.evaluate(() => write('save','가'.repeat(30000)));
  const native = () => page.evaluate(() => nativeTimers[0] === setTimeout && nativeTimers[1] === clearTimeout);
  await visit();
  assert.ok(await native());
  assert.ok((await state()).pilot.targetOnly);
  await page.evaluate(() => new Promise(resolve => {
    const req = indexedDB.open('unrelated');
    req.onupgradeneeded = () => req.result.createObjectStore('x');
    req.onsuccess = () => {
      const tx = req.result.transaction('x','readwrite');
      tx.objectStore('x').put('unrelated',1);
      tx.oncomplete = () => resolve();
    };
  }));
  assert.equal((await state()).indexedDB.sets,0);
  assert.ok(await page.evaluate(()=>originalSet === Storage.prototype.setItem));
  await large();
  await large();
  await page.keyboard.insertText('x');
  assert.equal(await native(),false);
  await page.keyboard.insertText('y');
  assert.equal((await state()).pilot.pending,1);
  await page.evaluate(() => {
    Object.defineProperty(document,'visibilityState',{value:'hidden',configurable:true});
    document.dispatchEvent(new Event('visibilitychange',{bubbles:true}));
  });
  assert.deepEqual(await page.evaluate(() => saves),['xy']);
  assert.ok(await native());
  assert.equal((await state()).pilot.pending,0);
  await large();
  await large();
  await page.evaluate(() => {
    delete document.visibilityState;
    document.dispatchEvent(new Event('visibilitychange',{bubbles:true}));
  });
  await page.keyboard.insertText('z');
  await page.keyboard.insertText('q');
  assert.equal((await state()).pilot.adjusted,1);
  await page.waitForFunction(() => saves.includes('xyzq'));
  await large();
  await large();
  await page.keyboard.insertText('r');
  await page.keyboard.insertText('s');
  assert.ok((await state()).pilot.adjusted>1);
  await visit();
  for (let i=0;i<6;i++) await page.evaluate(() => write('save','tiny'));
  await large();
  await page.keyboard.insertText('a');
  await page.waitForFunction(() => saves.length===1);
  const initial=await state();
  assert.ok(initial.automatic && initial.light && isSnapshot(initial));
  assert.equal(initial.pilot.adjusted,0);
  await large();
  await page.keyboard.insertText('b');
  assert.equal((await state()).pilot.adjusted,1);
  await page.waitForFunction(() => saves.length===2);
  await page.evaluate(() => write('save','done'));
  await page.evaluate(() => { window.extraMs=11000; });
  await page.keyboard.insertText('c');
  assert.ok(await native());
  await page.waitForFunction(() => saves.length===3);
  assert.equal((await state()).pilot.adjusted,1);
  await large();
  await large();
  await page.keyboard.insertText('d');
  assert.equal((await state()).pilot.adjusted,2);
  await evaluatePopup("document.querySelector('#retry').click()");
  await evaluatePopup("document.querySelector('#disable').click()");
  assert.equal((await state()).pilot.reason,'manual');
  assert.deepEqual(await page.evaluate(() => saves),['a','ab','abc','abcd']);
  await visit();
  await large();
  await large();
  await page.evaluate(() => {
    const box = document.querySelector('div');
    box.oninput = () => { clearTimeout(window.timer); window.timer = caller(); };
    window.P = () => { window.saved = write('save',box.textContent); };
  });
  const client = await page.context().newCDPSession(page);
  for (const text of ['ㅎ','하','한']) {
    await client.send('Input.imeSetComposition',{text,selectionStart:1,selectionEnd:1});
    assert.equal((await state()).pilot.adjusted,0);
  }
  await client.send('Input.insertText',{text:'한'});
  await page.keyboard.insertText('글');
  await page.keyboard.insertText('입력');
  assert.ok((await state()).pilot.adjusted > 0);
  await page.keyboard.press('Backspace');
  assert.equal((await state()).pilot.pending,0);
  await page.keyboard.insertText('력');
  await page.keyboard.insertText('끝');
  await page.evaluate(() => window.dispatchEvent(new Event('blur')));
  await page.evaluate(() => window.saved);
  assert.equal(await page.evaluate(() => readDraft()),'한글입력끝');
  await visit();
  await page.evaluate(() => {
    window.replacement = new Proxy(setTimeout,{});
    window.setTimeout = replacement;
  });
  await large();
  await large();
  await page.keyboard.insertText('after replacement');
  assert.equal((await state()).pilot.reason,'changed');
  assert.ok(await page.evaluate(()=>setTimeout === replacement && clearTimeout === nativeTimers[1]));
  // Target-only observation omits unrelated writes from counters, but they
  // still disqualify the transaction as pressure evidence in either order.
  for (const mode of ['mixed', 'mixedAfter']) {
    await visit();
    assert.ok((await state()).pilot.targetOnly);
    assert.ok(await large());
    assert.ok(await page.evaluate(m => write(m, 'x'.repeat(80000)), mode));
    const snapshot = await state();
    assert.equal(snapshot.indexedDB.succeeded, 2, mode);
    assert.equal(snapshot.pilot.state, 'active', mode);
    await page.keyboard.insertText('a');
    await page.keyboard.insertText('b');
    assert.ok(await native(), mode);
    assert.equal((await state()).pilot.adjusted, 0, mode);
    assert.ok(await large());
    await page.keyboard.insertText('c');
    assert.equal(await native(), false, mode);
    assert.equal((await state()).pilot.adjusted, 1, mode);
  }
  await visit();
  await large();
  await page.evaluate(() => write('abort','x'.repeat(80000)));
  await page.waitForFunction(() => window[Symbol.for('save-my-ssd.observer.v7')](false).pilot.state==='paused');
  assert.ok(await page.evaluate(() => nativeTimers[0] === setTimeout && nativeTimers[1] === clearTimeout));
  assert.equal((await state()).pilot.adjusted,0);
  await visit();
  await large();
  await large();
  await page.keyboard.insertText('x');
  assert.equal((await state()).pilot.adjusted,0);
  await page.evaluate(() => clearTimeout(window.timer));
  await page.keyboard.insertText('e');
  assert.equal((await state()).pilot.adjusted,1);
  const revoked=await evaluatePopup(`
    const b=document.querySelector('#revoke');
    b.click();
    while(b.disabled) await new Promise(r=>setTimeout(r,25));
    const data=await chrome.storage.local.get(null);
    if (Object.keys(data).some(k=>k.startsWith('v1:daily:')||k==='v1:consent')) throw Error('history');
  `);
  assert.match(revoked,/조정 승인 없음/);
  assert.match(revoked,/새 채팅 자동 조정 허용/);
  assert.doesNotMatch(revoked,/조정 허용됨|관측을 중지한 뒤 실험/);
  await page.waitForFunction(() => window[Symbol.for('save-my-ssd.observer.v7')]?.(false).pilot.reason==='manual',null,{timeout:3000});
  assert.ok((await state()).running);
  assert.deepEqual(await page.evaluate(() => saves),['xe']);
  await visit();
  await large();
  await large();
  await page.keyboard.insertText('f');
  assert.equal((await state()).pilot.state,'off');
  assert.ok(await page.evaluate(() => nativeTimers[0] === setTimeout));
  await evaluatePopup(`
    const quick=document.querySelector('#quick');
    if(!quick.offsetWidth)throw Error('No reapproval action');
    quick.click();
    while(document.querySelector('#mode').disabled)await new Promise(r=>setTimeout(r,25));
    const s=(await chrome.storage.local.get('auto:https://chatgpt.com'))['auto:https://chatgpt.com'];
    if(s.monitoring!=='adaptive'||s.grants.length!==1)throw Error('Reapproval missing');
  `);
  await visit();
  assert.ok((await state()).pilot.targetOnly);
  const locked=await evaluatePopup(`
    const button=document.querySelector('#mismatch');
    button.click();
    while(button.disabled)await new Promise(r=>setTimeout(r,25));
    if(!document.querySelector('#quick').hidden)throw Error('Lock bypass');
  `);
  assert.match(locked,/조정이 잠겼습니다/);
  assert.match(locked,/중단/);
  assert.doesNotMatch(locked,/조정 중/);
  assert.doesNotMatch(locked,/조정 허용됨|새 채팅 자동 조정 허용/);
});

test('installed Chrome rechecks approval across SPA navigation and respects manual stop', async t => {
  const dir = await mkdtemp(join(tmpdir(),'sms-spa-'));
  t.after(() => rm(dir, { recursive:true, force:true, maxRetries:5 }));
  await cp('.output/chrome-mv3',dir,{recursive:true});
  const path = join(dir,'manifest.json');
  const manifest = JSON.parse(await readFile(path,'utf8'));
  manifest.host_permissions = ['https://chatgpt.com/*'];
  await writeFile(path,JSON.stringify(manifest));
  const {page,evaluatePopup} = await openPopup(t, p => setupDraftFixture(p),dir);
  await evaluatePopup('');
  await evaluatePopup(`if (!await chrome.runtime.sendMessage({ type:'set-mode', origin:'https://chatgpt.com',
    mode:'detailed', grants:['draft-pilot/2/new-chat/delay-draft'] })) throw Error('setup');`);
  await setupDraftFixture(page);
  const wait = state => page.waitForFunction(s =>
    window[Symbol.for('save-my-ssd.observer.v7')]?.(false).pilot.state === s, state, {timeout:4000});
  await wait('waiting');
  await page.evaluate(() => write());
  await wait('active');
  await page.locator('div').focus();
  await page.keyboard.insertText('first');
  const thread = '/c/aaaaaaaa-1111-4222-8333-aaaaaaaaaaaa';
  await page.evaluate(url => {
    history.pushState(null,'',url);
    document.querySelector('div').textContent='second';
  },thread);
  await wait('off');
  assert.deepEqual(await page.evaluate(() => saves),['first']);
  await page.evaluate(() => history.replaceState(null,'','/'));
  await wait('waiting');
  await page.evaluate(url => {
    for(let i=0;i<20;i++) history.pushState(null,'',i%2 ? '/' : url);
  },thread);
  // Read and stop the current observer atomically, even if an earlier
  // injection completed between the final two route changes.
  await page.waitForFunction(url => {
    const session = window[Symbol.for('save-my-ssd.observer.v7')];
    if (session?.(false).pilot.state !== 'waiting') return false;
    session(true);
    history.pushState(null,'',url);
    history.pushState(null,'','/');
    return true;
  },thread,{timeout:4000});
  await page.waitForTimeout(1100);
  assert.ok(await page.evaluate(() => !window[Symbol.for('save-my-ssd.observer.v7')]));
  assert.deepEqual(await page.evaluate(() => saves),['first']);
  for (const reset of [false,true]) {
    await setupDraftFixture(page);
    await wait('waiting');
    if (reset) {
      await page.evaluate(() => write('reset'));
      await wait('paused');
    }
    await page.evaluate(path => {
      history.pushState(null,'',path);
      history.pushState(null,'','/');
    },reset ? thread : '/auth/logout');
    await page.waitForTimeout(350);
    assert.ok(await page.evaluate(() => !window[Symbol.for('save-my-ssd.observer.v7')]));
  }
});

test('small writes disarm pressure, no-merge runs soften then stop, stale or repeated samples do not count', () => {
  let now = 0;
  const gate = pressure(()=>now);
  gate.completed(65536);
  gate.completed(65536);
  gate.completed(512);
  assert.equal(gate.ready(),false);
  gate.completed(65536);
  assert.equal(gate.ready(),false);
  gate.completed(65536);
  const type = () => {now+=350;gate.input({inputType:'insertText'});return gate.delay();};
  type(); type();
  assert.equal(type(),1000);
  for (let i=1;i<=20;i++) {
    assert.equal(gate.settled(i),false);
    assert.equal(gate.settled(i),false);
  }
  assert.equal(type(),500);
  gate.settled(22);
  for (let i=23;i<62;i++) assert.equal(gate.settled(i),false);
  assert.equal(gate.settled(62),true);
  gate.reset();
  assert.equal(gate.settled(63),false);
});

test('automatic session respects a zero ceiling and reports only confirmed comparable inputs',async t=>{
  const {chromium} = await import('playwright');
  const {observe} = await import('../.generated/observer.js');
  const browser = await chromium.launch();
  t.after(()=>browser.close());
  const page = await browser.newPage();
  const run = limit => page.evaluate('('+observe+')(...'+JSON.stringify([
    'chatgpt.com','start','draft-pilot/2/new-chat/delay-draft','https:',true,'summary',true,null,true,limit,
  ])+')');
  await setupDraftFixture(page);
  assert.equal((await run(-1)).pilot.state,'off');
  assert.ok(await page.evaluate(()=>original[0]===setTimeout && original[1]===clearTimeout));
  await setupDraftFixture(page);
  const stopped = await run(0);
  assert.equal(stopped.pilot.reason,'ineffective');
  assert.ok(await page.evaluate(()=>original[0]===setTimeout && original[1]===clearTimeout));
  await setupDraftFixture(page);
  await page.evaluate(()=>{
    addEventListener('summary',event=>{
      if(event.detail.startsWith('F')) window.report=JSON.parse(event.detail.slice(1));
    });
    window.P=()=>write('save','x'.repeat(80000));
    document.querySelector('div').oninput=()=>{clearTimeout(window.timer);window.timer=caller();};
  });
  await run(500);
  await page.evaluate(async()=>{await P();await P();});
  await page.waitForFunction(()=>window[Symbol.for('save-my-ssd.observer.v7')](false).pilot.state==='active');
  await page.locator('div').focus();
  for (const chunk of ['abc','def','ghi','j']) {
    if (chunk !== 'abc') await page.waitForTimeout(310);
    await page.keyboard.type(chunk);
  }
  await page.waitForFunction(()=>window[Symbol.for('save-my-ssd.observer.v7')](false).pilot.confirmed);
  const report = await page.evaluate(()=>{window[Symbol.for('save-my-ssd.observer.v7')](true);return window.report;});
  assert.equal(report.lightSessions,1);
  assert.equal(report.inputs,10);
  assert.equal(report.writes,3);
  assert.equal(report.adjusted,9);
});

test('a held-out automatic session produces control inputs with no adjusted writes',async t=>{
  const {chromium}=await import('playwright');
  const {observe}=await import('../.generated/observer.js');
  const browser=await chromium.launch();
  t.after(()=>browser.close());
  const page=await browser.newPage();
  await setupDraftFixture(page);
  await page.evaluate(()=>addEventListener('summary',e=>{
    if(e.detail.startsWith('F'))window.final=JSON.parse(e.detail.slice(1));
  }));
  await page.evaluate('('+observe+')(...'+JSON.stringify([
    'chatgpt.com','start','draft-pilot/2/new-chat/delay-draft','https:',true,'summary',true,null,true,-1
  ])+')');
  await page.locator('div').focus();
  for (let i=0;i<2;i++) await page.evaluate(()=>write('save','x'.repeat(80000)));
  for(const ch of 'abc')await page.keyboard.insertText(ch);
  // This fixture intentionally does not cancel native timers. A control
  // must preserve all three callbacks, even when they run in one frame.
  await page.waitForFunction(()=>saves.length===3);
  await page.evaluate(()=>write('save','abc'));
  const row=await page.evaluate(()=>{window[Symbol.for('save-my-ssd.observer.v7')](true);return window.final});
  assert.equal(row.adjusted,0);
  assert.equal(row.lightSessions,1);
  assert.equal(row.pilotSessions,0);
  assert.equal(row.inputs,3);
  assert.ok(row.writes>=3);
});

test('sustained sub-native bursts avoid extra delays and recover on slower typing',()=>{
  for(const native of [150,250]){
    let ms=0;
    const g=pressure(()=>ms,1000,[native,native*2,native*4,3000,100]);
    g.completed(100); g.completed(100);
    const input=gap=>{ms+=gap;g.input({inputType:'insertText'});return g.delay()};
    for(let i=0;i<4;i++) input(80);
    assert.equal(input(80),native);
    assert.equal(input(80),native);
    assert.equal(input(native+10),native*4);
    g.reset();
    assert.equal(input(80),native);
  }
});

test('predictable gaps shorten the tier while slow completions suppress additional delay',()=>{
  let now=0;
  const p=pressure(()=>now);
  const type=(gap=350)=>{now+=gap;p.input({inputType:'insertText'});return p.delay()};
  p.completed(70000);p.completed(70000);
  assert.deepEqual(Array.from({length:6},()=>type()),[250,500,1000,1000,1000,500]);
  p.completed(70000,p.revision,550);
  assert.equal(type(),250);
  p.completed(70000,p.revision,5);
  assert.equal(type(480),500);
  p.completed(70000,p.revision,5);
  assert.equal(type(480),1000);
});

test('350 ms replay keeps three commits while reducing final wait from the original 1000 ms tier',()=>{
  let ms=0, due=Infinity, commits=0;
  const gate=pressure(()=>ms);
  for(let i=0;i<8;i++){
    const t=i*350;
    if(due<=t){ms=due;commits++;gate.completed(256000,gate.revision);}
    ms=t;
    gate.input({inputType:'insertText'});
    due=t+gate.delay();
  }
  assert.equal(commits+1,3);
  assert.equal(due-ms,500);
});
