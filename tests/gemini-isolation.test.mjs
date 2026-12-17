import test from 'node:test';
import assert from 'node:assert/strict';
import {chromium} from 'playwright';
import {geminiIsolation} from '../benchmarks/gemini-isolation.mjs';

test('Gemini new-chat rehearsal restores and clears only its two own markers',async t=>{
  const browser=await chromium.launch();
  t.after(()=>browser.close());
  const page=await browser.newPage();
  let account=0;
  const url='https://gemini.google.com/app?hl=ko';
  await page.route('**/*',route=>route.fulfill({contentType:'text/html',body:`
    <div contenteditable="true" class="ql-editor"></div>
    <script>
      const box=document.querySelector('div'),key='fixture'+${account};
      box.textContent=localStorage.getItem(key)||'';
      box.oninput=()=>localStorage.setItem(key,box.textContent);
    </script>`}));
  const fast={url:()=>page.url(),locator:s=>page.locator(s),waitForTimeout:async()=>{},reload:o=>page.reload(o)};
  let step=0;
  const change=async()=>{account=step++%2;await page.goto(url)};
  const result=await geminiIsolation(fast,change);
  assert.equal(result.cleared,true);
  assert.equal(step,4);
  const saved=()=>page.evaluate(()=>[localStorage.fixture0,localStorage.fixture1]);
  assert.deepEqual(await saved(),['','']);
  await page.evaluate(()=>localStorage.fixture1='existing draft ');
  step=0;
  await assert.rejects(geminiIsolation(fast,change),/Unexpected draft/);
  assert.equal((await saved())[1],'existing draft ');
  await assert.rejects(geminiIsolation(fast,()=>page.goto(url+'&x=1')),/Unexpected draft/);
});
