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
      window.nativeTimers = [setTimeout, clearTimeout];
      const clock = performance.now.bind(performance);
      window.extraMs = 0;
      Object.defineProperty(performance,'now',{value:() => clock() + window.extraMs});
    });
    await setupDraftFixture(p);
  },dir);
  await evaluatePopup('');
  const enabled = await evaluatePopup(`
    document.querySelector('#automation').open=true;
    const mode=document.querySelector('#mode');
    mode.value='adaptive';
    mode.dispatchEvent(new Event('change'));
    const rule=document.querySelector('#grants input');
    if (rule.checked) throw Error('implicit consent');
    rule.click();
    document.querySelector('#apply').click();
    while (mode.disabled) await new Promise(r=>setTimeout(r,25));
  `);
  assert.match(enabled,/사이트 설정 · 자동 최적화/);
  const state = () => page.evaluate(() => window[Symbol.for('save-my-ssd.observer.v7')](false));
  async function visit() {
    await setupDraftFixture(page);
    await page.waitForFunction(() => !!window[Symbol.for('save-my-ssd.observer.v7')],null,{timeout:4000});
    await page.locator('div').focus();
  }
  const large = () => page.evaluate(() => write('save','가'.repeat(30000)));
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
  await page.evaluate(() => write('abort','x'.repeat(80000)));
  await page.waitForFunction(() => window[Symbol.for('save-my-ssd.observer.v7')](false).pilot.state==='paused');
  assert.ok(await page.evaluate(() => nativeTimers[0] === setTimeout && nativeTimers[1] === clearTimeout));
  assert.equal((await state()).pilot.adjusted,0);
  await visit();
  await large();
  await large();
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
  await page.waitForFunction(() => window[Symbol.for('save-my-ssd.observer.v7')]?.(false).pilot.reason==='manual',null,{timeout:3000});
  assert.ok((await state()).running);
  assert.deepEqual(await page.evaluate(() => saves),['e']);
  await visit();
  await large();
  await large();
  await page.keyboard.insertText('f');
  assert.equal((await state()).pilot.state,'off');
  assert.ok(await page.evaluate(() => nativeTimers[0] === setTimeout));
});
