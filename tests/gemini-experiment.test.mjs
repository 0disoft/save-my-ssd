import test from 'node:test';
import assert from 'node:assert/strict';
import {cp,mkdtemp,readFile,writeFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {openPopup} from './chromium.mjs';
import {packageGroups,previewGroups} from '../scripts/preview-catalog.mjs';
import {plan} from '../scripts/policies.mjs';
import {bindings,geminiCandidate,grant} from '../core/catalog.ts';

const origin='https://gemini.google.com';
const experiment=packageGroups().find(g=>g.origin===origin && g.browser==='chrome');
const item=experiment.items[0];
test('Gemini experiment uses preview signatures but never shares consent or stable approval',()=>{
  const trial=previewGroups.find(g=>g.origin===origin).items[0];
  assert.deepEqual(item.signatures,trial.signatures);
  assert.notEqual(grant(item.policy),grant(trial.policy));
  assert.notEqual(grant(item.policy),grant(geminiCandidate.policy));
  assert.throws(()=>plan([item]),/Invalid deployment/);
  assert.deepEqual(packageGroups(plan(bindings),[]),plan(bindings));
  const promoted=[{browser:'chrome',origin,items:[geminiCandidate]}];
  assert.deepEqual(packageGroups(promoted),promoted);
  assert.deepEqual(packageGroups().filter(g=>g.items.some(i=>i.channel==='preview')),[experiment]);
});

async function grantedPopup(t, prepare) {
  const dir=await mkdtemp(join(tmpdir(),'sms-gemini-optin-'));
  let close;
  t.after(async()=>{try{await close?.()}finally{await rm(dir,{recursive:true,force:true,maxRetries:5})}});
  await cp('.output/chrome-mv3',dir,{recursive:true});
  const path=join(dir,'manifest.json');
  const manifest=JSON.parse(await readFile(path,'utf8'));
  assert.equal(manifest.host_permissions,undefined);
  manifest.host_permissions=[origin+'/*'];
  await writeFile(path,JSON.stringify(manifest));
  return openPopup({after:f=>{close=f}},prepare,dir);
}

test('Chrome requires explicit experimental consent, arms Gemini only on new chats and honors revocation',{timeout:30000},async t=>{
  const {page,evaluatePopup}=await grantedPopup(t,async p=>{
    await p.route('**/*',r=>r.fulfill({contentType:'text/html',body:'<div role="textbox" contenteditable="true"></div>'}));
    await p.goto(origin+'/app?hl=ko');
  });
  const initial = await evaluatePopup('');
  assert.match(initial,/사이트 기본 저장/);
  assert.match(initial,/자동 최적화 .실험.*초안 규칙을 체크/);
  assert.doesNotMatch(initial,/관측을 시작하고 평소처럼|조정 허용됨/);
  assert.equal(await page.evaluate(()=>!!window[Symbol.for('save-my-ssd.observer.v7')]),false);
  await evaluatePopup(`
    const q=s=>document.querySelector(s),mode=q('#mode'),rule=q('#grants input');
    if(!q('#quick').hidden || !q('#experiment').hidden || mode.value!=='off' || rule.checked ||
       !/실험|experimental/i.test(mode.options[1].textContent))throw Error('missing opt-in');
    const set=v=>{mode.value=v;mode.dispatchEvent(new Event('change'))};
    set('detailed');
    if(!rule.disabled)throw Error('diagnostic consent');
    set('adaptive');
    if(rule.checked || rule.disabled)throw Error('implicit grant');
    const risk=q('#risk');
    if(!risk.checkVisibility() || !risk.innerText.includes('900ms') || risk.innerText.includes('1초') ||
       risk.getBoundingClientRect().bottom > q('#apply').getBoundingClientRect().top) {
      throw Error('Show the Gemini delay warning before consent');
    }
    rule.click();
    const origin='https://gemini.google.com';
    if(await chrome.runtime.sendMessage({type:'set-mode',origin,mode:'detailed',grants:[rule.value]}))throw Error('invalid grant accepted');
    q('#apply').click();
    while(mode.disabled)await new Promise(r=>setTimeout(r,30));
    if(q('#revoke').hidden)throw Error('not saved');
  `);
  const saved = await evaluatePopup('');
  assert.match(saved,/조정 허용됨/);
  assert.match(saved,/다음 새 채팅부터/);
  assert.doesNotMatch(saved,/초안 규칙을 체크|자동 최적화 중/);
  const snapshot=()=>page.evaluate(()=>window[Symbol.for('save-my-ssd.observer.v7')](false).pilot);
  const visit=async route=>{
    await page.goto(origin+route);
    await page.waitForFunction(()=>!!window[Symbol.for('save-my-ssd.observer.v7')],null,{timeout:6000});
  };
  await visit('/app?hl=ko');
  assert.equal((await snapshot()).targetOnly,true);
  await page.evaluate(()=>localStorage.setItem('gemini_chat_drafts_1','x'.repeat(8192)));
  await page.waitForFunction(()=>window[Symbol.for('save-my-ssd.observer.v7')](false).pilot.state==='active',null,{timeout:3000});
  const live = await evaluatePopup("document.querySelector('#retry').click()");
  assert.doesNotMatch(live,/초안 규칙을 체크|다음 새 채팅부터/);
  assert.match(live,/사이트 기본 간격 유지/);
  await visit('/app/1234567890abcdef');
  const thread = await evaluatePopup("document.querySelector('#retry').click()");
  assert.match(thread,/조정 미지원/);
  assert.doesNotMatch(thread,/초안 규칙을 체크|조정 허용됨/);
  assert.equal((await snapshot()).state,'off');
  await evaluatePopup(`
    const button=document.querySelector('#revoke');
    button.click();
    while(button.disabled)await new Promise(r=>setTimeout(r,30));
    if(!button.hidden)throw Error('grant still enabled');
  `);
  await visit('/app');
  assert.equal((await snapshot()).state,'off');
  assert.match(await evaluatePopup("document.querySelector('#retry').click()"),/초안 규칙을 체크/);
});

for (const language of ['ko','en']) {
  test('Gemini distinguishes unchecked adaptive monitoring from timing in ' + language, async t => {
    const {evaluatePopup} = await grantedPopup(t, async (page, ctx, optionsUrl) => {
      const options = await ctx.newPage();
      await options.goto(optionsUrl);
      await options.locator('#sites p').waitFor();
      await options.evaluate(language => chrome.storage.local.set({
        language, 'auto:https://gemini.google.com': { monitoring:'adaptive', timing:2, grants:[] },
      }), language);
      await options.reload();
      const row = options.locator('#sites .site');
      await row.locator('.rule-note').waitFor();
      assert.match(await row.locator('.rule-note').innerText(), language === 'ko' ? /경량 진단/ : /light monitoring/);
      assert.equal(await row.locator('button:not(.pause)').innerText(), language === 'ko' ? '적용' : 'Apply');
      await row.locator('input').check();
      assert.equal(await row.locator('.rule-note').isVisible(), false);
      await options.close();
      await page.route('**/*', r => r.fulfill({contentType:'text/html', body:'<textarea></textarea>'}));
      await page.goto(origin + '/app');
    });
    const text = await evaluatePopup('');
    assert.match(text, language === 'ko' ? /초안 규칙을 체크/ : /Select a draft rule/);
    assert.match(text, language === 'ko' ? /조정 승인 없음/ : /Timing off/);
    assert.doesNotMatch(text, /조정 허용됨|검증한 스크립트|Timing allowed|Script version differs/);
  });
}
