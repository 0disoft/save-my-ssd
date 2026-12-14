import { observe } from '../core/observer.ts';
import { setupDraftFixture } from './draft-fixture.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { chromium, firefox } from 'playwright';
import { cp, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { setTimeout as delay } from 'node:timers/promises';
import { resolve } from 'node:path';

async function openPopup(t, prepare, dir = resolve('.output/chrome-mv3')) {
  const ctx = await chromium.launchPersistentContext('', {
    channel: 'chromium', headless: true,
    args: ['--enable-unsafe-extension-debugging', '--disable-extensions-except=' + dir],
  });
  t.after(() => ctx.close());
  const session = await ctx.browser().newBrowserCDPSession();
  const { id } = await session.send('Extensions.loadUnpacked', { path: dir });
  const page = ctx.pages()[0];
  await prepare(page, ctx, 'chrome-extension://' + id + '/options.html');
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
      // refresh sets status before it finishes loading the site's policy.
      while (!document.querySelector('#status[data-state]:not([data-state="checking"])') ||
          !document.querySelector('#toggle:enabled')) {
        await new Promise(resolve => setTimeout(resolve, 30));
      }
      return document.body.innerText;
    }
    await session.send('Target.sendMessageToTarget', { sessionId, message: JSON.stringify({
      id: 1, method: 'Runtime.evaluate', params: { userGesture: true,
        expression: '(async()=>{' + expression + ';return (' + readPopup.toString() + ')()})()', awaitPromise: true,
      },
    }) });
    return response;
  }
  return { evaluatePopup, page, ctx, url };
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
  const snapshot = await page.evaluate(() => window[Symbol.for('save-my-ssd.observer.v6')](false));
  assert.equal(snapshot.localStorage.sets, 1);
  assert.equal(snapshot.sessionStorage.clears, 1);
  assert.doesNotMatch(await evaluatePopup(''), /저장 API 호출 결과/);
  await evaluatePopup("document.querySelector('#analysis').open = true");
  const updated = await evaluatePopup("document.querySelector('#retry').click()");
  assert.match(updated, /8 B/);
  assert.match(updated, /가상 병합 시 감소 후보 0건/);
  assert.match(updated, /localStorage\s+1\s+1\s+0/);
  assert.match(updated, /sessionStorage\s+1\s+1\s+0/);
  assert.match(await evaluatePopup("document.querySelector('#toggle').click()"), /관측 종료/);
  assert.equal(await page.evaluate(() => typeof window[Symbol.for('save-my-ssd.observer.v6')]), 'undefined');
  assert.equal(ctx.pages().length, 1);
  assert.deepEqual(await page.evaluate(() => [
    window.events, document.querySelector('textarea').value, localStorage.getItem('draft'),
  ]), [0, 'untouched', 'original']);
});

for (const browser of ['chrome', 'firefox']) {
  test(browser + ' package requests only optional host access and has no static content script', async () => {
    const dir = resolve('.output/' + browser + '-mv3');
    const manifest = JSON.parse(await readFile(resolve(dir, 'manifest.json'), 'utf8'));
    assert.equal(manifest.manifest_version, 3);
    assert.equal(manifest.action.default_popup, 'popup.html');
    assert.deepEqual(manifest.permissions.sort(), ['activeTab', 'scripting', 'storage']);
    assert.deepEqual(manifest.optional_host_permissions.sort(), ['http://*/*', 'https://*/*']);
    assert.ok(manifest.background);
    for (const key of ['host_permissions', 'content_scripts']) {
      assert.equal(manifest[key], undefined);
    }
    const html = await readFile(resolve(dir, 'popup.html'), 'utf8');
    assert.doesNotMatch(html, /textarea|editor\.html/);
  });
}

test('Firefox built popup handles denial and retry with a mocked extension bridge', async t => {
  const browser = await firefox.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 364, height: 600 } });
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
      runtime: { id: 'mock', getManifest: () => ({ version: '0.12.0' }) },
      storage: { local: { get: async () => ({}) } },
      permissions: { request: async options => { window.requested = options.origins; return false; } },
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
  await page.locator('#policy-title').click();
  await page.locator('#mode').selectOption('diagnose');
  await page.locator('#apply').click();
  await page.getByText(/권한 요청을 취소/).waitFor();
  assert.deepEqual(await page.evaluate(() => window.requested), ['https://claude.ai/*']);
  assert.equal(await page.locator('#pilot-mode').isDisabled(), true);
  await page.locator('#policy-title').click();
  assert.deepEqual(await page.evaluate(() => [
    document.querySelector('textarea').value, localStorage.getItem('draft'),
  ]), ['untouched', 'original']);
  await page.evaluate('window.browser.runtime.sendMessage = async m => (' + observe.toString() +
    ')("claude.ai",m.command)');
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
  await page.locator('#analysis summary').first().click();
  assert.match(await page.locator('#duplicates').innerText(), /동일 값 1 .*비교 2회/);
  assert.equal(await page.locator('#volume').innerText(), '14 B');
  assert.doesNotMatch(await page.locator('#metrics').innerText(), /original|draft|secret/);
  await page.locator('#toggle').click();
  await page.locator('[data-state="stopped"]').waitFor();
  const before = await page.evaluate(() => window.calls);
  await page.evaluate(() => { window.tab.url = 'about:config'; });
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

test('Chromium diagnoses a generic HTTP origin without host grants', { timeout: 15000 }, async t => {
  const { evaluatePopup, page } = await openPopup(t, async tab => {
    await tab.route('**/*', route => route.fulfill({ contentType: 'text/html', body: '<main></main>' }));
    await tab.goto('http://example.org:8080/private/path?key=secret');
  });
  const text = await evaluatePopup('');
  assert.match(text, /example.org:8080/);
  assert.doesNotMatch(text, /private|secret|간격 조정/);
  assert.match(await evaluatePopup("document.querySelector('#toggle').click()"), /관측 중/);
  await page.evaluate(() => localStorage.setItem('key', 'hello'));
  assert.match(await evaluatePopup("document.querySelector('#retry').click()"), /5 B/);
});

// Test an approved synthetic origin without accepting any real permission prompt.
const rounds = Number(process.env.SMS_NAVIGATIONS || 4);
test('Chromium registers, scopes and removes automatic observation', { timeout: 20000 + rounds * 4000 }, async t => {
  const dir = await mkdtemp(resolve(tmpdir(), 'sms-grant-'));
  try {
    await cp(resolve('.output/chrome-mv3'), dir, { recursive: true });
    const path = resolve(dir, 'manifest.json');
    const manifest = JSON.parse(await readFile(path, 'utf8'));
    manifest.host_permissions = ['https://fixture.example/*'];
    await writeFile(path, JSON.stringify(manifest));
    const { page, evaluatePopup, ctx, url } = await openPopup(t, async tab => {
      await tab.route('**/*', route => route.fulfill({ contentType: 'text/html', body: '<main></main>' }));
      await tab.goto('https://fixture.example/first');
    }, dir);
    assert.match(await evaluatePopup(''), /자동 실행 끔/);
    const enabled = await evaluatePopup(`
      document.querySelector('#automation').open = true;
      const mode = document.querySelector('#mode');
      mode.value = 'diagnose';
      mode.dispatchEvent(new Event('change'));
      document.querySelector('#apply').click();
      while (mode.disabled) await new Promise(r => setTimeout(r, 25));
    `);
    assert.match(enabled, /사이트 설정 · 자동 진단/);
    await page.goto('https://fixture.example:8888/other-port');
    await page.waitForLoadState('networkidle');
    assert.equal(await page.evaluate(() => typeof window[Symbol.for('save-my-ssd.observer.v6')]), 'undefined');
    await page.goto('https://fixture.example/next');
    await page.waitForFunction(() => !!window[Symbol.for('save-my-ssd.observer.v6')], null, { timeout: 4000 });
    assert.ok(await page.evaluate(() => window[Symbol.for('save-my-ssd.observer.v6')](false).automatic));
    assert.ok(await page.evaluate(() => window[Symbol.for('save-my-ssd.observer.v6')](false).light));
    const control = await ctx.newPage();
    await control.goto(url.replace('popup.html', 'options.html'));
    control.setDefaultTimeout(5000);
    await control.locator('.site').waitFor();
    await control.locator('#query').fill('not-listed');
    assert.equal(await control.locator('.site').count(), 0);
    await control.locator('#query').fill('fixture');
    await control.locator('#sites .pause').click();
    await control.getByText('재개', { exact: true }).waitFor();
    await page.waitForFunction(() => !window[Symbol.for('save-my-ssd.observer.v6')], null, { timeout: 4000 });
    await control.waitForFunction(async () => (await chrome.scripting.getRegisteredContentScripts()).length === 0);
    await control.locator('#sites .pause').click();
    await control.waitForFunction(async () => (await chrome.scripting.getRegisteredContentScripts()).length === 1);
    // This persistent context is a fresh test-only profile. The next document
    // must wake a new worker and honor the persisted mode without onStartup.
    const cdp = await ctx.newCDPSession(page);
    const worker = ctx.serviceWorkers().find(w => w.url().startsWith('chrome-extension://'));
    assert.ok(worker);
    const closed = worker.waitForEvent('close', { timeout: 4000 });
    await cdp.send('ServiceWorker.enable');
    await cdp.send('ServiceWorker.stopAllWorkers');
    await closed;
    await cdp.detach();
    await page.reload();
    await page.waitForFunction(() => !!window[Symbol.for('save-my-ssd.observer.v6')], null, { timeout: 4000 });
    await control.locator('#enabled').check();
    await control.locator('#history').waitFor();
    const sample = async tab => {
      await tab.waitForFunction(() => !!window[Symbol.for('save-my-ssd.observer.v6')], null, { timeout: 4000 });
      await tab.evaluate(() => localStorage.setItem('test', 'abc'));
    };
    await page.bringToFront();
    await page.reload();
    for (let i = 0; i < rounds; i++) {
      await sample(page);
      if (i % 2) await page.reload();
      else await page.goto('https://fixture.example/doc-' + i);
    }
    const row = () => control.evaluate(async () =>
      Object.entries(await chrome.storage.local.get(null)).find(([k]) => k.startsWith('daily:'))?.[1]);
    await control.waitForFunction(n => Number(document.querySelector('#calls').textContent) >= n, rounds);
    const daily = await row();
    t.diagnostic(JSON.stringify({ rounds, sessions: daily.sessions, calls: daily.calls, unfinished: Object.keys(daily.open).length }));
    assert.equal(daily.calls, rounds);
    assert.equal(daily.sessions, rounds);
    assert.equal(daily.detail.lightSessions, rounds);
    const extra = await ctx.newPage();
    await extra.route('**/*', route => route.fulfill({ contentType: 'text/html', body: '<main></main>' }));
    await extra.goto('https://fixture.example/close');
    await sample(extra);
    await extra.close();
    await control.waitForFunction(n => Number(document.querySelector('#calls').textContent) === n, rounds + 1);
    await page.bringToFront();
    await sample(page);
    await page.evaluate(() => {
      window.dispatchEvent(new Event('beforeunload'));
      window.dispatchEvent(new Event('beforeunload'));
    });
    await control.bringToFront();
    await control.waitForFunction(n => Number(document.querySelector('#calls').textContent) === n, rounds + 2);
    control.on('dialog', dialog => dialog.accept());
    await control.locator('#clear').click();
    await control.locator('#empty').waitFor();
    // Simulate losing the setting. Required fixture grants cannot be revoked like user grants.
    await control.evaluate(() => chrome.storage.local.remove('auto:https://fixture.example'));
    await page.waitForFunction(() => !window[Symbol.for('save-my-ssd.observer.v6')], null, { timeout: 4000 });
    await control.evaluate(() => chrome.runtime.sendMessage({
      type: 'set-mode', origin: 'https://fixture.example', mode: 'off',
    }));
    assert.deepEqual(await control.evaluate(() => chrome.scripting.getRegisteredContentScripts()), []);
    assert.equal(await row(), undefined);
    await ctx.close();
  } finally {
    assert.equal(resolve(dir, '..'), resolve(tmpdir()));
    assert.match(dir.slice(resolve(tmpdir()).length + 1), /^sms-grant-[a-z0-9]+$/i);
    await rm(dir, { recursive: true, force: true });
  }
});

test('options, English popup and one local summary for 1000 calls', { timeout: 22000 }, async t => {
  let options;
  const { evaluatePopup, page } = await openPopup(t, async (tab, ctx, optionsURL) => {
    options = await ctx.newPage();
    options.setDefaultTimeout(5000);
    await options.goto(optionsURL);
    await options.locator('#sites p').waitFor();
    assert.equal(await options.locator('#enabled').isChecked(), false);
    await options.locator('#language').selectOption('en');
    await options.getByText('Site settings & history', { exact: true }).waitFor();
    await options.locator('#sites p').waitFor();
    await options.locator('#enabled').check();
    await options.locator('#history').waitFor();
    await options.evaluate(() => {
      window.changes = 0;
      chrome.storage.onChanged.addListener(changes => {
        if (Object.keys(changes).some(k => k.startsWith('daily:'))) window.changes++;
      });
    });
    await tab.bringToFront();
    await tab.route('**/*', route => route.fulfill({ contentType:'text/html', body:'<main></main>' }));
    await tab.goto('https://notes.example/private?account=secret');
  });
  assert.match(await evaluatePopup(''), /APIs detected/);
  assert.match(await evaluatePopup("document.querySelector('#toggle').click()"), /Monitoring/);
  await page.evaluate(() => {
    for (let i = 0; i < 1000; i++) localStorage.setItem('sensitive', 'draft');
  });
  const running = await evaluatePopup("document.querySelector('#retry').click()");
  assert.doesNotMatch(running, /[가-힣]/);
  assert.match(running, /Size coverage 100%/);
  assert.equal(await options.evaluate(() => window.changes), 0);
  assert.match(await evaluatePopup("document.querySelector('#toggle').click()"), /Stopped/);
  await options.locator('#rows tr').waitFor();
  assert.equal(await options.evaluate(() => window.changes), 1);
  assert.equal(await options.locator('#calls').textContent(), '1,000');
  assert.equal(await options.locator('#rows td').nth(1).innerText(), 'notes.example');
  const settings = await options.evaluate(() => chrome.storage.local.get(null));
  const recorded = Object.entries(settings).find(([key]) => key.startsWith('daily:'))[1];
  assert.equal(recorded.insight.detailedCalls, 1000);
  assert.equal(recorded.insight.repeats, 999);
  assert.doesNotMatch(JSON.stringify(settings), /secret|sensitive|draft|private/);
  await options.locator('#period').selectOption('30');
  assert.equal(await options.locator('#chart span').count(), 30);
  await options.bringToFront();
  options.on('dialog', dialog => dialog.accept());
  await options.locator('#sort').selectOption('repeat');
  assert.match(await options.locator('#ranking b').innerText(), /99.9%/);
  await options.getByRole('button', { name: 'notes.example Exclude' }).click();
  await options.locator('#empty').waitFor();
  await options.locator('.exclusions summary').click();
  await options.getByRole('button', { name: 'notes.example Allow' }).click();
  await options.waitForFunction(() => !document.querySelector('#excluded button'));
  const times = await options.evaluate(async item => {
    const data = {};
    for (let offset = 0; offset < 30; offset++) {
      const d = new Date();
      d.setDate(d.getDate() - offset);
      const day = [d.getFullYear(), String(d.getMonth() + 1).padStart(2, '0'), String(d.getDate()).padStart(2, '0')].join('-');
      for (let i = 0; i < 100; i++) data['daily:' + day + ':site' + i + '.example'] = item;
    }
    const start = performance.now();
    await chrome.storage.local.set(data);
    while (!document.querySelector('#rows td')) await new Promise(r => setTimeout(r, 10));
    const loaded = performance.now();
    const filter = document.querySelector('#filter');
    filter.value = 'site55.';
    filter.dispatchEvent(new Event('input'));
    return [loaded - start, performance.now() - loaded];
  }, recorded);
  t.diagnostic('3000 rows, storage + render / filter ms ' + times.join(' / '));
  assert.equal(await options.locator('#rows tr').count(), 25);
  assert.equal(await options.locator('#ranking strong').innerText(), 'site55.example');
  await options.locator('#dailyNext').click();
  assert.equal(await options.locator('#rows tr').count(), 5);
  await options.getByRole('button', { name: 'site55.example Delete history' }).click();
  await options.locator('#empty').waitFor();
  await options.locator('#reset').click();
  assert.equal(await options.locator('#ranking strong').count(), 8);
  assert.equal(await options.locator('#calls').innerText(), '693,000');
  await options.locator('#clear').click();
  await options.locator('#empty').waitFor();
  assert.ok(await options.locator('#enabled').isChecked());
  await options.locator('#enabled').uncheck();
  await options.locator('#history').waitFor({ state: 'hidden' });
  assert.deepEqual(await options.evaluate(() => chrome.storage.local.get(null)), { language: 'en' });
});

test('Chrome compares only completed matching ChatGPT input sessions', { timeout: 40000 }, async t => {
  let options;
  const { page, evaluatePopup } = await openPopup(t, async (tab, ctx, url) => {
    options = await ctx.newPage();
    options.setDefaultTimeout(6000);
    await options.goto(url);
    await options.locator('#enabled').check();
    await options.locator('#history').waitFor();
    await tab.bringToFront();
    await setupDraftFixture(tab);
    await tab.evaluate(() => {
      const now = performance.now.bind(performance);
      window.offset = 0;
      Object.defineProperty(performance, 'now', { value: () => now() + window.offset });
      window.P = () => { window.commit = write(); };
    });
  });
  await evaluatePopup('');
  for (let i = 0; i < 6; i++) {
    const pilot = i % 2 === 1;
    const click = "document.querySelector('#toggle').click()";
    await evaluatePopup((pilot ? "document.querySelector('#optimize').click();" : '') + click);
    await page.evaluate(() => write());
    await page.locator('div').focus();
    if (pilot) await page.waitForFunction(() => window[Symbol.for('save-my-ssd.observer.v6')](false).pilot.state === 'active');
    for (let j = 0; j < 10; j++) {
      await page.keyboard.insertText('x');
      if (!pilot || j < 9) await page.evaluate(() => clearTimeout(window.timer));
    }
    await page.evaluate(async pilot => {
      if (pilot) {
        window.dispatchEvent(new Event('blur'));
        await window.commit;
      } else for (let j = 0; j < 3; j++) await write();
      window.offset += 12000;
    }, pilot);
    await evaluatePopup(click);
    if (i < 5) assert.equal(await options.locator('#rates').isVisible(), false);
  }
  await options.locator('#rates').waitFor();
  assert.equal(await options.locator('#before').innerText(), '0.400');
  assert.equal(await options.locator('#after').innerText(), '0.200');
  assert.equal(await options.locator('#delta').innerText(), '-50%');
});
