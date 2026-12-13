import { test } from 'node:test';
import assert from 'node:assert/strict';
import { chromium } from 'playwright';
import { resolve } from 'node:path';

test('built Chromium extension opens a detached editor and inserts only on request', async t => {
  const dir = resolve('.output/chrome-mv3');
  const ctx = await chromium.launchPersistentContext('', {
    channel: 'chromium', headless: true,
    args: ['--enable-unsafe-extension-debugging', '--disable-extensions-except=' + dir, '--load-extension=' + dir],
  });
  t.after(() => ctx.close());
  const worker = ctx.serviceWorkers()[0] ?? await ctx.waitForEvent('serviceworker', {timeout:5000});
  const page = ctx.pages()[0];
  await page.route('**/*', route => route.fulfill({ contentType:'text/html',
    body:'<div id="prompt-textarea" contenteditable="true" style="white-space:pre-wrap"><p><br></p></div><script>window.events=0;document.oninput=()=>events++</script>'
  }));
  await page.goto('https://chatgpt.com/c/fixture');
  const session = await ctx.browser().newBrowserCDPSession();
  const {targetInfos} = await session.send('Target.getTargets', {filter:[{type:'tab'}]}); const targetInfo = targetInfos.find(t => t.type === 'tab');
  assert.ok(await worker.evaluate(() => chrome.action.onClicked.hasListeners()));
  const popup = ctx.waitForEvent('page', {timeout:5000});
  await session.send('Extensions.triggerAction', { id:new URL(worker.url()).host, targetId: targetInfo.targetId });
  const editor = await popup;
  editor.setDefaultTimeout(4000);
  const draft = '한글 테스트\n    echo "<img>"';
  await editor.locator('textarea').fill(draft);
  assert.equal(await page.evaluate(() => window.events), 0);
  await editor.locator('#insert').click();
  await editor.waitForFunction(() => !document.querySelector('#insert').disabled);
  assert.match(await editor.locator('output').innerText(), /넣었습니다/);
  assert.equal(await page.evaluate(() => window.events), 1);
  assert.equal(await page.locator('#prompt-textarea').innerText(), draft);
});
