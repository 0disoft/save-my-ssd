import { setupDraftFixture } from './draft-fixture.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { chromium, firefox } from 'playwright';
import { readFile } from 'node:fs/promises';
import { setTimeout as delay } from 'node:timers/promises';
import { resolve } from 'node:path';

async function openPopup(t, prepare) {
  const dir = resolve('.output/chrome-mv3');
  const ctx = await chromium.launchPersistentContext('', {
    channel: 'chromium', headless: true,
    args: ['--enable-unsafe-extension-debugging', '--disable-extensions-except=' + dir],
  });
  t.after(() => ctx.close());
  const session = await ctx.browser().newBrowserCDPSession();
  const { id } = await session.send('Extensions.loadUnpacked', { path: dir });
  const page = ctx.pages()[0];
  await prepare(page);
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
  async function evaluatePopup(expression) {
    const response = new Promise((resolve, reject) => {
      const receive = event => {
        const message = JSON.parse(event.message);
        if (event.sessionId !== sessionId || message.id !== 1) return;
        session.off('Target.receivedMessageFromTarget', receive);
        if (message.error || message.result.exceptionDetails) reject(Error(event.message));
        else resolve(message.result.result.value);
      };
      session.on('Target.receivedMessageFromTarget', receive);
    });
    async function readPopup() {
      while (!document.querySelector('#status[data-state]:not([data-state="checking"])')) {
        await new Promise(resolve => setTimeout(resolve, 30));
      }
      return document.body.innerText;
    }
    await session.send('Target.sendMessageToTarget', { sessionId, message: JSON.stringify({
      id: 1, method: 'Runtime.evaluate', params: {
        expression: '(async()=>{' + expression + ';return (' + readPopup.toString() + ')()})()', awaitPromise: true,
      },
    }) });
    return response;
  }
  return { evaluatePopup, page, ctx };
}

test('Chromium toolbar checks storage APIs without touching the chat', { timeout: 15000 }, async t => {
  const { evaluatePopup, page, ctx } = await openPopup(t, async page => {
    await page.route('**/*', route => route.fulfill({ contentType:'text/html',
      body:'<textarea>untouched</textarea><script>window.events=0;document.oninput=()=>events++;localStorage.setItem("draft","original")</script>'
    }));
    await page.goto('https://chatgpt.com/c/fixture');
  });
  const text = await evaluatePopup('');
  assert.match(text, /ChatGPT/);
  assert.match(text, /API 확인됨/);
  assert.match(text, /IndexedDB/);
  assert.doesNotMatch(text, /fixture|original|untouched/);
  assert.match(await evaluatePopup("document.querySelector('#toggle').click()"), /관측 중/);
  await page.evaluate(() => {
    localStorage.setItem('draft', 'original');
    sessionStorage.clear();
  });
  const snapshot = await page.evaluate(() => window[Symbol.for('save-my-ssd.observer.v5')](false));
  assert.equal(snapshot.localStorage.sets, 1);
  assert.equal(snapshot.sessionStorage.clears, 1);
  const updated = await evaluatePopup("document.querySelector('#retry').click()");
  assert.match(updated, /8 B/);
  assert.match(updated, /가상 병합 시 감소 후보 0건/);
  assert.match(updated, /localStorage\s+1\s+1\s+0/);
  assert.match(updated, /sessionStorage\s+1\s+1\s+0/);
  assert.match(await evaluatePopup("document.querySelector('#toggle').click()"), /관측 종료/);
  assert.equal(await page.evaluate(() => typeof window[Symbol.for('save-my-ssd.observer.v5')]), 'undefined');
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
      runtime: { id: 'mock', getManifest: () => ({ version: '0.5.0' }) },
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
  await page.locator('#compare').check();
  await page.locator('#toggle').click();
  await page.locator('[data-state="running"]').waitFor();
  await page.evaluate(() => {
    localStorage.setItem('draft', 'original');
    sessionStorage.setItem('test', 'secret');
    sessionStorage.removeItem('test');
  });
  await page.locator('#retry').click();
  await page.locator('[data-state="running"]').waitFor();
  assert.match(await page.locator('#duplicates').innerText(), /동일 값 1 .*비교 2회/);
  assert.equal(await page.locator('#volume').innerText(), '14 B');
  assert.doesNotMatch(await page.locator('#metrics').innerText(), /original|draft|secret/);
  await page.locator('#toggle').click();
  await page.locator('[data-state="stopped"]').waitFor();
  const before = await page.evaluate(() => window.calls);
  await page.evaluate(() => { window.tab.url = 'https://example.org/'; });
  await page.locator('#retry').click();
  await page.locator('[data-state="unsupported"]').waitFor();
  assert.equal(await page.locator('#apis').isVisible(), false);
  assert.equal(await page.evaluate(() => window.calls), before);
  assert.ok(await page.evaluate(() => document.body.scrollWidth <= innerWidth));
});

test('built Chromium pilot is opt-in and stops the native scheduling experiment', { timeout: 15000 }, async t => {
  const { evaluatePopup, page } = await openPopup(t, setupDraftFixture);
  assert.match(await evaluatePopup(''), /초안 저장 간격 조정/);
  assert.match(await evaluatePopup("document.querySelector('#toggle').click()"), /관측 중/);
  assert.ok(await page.evaluate(() => original[0] === setTimeout));
  await evaluatePopup("document.querySelector('#toggle').click()");
  const enabled = await evaluatePopup("document.querySelector('#optimize').click(); document.querySelector('#toggle').click()");
  assert.match(enabled, /호환성 확인 대기/);
  await page.evaluate(() => write());
  await page.locator('div').focus();
  await page.keyboard.insertText('test');
  const measured = await evaluatePopup("document.querySelector('#retry').click()");
  assert.match(measured, /대상 저장 1회 · 예약 조정 1회/);
  const disabled = await evaluatePopup("document.querySelector('#disable').click()");
  assert.match(disabled, /안전 모드/);
  assert.match(disabled, /직접 간격 조정을 해제/);
  assert.ok(await page.evaluate(() => original[0] === setTimeout && original[1] === clearTimeout));
  assert.deepEqual(await page.evaluate(() => saves), ['test']);
  await evaluatePopup("document.querySelector('#toggle').click()");
  assert.deepEqual(await page.evaluate(() => saves), ['test']);
  assert.ok(await page.evaluate(() => original[0] === setTimeout && original[1] === clearTimeout));
});
