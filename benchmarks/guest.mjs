import {checkBuild} from './build-check.mjs';
import {inventory} from './assets.mjs';
import {bindings} from '../core/catalog.ts';
// Disposable empty contexts only. No account, existing thread, or saved profile.
import { chromium, firefox } from 'playwright';
import { observePage } from '../.generated/observer.js';
import assert from 'node:assert/strict';

const send = process.argv.includes('--send');
const prompt = 'Reply with OK only.';
for (const [engine, type] of [['chrome', chromium], ['firefox', firefox]]) {
  const browser = await type.launch({ headless:false, ...(engine === 'chrome' ? {channel:'chrome'} : {}) });
  try {
    const page = await browser.newPage();
    await page.goto('https://chatgpt.com/', { waitUntil:'domcontentloaded' });
    if(process.argv.includes('--build-check')){
      try { console.log(JSON.stringify(await checkBuild(page,engine))); }
      catch(e) { console.log(JSON.stringify({engine,eligible:false,error:e.name}));process.exitCode=1; }
      continue;
    }
    const editor = page.locator('textarea:visible,[contenteditable=true]:visible');
    const matches = text => editor.evaluate((el,t) => (el.value ?? el.innerText).trim() === t, text);
    const home = () => page.url() === 'https://chatgpt.com/';
    await editor.waitFor({timeout:15000});
    assert.ok(home() && await matches(''), 'Expected a blank guest composer');
    await editor.click();
    await page.evaluate('('+observePage+')("chatgpt.com","start")');
    const result = {engine,version:browser.version(),editor:await editor.evaluate(el=>
      el.matches('textarea#mobile-composer-prompt')?'mobile-textarea':el.tagName)};
    try {
      await page.keyboard.type(prompt,{delay:180});
      await page.waitForTimeout(2200);
      if (!send) {
        await page.keyboard.insertText('한글'.repeat(256));
        await page.waitForTimeout(1500);
        result.paste = await matches(prompt+'한글'.repeat(256));
      }
      const rules=bindings.find(b=>b.policy.browser===engine && b.policy.scope==='new-chat').signatures;
      result.assets = await inventory(page,rules.filter(r=>!r.assetBase.includes('/test-fixture/')));
      Object.assign(result,await page.evaluate(async () => {
        const s = window[Symbol.for('save-my-ssd.observer.v7')](false);
        return {puts:s.indexedDB.sets,completed:s.committed,local:s.localStorage.sets,
          session:s.sessionStorage.sets,target:(await indexedDB.databases()).some(d=>d.name==='codex-browser-host')};
      }));
    } finally {
      await page.evaluate(()=>{window[Symbol.for('save-my-ssd.observer.v7')](true);});
    }
    if (send) {
      assert.ok(home() && await matches(prompt), 'Unexpected guest state');
      await editor.press('Enter');
      await page.waitForTimeout(4500);
      Object.assign(result,await page.evaluate(text => {
        const body = document.body.innerText;
        return {conversation:location.pathname.startsWith('/c/'),sent:body.includes(text),
          reply:/\bOK\b/.test(body.replace(text,''))};
      }, prompt));
      result.empty = await matches('');
    }
    result.eligible=false;
    result.blockers=['guest',...(!result.target?['no-target-db']:[]),
      ...(!result.assets.some(a=>a.status==='assets-present')?['unverified-assets']:[])];
    console.log(JSON.stringify(result));
  } finally { await browser.close(); }
}
