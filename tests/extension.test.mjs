import { test } from 'node:test';
import assert from 'node:assert/strict';
import { chromium, firefox } from 'playwright';
import { readFile } from 'node:fs/promises';
import { setTimeout as delay } from 'node:timers/promises';
import { resolve } from 'node:path';

test('Chromium toolbar checks storage APIs without touching the chat', { timeout: 15000 }, async t => {
  const dir = resolve('.output/chrome-mv3');
  const ctx = await chromium.launchPersistentContext('', {
    channel: 'chromium', headless: true,
    args: ['--enable-unsafe-extension-debugging', '--disable-extensions-except=' + dir],
  });
  t.after(() => ctx.close());
  const session = await ctx.browser().newBrowserCDPSession();
  const { id } = await session.send('Extensions.loadUnpacked', { path: dir });
  const page = ctx.pages()[0];
  await page.route('**/*', route => route.fulfill({ contentType:'text/html',
    body:'<textarea>untouched</textarea><script>window.events=0;document.oninput=()=>events++;localStorage.setItem("draft","original")</script>'
  }));
  await page.goto('https://chatgpt.com/c/fixture');
  const { targetInfos } = await session.send('Target.getTargets', {filter:[{type:'tab'}]});
  const { targetId } = targetInfos.find(t => t.url === page.url());
  await session.send('Extensions.triggerAction', { id, targetId });
  const url = 'chrome-extension://' + id + '/popup.html';
  // Toolbar popups are separate CDP targets, outside context.pages().
  let popup;
  for (let i = 0; i < 100 && !popup; i++) {
    const targets = await session.send('Target.getTargets');
    popup = targets.targetInfos.find(t => t.url === url);
    if (!popup) await delay(50);
  }
  assert.ok(popup, 'toolbar popup did not open');
  const { sessionId } = await session.send('Target.attachToTarget', { targetId: popup.targetId });
  const response = new Promise((resolve, reject) => {
    session.on('Target.receivedMessageFromTarget', event => {
      const message = JSON.parse(event.message);
      if (event.sessionId !== sessionId || message.id !== 1) return;
      if (message.error || message.result.exceptionDetails) reject(Error(event.message));
      else resolve(message.result.result.value);
    });
  });
  async function readPopup() {
    while (!document.querySelector('#status[data-state]:not([data-state="checking"])')) {
      await new Promise(resolve => setTimeout(resolve, 30));
    }
    return document.body.innerText;
  }
  await session.send('Target.sendMessageToTarget', { sessionId, message: JSON.stringify({
    id: 1, method: 'Runtime.evaluate', params: {
      expression: '(' + readPopup.toString() + ')()', awaitPromise: true,
    },
  }) });
  const text = await response;
  assert.match(text, /ChatGPT/);
  assert.match(text, /API 확인됨/);
  assert.match(text, /IndexedDB/);
  assert.doesNotMatch(text, /fixture|original|untouched/);
  assert.equal(ctx.pages().length, 1);
  assert.deepEqual(await page.evaluate(() => [
    window.events, document.querySelector('textarea').value, localStorage.getItem('draft'),
  ]), [0, 'untouched', 'original']);
});

for (const browser of ['chrome', 'firefox']) {
  test(browser + ' package is popup-only with temporary tab access', async () => {
    const dir = resolve('.output/' + browser + '-mv3');
    const manifest = JSON.parse(await readFile(resolve(dir, 'manifest.json'), 'utf8'));
    assert.equal(manifest.manifest_version, 3);
    assert.equal(manifest.action.default_popup, 'popup.html');
    assert.deepEqual(manifest.permissions.sort(), ['activeTab', 'scripting']);
    for (const key of ['host_permissions', 'content_scripts', 'background']) {
      assert.equal(manifest[key], undefined);
    }
    const html = await readFile(resolve(dir, 'popup.html'), 'utf8');
    assert.doesNotMatch(html, /textarea|editor\.html/);
  });
}

test('Firefox built popup handles denial and retry with a mocked extension bridge', async t => {
  const browser = await firefox.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 344, height: 500 } });
  page.setDefaultTimeout(5000);
  const dir = resolve('.output/firefox-mv3');
  await page.route('**/*', route => {
    const path = new URL(route.request().url()).pathname;
    if (!/^\/(popup\.html|(?:chunks|assets)\/[\w.-]+)$/.test(path)) return route.abort();
    return route.fulfill({ path: resolve(dir, path.slice(1)) });
  });
  await page.addInitScript(() => {
    window.tab = { id: 1, url: 'https://claude.ai/new' };
    window.calls = 0;
    window.browser = {
      runtime: { id: 'mock', getManifest: () => ({ version: '0.1.0' }) },
      tabs: { query: async () => [window.tab] },
      scripting: { executeScript: async ({ func, args }) => {
        if (++window.calls === 1) throw Error('denied');
        return [{ result: func(...args) }];
      } },
    };
  });
  await page.goto('https://claude.ai/popup.html');
  await page.locator('[data-state="denied"]').waitFor();
  assert.equal(await page.locator('#apis').isVisible(), false);
  await page.evaluate(() => {
    localStorage.setItem('draft', 'original');
    const input = document.body.appendChild(document.createElement('textarea'));
    input.value = 'untouched';
    input.hidden = true;
  });
  await page.locator('#retry').click();
  await page.locator('[data-state="ready"]').waitFor();
  assert.equal(await page.locator('#site').innerText(), 'Claude');
  assert.equal(await page.locator('dd[data-ok="true"]').count(), 3);
  assert.deepEqual(await page.evaluate(() => [
    document.querySelector('textarea').value, localStorage.getItem('draft'),
  ]), ['untouched', 'original']);
  await page.evaluate(() => { window.tab.url = 'https://example.org/'; });
  await page.locator('#retry').click();
  await page.locator('[data-state="unsupported"]').waitFor();
  assert.equal(await page.locator('#apis').isVisible(), false);
  assert.equal(await page.evaluate(() => window.calls), 2);
  assert.ok(await page.evaluate(() => document.body.scrollWidth <= innerWidth));
});
