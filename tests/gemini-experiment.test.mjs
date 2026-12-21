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

test('Chrome requires explicit experimental consent, arms Gemini only on new chats and honors revocation',{timeout:30000},async t=>{
  const dir=await mkdtemp(join(tmpdir(),'sms-gemini-optin-'));
  let close;
  t.after(async()=>{try{await close?.()}finally{await rm(dir,{recursive:true,force:true,maxRetries:5})}});
  await cp('.output/chrome-mv3',dir,{recursive:true});
  const path=join(dir,'manifest.json');
  const manifest=JSON.parse(await readFile(path,'utf8'));
  assert.equal(manifest.host_permissions,undefined);
  manifest.host_permissions=[origin+'/*'];
  await writeFile(path,JSON.stringify(manifest));
  const {page,evaluatePopup}=await openPopup({after:f=>{close=f}},async p=>{
    await p.route('**/*',r=>r.fulfill({contentType:'text/html',body:'<div role="textbox" contenteditable="true"></div>'}));
    await p.goto(origin+'/app?hl=ko');
  },dir);
  await evaluatePopup('');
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
    rule.click();
    const origin='https://gemini.google.com';
    if(await chrome.runtime.sendMessage({type:'set-mode',origin,mode:'detailed',grants:[rule.value]}))throw Error('invalid grant accepted');
    q('#apply').click();
    while(mode.disabled)await new Promise(r=>setTimeout(r,30));
    if(q('#revoke').hidden)throw Error('not saved');
  `);
  const snapshot=()=>page.evaluate(()=>window[Symbol.for('save-my-ssd.observer.v7')](false).pilot);
  const visit=async route=>{
    await page.goto(origin+route);
    await page.waitForFunction(()=>!!window[Symbol.for('save-my-ssd.observer.v7')],null,{timeout:6000});
  };
  await visit('/app?hl=ko');
  assert.equal((await snapshot()).targetOnly,true);
  await page.evaluate(()=>localStorage.setItem('gemini_chat_drafts_1','x'.repeat(8192)));
  await page.waitForFunction(()=>window[Symbol.for('save-my-ssd.observer.v7')](false).pilot.state==='active',null,{timeout:3000});
  await visit('/app/1234567890abcdef');
  assert.equal((await snapshot()).state,'off');
  await evaluatePopup(`
    const button=document.querySelector('#revoke');
    button.click();
    while(button.disabled)await new Promise(r=>setTimeout(r,30));
    if(!button.hidden)throw Error('grant still enabled');
  `);
  await visit('/app');
  assert.equal((await snapshot()).state,'off');
});
