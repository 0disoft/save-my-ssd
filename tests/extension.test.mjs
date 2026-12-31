import { timingNotice } from '../ui/timing.ts';
import { fields, markCheckpoint, mergeDaily } from '../core/daily.ts';
import { day } from '../core/history-schema.ts';
import { openPopup } from './chromium.mjs';
import { observe } from '../core/observer.ts';
import { setupDraftFixture } from './draft-fixture.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { chromium, firefox } from 'playwright';
import { cp, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { resolve } from 'node:path';

test('packaged consent notices use the site limits from the stable catalog',async()=>{
  for(const file of ['popup.html','options.html']){
    const html=await readFile(resolve('.output/chrome-mv3',file),'utf8');
    assert.match(html,/ChatGPT 최대 1초 · Gemini 최대 900ms/);
    assert.match(html,/ChatGPT up to 1 s · Gemini up to 900 ms/);
    assert.doesNotMatch(html,/__DRAFT_LIMIT_/);
    const firefox=await readFile(resolve('.output/firefox-mv3',file),'utf8');
    assert.doesNotMatch(firefox,/__DRAFT_LIMIT_|ChatGPT 최대|Gemini 최대/);
  }
});

test('Chromium toolbar checks storage APIs without touching the chat', { timeout: 15000 }, async t => {
  const { evaluatePopup, page, ctx } = await openPopup(t, async page => {
    await page.route('**/*', route => route.fulfill({ contentType:'text/html',
      body:'<textarea>untouched</textarea><script>window.events=0;document.oninput=()=>events++;localStorage.setItem("draft","original")</script>'
    }));
    await page.goto('https://chatgpt.com/c/fixture');
  });
  const text = await evaluatePopup('');
  assert.match(text, /ChatGPT/);
  assert.match(text, /Chrome 기본 새 채팅/);
  assert.match(text, /진단만/);
  assert.doesNotMatch(text, /조정 중/);
  assert.doesNotMatch(text,/새 채팅 자동 조정 허용|조정 허용됨/);
  assert.match(text, /API 확인됨/);
  assert.doesNotMatch(text, /IndexedDB/);
  assert.match(await evaluatePopup("document.querySelector('#advanced summary').click()"), /IndexedDB/);
  assert.doesNotMatch(text, /fixture|original|untouched/);
  assert.match(await evaluatePopup("document.querySelector('#toggle').click()"), /관측 중/);
  await page.evaluate(() => {
    localStorage.setItem('draft', 'original');
    sessionStorage.clear();
  });
  const snapshot = await page.evaluate(() => window[Symbol.for('save-my-ssd.observer.v7')](false));
  assert.equal(snapshot.localStorage.sets, 1);
  assert.equal(snapshot.sessionStorage.clears, 1);
  assert.doesNotMatch(await evaluatePopup(''), /저장 API 호출 결과/);
  await evaluatePopup("document.querySelector('#analysis').open = true");
  const updated = await evaluatePopup("document.querySelector('#retry').click()");
  assert.match(updated, /8 B/);
  assert.match(updated, /가상 병합 시 감소 후보 0건/);
  assert.match(updated, /250 ms\s+0\s+0 B/);
  assert.match(updated, /500 ms\s+0\s+0 B/);
  assert.match(updated, /1,000 ms\s+0\s+0 B/);
  assert.match(updated, /localStorage\s+1\s+1\s+0/);
  assert.match(updated, /sessionStorage\s+1\s+1\s+0/);
  assert.match(await evaluatePopup("document.querySelector('#toggle').click()"), /관측 종료/);
  assert.equal(await page.evaluate(() => typeof window[Symbol.for('save-my-ssd.observer.v7')]), 'undefined');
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
      runtime: { id: 'mock', getManifest: () => ({ version: '1.93.0' }) },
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
  assert.match(await page.locator('#pilot-status').innerText(), /진단만 가능합니다/);
  assert.equal(await page.locator('dd[data-ok="true"]').count(), 3);
  await page.locator('#policy-title').click();
  await page.locator('#mode').selectOption('diagnose');
  await page.locator('#apply').click();
  await page.getByText(/권한 요청을 취소/).waitFor();
  assert.deepEqual(await page.evaluate(() => window.requested), ['https://claude.ai/*']);
  assert.equal(await page.locator('#grants input').count(), 0);
  await page.locator('#policy-title').click();
  assert.deepEqual(await page.evaluate(() => [
    document.querySelector('textarea').value, localStorage.getItem('draft'),
  ]), ['untouched', 'original']);
  await page.evaluate('window.browser.runtime.sendMessage = async m => (' + observe.toString() +
    ')("claude.ai",m.command)');
  await page.locator('#advanced summary').click();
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
  assert.equal(await page.locator('#done').innerText(), '0 B');
  assert.doesNotMatch(await page.locator('#metrics').innerText(), /original|draft|secret/);
  await page.locator('#toggle').click();
  await page.locator('[data-state="stopped"]').waitFor();
  for (const url of ['https://chatgpt.com/', 'https://gemini.google.com/app']) {
    await page.goto(new URL('/popup.html',url).href);
    await page.locator('[data-state="denied"]').waitFor();
    await page.evaluate(url => { window.tab.url = url; }, url);
    await page.locator('#retry').click();
    await page.locator('[data-state="ready"]').waitFor();
    assert.match(await page.locator('#pilot-status').innerText(), /진단만 가능합니다/);
    assert.equal(await page.locator('#grants input').count(), 0);
    assert.equal(await page.locator('#quick').isVisible(), false);
  }
  const before = await page.evaluate(() => window.calls);
  await page.evaluate(() => { window.tab.url = 'about:config'; });
  await page.locator('#retry').click();
  await page.locator('[data-state="unsupported"]').waitFor();
  assert.equal(await page.locator('#apis').isVisible(), false);
  assert.equal(await page.evaluate(() => window.calls), before);
  assert.ok(await page.evaluate(() => document.body.scrollWidth <= innerWidth));
});

test('built Chromium pilot is opt-in and stops the native scheduling experiment', { timeout: 15000 }, async t => {
  const { evaluatePopup, page } = await openPopup(t, page => setupDraftFixture(page));
  assert.match(await evaluatePopup(''), /초안 저장 간격 조정/);
  assert.match(await evaluatePopup("document.querySelector('#toggle').click()"), /관측 중/);
  assert.ok(await page.evaluate(() => original[0] === setTimeout));
  await evaluatePopup("document.querySelector('#toggle').click()");
  const enabled = await evaluatePopup("document.querySelector('#optimize').click(); document.querySelector('#toggle').click()");
  assert.match(enabled, /대상 저장 확인 중/);
  assert.match(enabled, /대기/);
  assert.doesNotMatch(enabled, /조정 중/);
  await page.evaluate(() => write());
  const one = await page.evaluate(() => window[Symbol.for('save-my-ssd.observer.v7')](false));
  assert.deepEqual([one.indexedDB.sets, one.indexedDB.succeeded, one.committed], [1,1,1]);
  await page.locator('div').focus();
  await page.keyboard.insertText('test');
  const measured = await evaluatePopup("document.querySelector('#retry').click()");
  assert.match(measured, /자동 최적화 중 · 1건 대기|조정 후 저장 미확인/);
  assert.doesNotMatch(measured, /조정 후 저장 확인|조정 후 저장 호출 완료/);
  await evaluatePopup(`
    if (document.querySelector('#timers').open || document.body.innerText.includes('대상 저장')) throw Error('Expected collapsed draft details');
    document.querySelector('#timers summary').click();
    if (!document.querySelector('#writes').offsetWidth) throw Error('Missing draft counts');
    if (document.querySelector('#status').textContent.includes('1건 대기') &&
        document.querySelector('#phase').innerText.trim() !== '조정 중') throw Error('Expected adjusting');
    if (!['자동 최적화 중 · 1건 대기','조정 후 저장 미확인'].includes(document.querySelector('#status').textContent) ||
        !document.querySelector('#pilot-status').hidden ||
        document.querySelector('#writes').textContent!=='1' ||
        document.querySelector('#adjusted').textContent!=='1' ||
        document.querySelector('#merges').offsetWidth) throw Error('Unexpected timing counters');
  `);
  const disabled = await evaluatePopup("document.querySelector('#disable').click()");
  assert.match(disabled, /안전 모드/);
  assert.match(disabled, /저장 간격은 사이트가 정합니다/);
  assert.match(disabled, /중단/);
  assert.doesNotMatch(disabled, /조정 중/);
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
  const refreshed = await evaluatePopup("document.querySelector('#retry').click()");
  assert.match(refreshed, /5 B/);
  assert.doesNotMatch(refreshed, /저장 API 호출 결과|hello|private|secret/);
  assert.match(await evaluatePopup("document.querySelector('#analysis summary').click()"), /5 B/);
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
      if(!document.querySelector("#mode").checkVisibility())throw Error("Site settings must be visible");
      const mode = document.querySelector('#mode');
      mode.value = 'diagnose';
      mode.dispatchEvent(new Event('change'));
      document.querySelector('#apply').click();
      while (mode.disabled) await new Promise(r => setTimeout(r, 25));
    `);
    assert.match(enabled, /사이트 설정 · 자동 진단/);
    await page.goto('https://fixture.example:8888/other-port');
    await page.waitForLoadState('networkidle');
    assert.equal(await page.evaluate(() => typeof window[Symbol.for('save-my-ssd.observer.v7')]), 'undefined');
    await page.goto('https://fixture.example/next');
    await page.waitForFunction(() => !!window[Symbol.for('save-my-ssd.observer.v7')], null, { timeout: 4000 });
    assert.ok(await page.evaluate(() => window[Symbol.for('save-my-ssd.observer.v7')](false).automatic));
    assert.ok(await page.evaluate(() => window[Symbol.for('save-my-ssd.observer.v7')](false).light));
    const control = await ctx.newPage();
    await control.goto(url.replace('popup.html', 'options.html'));
    control.setDefaultTimeout(5000);
    await control.locator('.site').waitFor();
    await control.waitForFunction(() => document.querySelector('#usage').textContent.includes('B'));
    const originalRow = await control.locator('.site').elementHandle();
    await control.locator('#query').fill('not-listed');
    assert.equal(await control.locator('.site').count(), 0);
    await control.locator('#query').fill('fixture');
    assert.ok(await originalRow.evaluate(row => row === document.querySelector('.site')));
    await control.locator('#sites .pause').click();
    await control.locator('#notice').filter({ hasText: '자동 실행을 일시 중지했습니다' }).waitFor();
    await control.getByText('재개', { exact: true }).waitFor();
    await page.waitForFunction(() => !window[Symbol.for('save-my-ssd.observer.v7')], null, { timeout: 4000 });
    await control.waitForFunction(async () => (await chrome.scripting.getRegisteredContentScripts()).length === 0);
    await control.locator('#sites .pause').click();
    await control.waitForFunction(async () => (await chrome.scripting.getRegisteredContentScripts()).length === 1);
    // The registration list can change before the worker acknowledges resume.
    await control.locator('#notice').filter({ hasText: '다음 방문부터 재개합니다' }).waitFor();
    // This persistent context is a fresh test-only profile. The next document
    // must wake a new worker and honor the persisted mode without onStartup.
    // Chromium can retain a worker target across stops. Check the extension's
    // actual running status instead of waiting for Playwright to drop a handle.
    const cdp = await ctx.newCDPSession(control);
    const script = new URL(manifest.background.service_worker, url).href;
    const states = [];
    cdp.on('ServiceWorker.workerVersionUpdated', ({ versions }) => {
      for (const v of versions) if (v.scriptURL === script) states.push(v);
    });
    const waitState = async status => {
      for (let i = 0; i < 80; i++) {
        const version = states.find(v => v.status === 'activated' && v.runningStatus === status);
        if (version) {
          states.splice(0, states.indexOf(version) + 1);
          return version;
        }
        await new Promise(resolve => setTimeout(resolve, 50));
      }
      assert.fail('Expected ' + status + ', saw ' + states.map(v => v.runningStatus));
    };
    await cdp.send('ServiceWorker.enable');
    const { versionId } = await waitState('running');
    await cdp.send('ServiceWorker.stopWorker', { versionId });
    assert.equal((await waitState('stopped')).versionId, versionId);
    // The settings tab remains foreground. Poll wall time, not animation
    // frames in the hidden document, while the stopped worker wakes up.
    await page.reload();
    await page.waitForFunction(() => !!window[Symbol.for('save-my-ssd.observer.v7')], null,
      { polling: 50, timeout: 10000 });
    assert.equal((await waitState('running')).versionId, versionId);
    // Interrupt the next cold start before the worker can reply. The same
    // document must recover without another navigation or a popup action.
    await cdp.send('ServiceWorker.stopWorker', { versionId });
    assert.equal((await waitState('stopped')).versionId, versionId);
    const interrupted = new Promise((resolve, reject) => {
      function interrupt({ versions }) {
        if (!versions.some(v => v.versionId === versionId && v.runningStatus === 'running')) return;
        cdp.off('ServiceWorker.workerVersionUpdated', interrupt);
        cdp.send('ServiceWorker.stopWorker', { versionId }).then(resolve, reject);
      }
      cdp.on('ServiceWorker.workerVersionUpdated', interrupt);
    });
    await Promise.all([page.reload(), interrupted, waitState('running')]);
    assert.equal((await waitState('stopped')).versionId, versionId);
    await page.waitForFunction(() => window[Symbol.for('save-my-ssd.observer.v7')]?.(false).automatic,
      null, { polling: 50, timeout: 10000 });
    await cdp.detach();
    await control.locator('#enabled').check();
    await control.locator('#history').waitFor();
    const sample = async tab => {
      await tab.waitForFunction(() => !!window[Symbol.for('save-my-ssd.observer.v7')], null, { timeout: 4000 });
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
      Object.entries(await chrome.storage.local.get(null)).find(([k]) => k.startsWith('v1:daily:'))?.[1]);
    await control.waitForFunction(n => Number(document.querySelector('#calls').textContent) >= n, rounds);
    // Require a settled snapshot of the entire run, not an earlier set
    // of closed sessions while the last checkpoint is still in flight.
    let daily;
    for (let attempt = 0; attempt < 60; attempt++) {
      daily = await row();
      if (daily?.calls === rounds && !Object.keys(daily.open).length && !daily.partial) break;
      await new Promise(resolve => setTimeout(resolve, 50));
    }
    assert.equal(Object.keys(daily.open).length + daily.partial, 0);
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
    await control.locator('#coverage summary').click();
    const state = async n => control.waitForFunction(n =>
      document.querySelectorAll('#segments b')[1].textContent === String(n), n);
    await state(1);
    await control.evaluate(() => chrome.storage.session.clear());
    await control.locator('#coverage summary').click();
    await control.locator('#coverage summary').click();
    await state(0);
    assert.equal(await control.locator('#segments b').last().innerText(), '1');
    await control.evaluate(() => chrome.storage.session.set({ 'v1:saveError': true }));
    await control.locator('#saveFailure').waitFor();
    control.on('dialog', dialog => dialog.accept());
    await control.locator('nav a[href="#settings"]').click();
    await control.locator('#clear').click();
    await control.locator('nav a[href="#activity"]').click();
    await control.locator('#empty').waitFor();
    // Simulate losing the setting. Required fixture grants cannot be revoked like user grants.
    await control.evaluate(() => chrome.storage.local.remove('auto:https://fixture.example'));
    await page.waitForFunction(() => !window[Symbol.for('save-my-ssd.observer.v7')], null, { timeout: 4000 });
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
    await options.getByRole('heading', { name: 'Settings', exact: true }).waitFor();
    await options.locator('#sites p').waitFor();
    await options.locator('#enabled').check();
    await options.locator('#history').waitFor();
    assert.equal(await options.locator('#notice').innerText(), 'New sessions will be recorded.');
    await options.locator('nav a[href="#settings"]').click();
    await options.locator('#settings').waitFor();
    assert.equal(await options.locator('#notice').textContent(), '');
    await options.locator('nav a[href="#activity"]').click();
    await options.locator('#history').waitFor();
    assert.equal(await options.locator('#notice').textContent(), '');
    await options.evaluate(() => {
      window.changes = 0;
      chrome.storage.onChanged.addListener(changes => {
        if (Object.keys(changes).some(k => k.startsWith('v1:daily:'))) window.changes++;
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
  assert.doesNotMatch(running, /Size coverage/);
  assert.match(running, /Estimated completed size/);
  assert.match(running, /1,000/);
  assert.match(running, /How to check duplicates/);
  assert.doesNotMatch(running, /Review draft timing|Compare intervals|Web Storage recorded/);
  const expanded = await evaluatePopup("document.querySelector('#analysis summary').click()");
  assert.match(expanded, /Size coverage 100%/);
  assert.match(expanded, /Web Storage recorded/);
  assert.match(expanded, /500 ms\s+999\s+4.9 KiB\s+\+0 B/);
  assert.match(expanded, /250 ms covers at least 95%/);
  assert.deepEqual(JSON.parse(await evaluatePopup(`
    const row = document.querySelector('#results tr:nth-child(2)');
    const sheet = document.querySelector('#method-sheet');
    document.querySelector('[popovertarget=method-sheet]').click();
    const result = [row.cells[4].textContent, sheet.matches(':popover-open'),
      document.querySelector('#methods tr:nth-child(2)').cells[1].textContent];
    sheet.querySelector('button').click();
    return JSON.stringify([...result, sheet.matches(':popover-open')]);
  `)), ['4.9 KiB', true, '1000', false]);
  assert.equal(await page.evaluate(() => localStorage.getItem('sensitive')), 'draft');
  assert.equal(await options.evaluate(() => window.changes), 0);
  assert.match(await evaluatePopup("document.querySelector('#toggle').click()"), /Stopped/);
  await options.locator('#ranking strong').waitFor();
  assert.equal(await options.locator('#rows').isVisible(), false);
  assert.equal(await options.locator('#filters').isVisible(), false);
  await options.locator('#daily summary').click();
  await options.locator('#rows tr').waitFor();
  assert.equal(await options.evaluate(() => window.changes), 1);
  assert.equal(await options.locator('#calls').textContent(), '1,000');
  assert.equal(await options.locator('#rows td').nth(1).innerText(), 'https://notes.example');
  const settings = await options.evaluate(() => chrome.storage.local.get(null));
  const recorded = Object.entries(settings).find(([key]) => key.startsWith('v1:daily:'))[1];
  assert.equal(recorded.insight.detailedCalls, 1000);
  assert.equal(recorded.insight.repeats, 999);
  assert.doesNotMatch(JSON.stringify(settings), /secret|sensitive|draft|private/);
  await options.locator('#period').selectOption('30');
  assert.equal(await options.locator('#chart span').count(), 30);
  const point = options.locator('#chart span').last();
  await point.focus();
  assert.match(await point.getAttribute('aria-label'), /^\d{4}-\d{2}-\d{2} · /);
  assert.ok(await point.evaluate(el => el === document.activeElement && el.offsetHeight === el.parentElement.clientHeight));
  await options.bringToFront();
  options.on('dialog', dialog => dialog.accept());
  await options.locator('#sort').selectOption('repeat');
  assert.match(await options.locator('#ranking b').innerText(), /99.9%/);
  await options.locator('#ranking summary').click();
  await options.keyboard.press('Escape');
  assert.equal(await options.locator('#ranking details').getAttribute('open'), null);
  await options.locator('#ranking summary').click();
  await options.getByRole('button', { name: 'notes.example Exclude' }).click();
  await options.locator('#empty').waitFor();
  await options.locator('nav a[href="#settings"]').click();
  await options.locator('#excludeHost').waitFor({ state: 'visible' });
  assert.equal(await options.locator('#excludeHost').isEditable(), true);
  await options.getByRole('button', { name: 'notes.example Allow' }).click();
  await options.waitForFunction(() => !document.querySelector('#excluded button'));
  await options.locator('nav a[href="#activity"]').click();
  await options.locator('#refine').click();
  const times = await options.evaluate(async item => {
    const data = {};
    for (let offset = 0; offset < 30; offset++) {
      const d = new Date();
      d.setDate(d.getDate() - offset);
      const day = [d.getFullYear(), String(d.getMonth() + 1).padStart(2, '0'), String(d.getDate()).padStart(2, '0')].join('-');
      for (let i = 0; i < 100; i++) {
        const key = 'v1:origin:https://site' + i + '.example';
        data[key] ??= crypto.randomUUID();
        data['v1:daily:' + day + ':' + data[key]] = item;
      }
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
  assert.equal(await options.locator('#ranking strong').innerText(), 'https://site55.example');
  await options.locator('#dailyNext').click();
  assert.equal(await options.locator('#rows tr').count(), 5);
  await options.locator('#ranking summary').click();
  await options.getByRole('button', { name: 'site55.example Delete history' }).click();
  await options.locator('#empty').waitFor();
  await options.locator('#reset').click();
  assert.equal(await options.locator('#ranking strong').count(), 8);
  assert.equal(await options.locator('#totals dl').isVisible(), true);
  assert.equal(await options.locator('#calls').innerText(), '693,000');
  await options.locator('#ranking .inspect').first().click();
  await options.locator('#profile').waitFor();
  assert.equal(await options.locator('#activeDays').isVisible(), true);
  assert.equal(await options.locator('#activeDays').innerText(), '7 / 7');
  assert.equal(await options.locator('#pairs span').count(), 7);
  assert.equal(await options.locator('.compare-tools').isVisible(), false);
  assert.equal(await options.locator('#above').innerText(), '0 / 7');
  assert.equal(await options.locator('#share').innerText(), '100%');
  await options.keyboard.press('Escape');
  await options.locator('#profile').waitFor({ state: 'hidden' });
  await options.locator('nav a[href="#settings"]').click();
  await options.locator('#clear').click();
  await options.locator('nav a[href="#activity"]').click();
  await options.locator('#empty').waitFor();
  await options.locator('nav a[href="#settings"]').click();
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
    if (pilot) await page.waitForFunction(() => window[Symbol.for('save-my-ssd.observer.v7')](false).pilot.state === 'active');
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
    if (!i) await options.locator('#ranking .inspect').evaluate(button => button.click());
    if (i < 5) assert.equal(await options.locator('#rates').isVisible(), false);
  }
  await options.waitForFunction(() => !document.querySelector('#rates').hidden);
  assert.equal(await options.locator('#effect').textContent(), '');
  assert.equal(await options.locator('#rates').isVisible(), true);
  await options.locator('#impact summary').first().click();
  assert.equal(await options.locator('#rates').isVisible(), false);
  await options.locator('#impact summary').first().click();
  await options.locator('#rates').waitFor();
  assert.equal(await options.locator('#before').innerText(), '0.400');
  assert.equal(await options.locator('#after').innerText(), '0.200');
  await options.locator('#hundred').check();
  assert.deepEqual(await options.locator('.rate-pair b').allTextContents(), ['40','20']);
  assert.equal(await options.locator('#delta').innerText(), '-50%');
  await options.locator('#hundred').uncheck();
  assert.deepEqual(await options.locator('.rate-pair b').evaluateAll(nodes =>
    nodes.map(node => node.style.getPropertyValue('--width'))), ['100%', '50%']);
  assert.equal(await options.locator('#delta').innerText(), '-50%');
  assert.match(await options.locator('#verdict').innerText(), /자료 부족|Insufficient/);
  assert.match(await options.locator('#actual').innerText(), /1 \/ 1/);
  assert.equal(await options.locator('#outcomes tr').count(), 2);
  assert.deepEqual((await options.locator('#outcomes tr').first().locator('td').allTextContents()).slice(1,3), ['12','12']);
  assert.deepEqual((await options.locator('#outcomes tr').last().locator('td').allTextContents()).slice(1,3), ['6','6']);
  assert.match(await options.locator('#distribution').innerText(), /100%/);
  assert.equal(await options.locator('#outcomes tr').last().locator('td').last().innerText(), '0%');

  // Generate fully measured days separately from the installed fixture's unsized drafts.
  await options.bringToFront();
  const { day, dailyKey, originPrefix, dailyPrefix } = await import('../core/history-schema.ts');
  const stored = await options.evaluate(() => chrome.storage.local.get(null));
  const originId = stored[originPrefix + 'https://chatgpt.com'];
  const source = Object.keys(stored).find(k => k.startsWith(dailyPrefix) && k.endsWith(':' + originId));
  const now = new Date(source.slice(dailyPrefix.length, dailyPrefix.length + 10) + 'T12:00:00');
  assert.equal(stored[source].sessions, 6);
  const { fields, mergeDaily } = await import('../core/daily.ts');
  const { include, validExtra } = await import('../core/impact.ts');
  const { draftPolicy } = await import('../adapters/chatgpt.ts');
  function measuredDay() {
    let row;
    for (let i = 0; i < 6; i++) {
      const timing = i % 2, calls = timing ? 2 : 4, bytes = calls * 128;
      const totals = { ...Object.fromEntries(fields.map(k => [k, 0])),
        calls, indexedDB:calls, completed:calls, bytes, dbBytes:bytes, dbCompletedBytes:bytes,
        durationMs:12000, pilotSessions:timing, adjusted:timing };
      const extra = { inputs:10, idle:0, requests:calls, writes:calls, failed:0, targetBytes:bytes, missing:0 };
      assert.ok(validExtra(extra, totals));
      row = mergeDaily(row, crypto.randomUUID(), totals, true);
      assert.ok(row);
      row.insight = include(row.insight, totals, extra, draftPolicy);
    }
    return row;
  }
  const dates = [0, 1, 2, 3].map(offset => dailyKey(day(-offset, now), originId));
  const decision = options.locator('#decision');
  assert.match(await decision.innerText(),/1000ms.*최근 30일|1,?000 ms.*last 30/);
  const summary = options.locator('#impact > summary');
  await summary.click();
  await options.evaluate(rows => chrome.storage.local.set(rows),
    Object.fromEntries(dates.map(key => [key, measuredDay()])));
  await options.waitForFunction(() => document.querySelector('#actual').textContent.includes('4 / 4'));
  assert.equal(await options.locator('#effect').textContent(), '-50%',
    await options.locator('#impact').textContent());
  assert.match(await summary.innerText(), /효과 확인|Observed improvement/);
  assert.match(await summary.innerText(), /-50%/);
  assert.equal(await options.locator('#rates').isVisible(), false);

  await summary.click();
  const basis = await decision.innerText();
  await options.locator('#cohort').selectOption({index:1});
  assert.equal(await decision.innerText(),basis);
  assert.equal(await options.locator('#effect').textContent(), '');
  assert.equal(await options.locator('#rates').isVisible(), false);
  await options.locator('#cohort').selectOption({index:0});
  assert.equal(await options.locator('#effect').innerText(), '-50%');
  await options.evaluate(key => chrome.storage.local.remove(key), dates[3]);
  await options.waitForFunction(() => !document.querySelector('#effect').textContent);
  assert.match(await summary.innerText(), /자료 부족|Insufficient/);
  assert.equal(await options.locator('#delta').innerText(), '-50%');
  assert.equal(await options.locator('#rates').isVisible(), true);
  await options.keyboard.press('Escape');
  const key = 'v1:block:draft-pilot/2/new-chat/delay-draft';
  await options.evaluate(key => chrome.storage.local.set({ [key]: true }), key);
  await options.locator('nav a[href="#settings"]').click();
  const unlock = options.locator('#locked button');
  await unlock.waitFor();
  options.once('dialog', d => d.dismiss());
  await unlock.click();
  assert.equal(await options.evaluate(key => chrome.storage.local.get(key).then(d => d[key]), key), true);
  options.once('dialog', d => d.accept());
  await unlock.click();
  await unlock.waitFor({ state: 'hidden' });
  assert.deepEqual(await options.evaluate(key => chrome.storage.local.get([key, 'auto:https://chatgpt.com']), key), {});
});


test('installed options separate legacy history, require consent and freeze new records on recovery', { timeout: 20000 }, async t => {
  let options;
  const initial = await openPopup(t, async (page, ctx, optionsURL) => {
    options = await ctx.newPage();
    options.setDefaultTimeout(5000);
    await options.goto(optionsURL);
    await options.locator('#sites p').waitFor();
    await page.bringToFront();
    await setupDraftFixture(page);
  });
  const { page } = initial;
  await initial.evaluatePopup('');
  await initial.close();
  const oldKey = await options.evaluate(async () => {
    const now = new Date();
    const date = [now.getFullYear(), String(now.getMonth() + 1).padStart(2, '0'), String(now.getDate()).padStart(2, '0')].join('-');
    const key = 'daily:' + date + ':chatgpt.com';
    await chrome.storage.local.set({ [key]: { calls: 22, failures: 0, sessions: 1, unknown: 0, bytes: 123 } });
    return key;
  });
  await options.locator('#legacy summary').click();
  assert.match(await options.locator('#oldRows').innerText(), /chatgpt.com.*22.*123 B/);
  assert.equal(await options.locator('#enabled').isChecked(), false);
  const legacy = await options.evaluate(key => chrome.storage.local.get(key), oldKey);
  assert.equal(await options.locator('#clear').isVisible(), true);
  options.once('dialog', dialog => dialog.accept());
  await options.locator('#excludeHost').waitFor({ state: 'visible' });
  assert.equal(await options.locator('#excludeHost').isEditable(), true);
  await options.locator('#excludeHost').fill('chatgpt.com');
  await options.locator('#removeScope').click();
  await options.locator('#legacy').waitFor({ state: 'hidden' });
  assert.deepEqual(await options.evaluate(key => chrome.storage.local.get(key), oldKey), {});
  assert.equal(await options.locator('#clear').isVisible(), false);
  await options.evaluate(data => chrome.storage.local.set(data), legacy);
  await options.locator('#clear').waitFor();
  await options.locator('#enabled').check();
  await options.locator('#empty').waitFor();
  await page.bringToFront();
  const { evaluatePopup } = await initial.reopen();
  await evaluatePopup('');
  await evaluatePopup("document.querySelector('#toggle').click()");
  await page.evaluate(() => localStorage.setItem('key', 'ok'));
  await evaluatePopup("document.querySelector('#toggle').click()");
  await options.locator('#ranking strong').waitFor();
  assert.equal(await options.locator('#totals dl').isVisible(), true);
  assert.equal(await options.locator('#calls').innerText(), '1');
  await options.bringToFront();
  await options.locator('nav a[href="#settings"]').click();
  options.on('dialog', dialog => dialog.accept());
  await options.locator('#settings').waitFor({ state: 'visible' });
  assert.ok(await options.locator('#recover-note').isVisible());
  assert.ok(await options.locator('#recover').isVisible());
  await options.locator('#recover').click();
  await options.waitForFunction(() => !document.querySelector('#enabled').checked);
  const stored = await options.evaluate(() => chrome.storage.local.get(null));
  assert.equal(stored[oldKey].calls, 22);
  assert.equal(stored['v1:consent'], undefined);
  assert.ok(Object.keys(stored).some(k => k.startsWith('v1:daily:')));
  await options.locator('#clear').click();
  await options.locator('#legacy').waitFor({ state: 'hidden' });
  assert.equal(await options.evaluate(() => chrome.storage.local.get(null).then(data =>
    Object.keys(data).some(k => k.startsWith('daily:') || k.startsWith('v1:daily:') || k.startsWith('v1:origin:')))), false);
});

test('overlapping coverage refreshes probe each live tab only for the latest snapshot', async t => {
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage();
  await page.route('**/*', route => route.fulfill({
    path: '.output/chrome-mv3' + new URL(route.request().url()).pathname,
  }));
  const data = { 'v1:consent': crypto.randomUUID() }, tabs = {};
  const date = day();
  for (let tab = 1; tab <= 12; tab++) {
    const id = crypto.randomUUID(), receipt = crypto.randomUUID();
    const key = 'v1:daily:' + date + ':' + id;
    data['v1:origin:https://site' + tab + '.example'] = id;
    const row = mergeDaily(undefined, receipt, {
      ...Object.fromEntries(fields.map(k => [k, 0])), indexedDB: 1, calls: 1, completed: 1,
    }, false);
    markCheckpoint(row, receipt, true);
    data[key] = row;
    tabs[key] = { [receipt]: tab };
  }
  await page.addInitScript(({ data, tabs }) => {
    window.probes = [];
    window.reads = [];
    window.browser = {
      runtime: { id: 'fixture', getManifest: () => ({ version: 'fixture' }), sendMessage: async () => true },
      tabs: { sendMessage: async (tab, receipt) => { window.probes.push([tab, receipt]); return true; } },
      storage: {
        local: { get: async () => data },
        onChanged: { addListener: fn => { window.change = fn; } },
        session: { get: keys => Array.isArray(keys)
          ? new Promise(resolve => window.reads.push(() => resolve(tabs))) : Promise.resolve({}) },
      },
    };
    window.refresh = () => {
      for (const key of Object.keys(tabs)) window.change({ [key]: { newValue: structuredClone(data[key]) } }, 'local');
      requestAnimationFrame(() => {
        for (const release of window.reads) release();
      });
    };
  }, { data, tabs });
  await page.goto('https://local.test/options.html#activity');
  await page.locator('#ranking strong').first().waitFor();
  await page.locator('#coverage summary').click();
  await page.waitForFunction(() => window.reads.length > 0);
  await page.evaluate(() => window.refresh());
  await page.waitForFunction(() => document.querySelectorAll('#segments b')[1].textContent === '12');
  assert.equal(await page.evaluate(() => window.reads.length), 2, 'initial read plus one for the burst');
  const expected = Object.values(tabs).flatMap(mapping =>
    Object.entries(mapping).map(([receipt, tab]) => [tab, receipt]));
  assert.deepEqual(await page.evaluate(() => window.probes.sort((a, b) => a[0] - b[0])), expected);
});

test('settings defers daily reads and narrow activity views render details on demand', async t => {
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 320, height: 640 }, colorScheme: 'dark' });
  page.setDefaultTimeout(5000);
  const dir = resolve('.output/chrome-mv3');
  await page.route('**/*', route => {
    const url = new URL(route.request().url());
    return url.origin === 'https://fixture.example'
      ? route.fulfill({ path: resolve(dir, url.pathname.slice(1)) }) : route.abort();
  });
  const { fields, mergeDaily } = await import('../core/daily.ts');
  const { day } = await import('../core/history.ts');
  const origin = crypto.randomUUID();
  const row = mergeDaily(undefined, crypto.randomUUID(), {
    ...Object.fromEntries(fields.map(k => [k, 0])), calls: 2, indexedDB: 2, completed: 2,
    dbCompletedBytes: 512, dbBytes: 512, bytes: 512,
  }, true);
  const date = new Date(2028, 1, 28, 12);
  await page.clock.setFixedTime(date);
  await page.addInitScript(data => {
    window.dailyReads = 0;
    window.browser = {
      runtime: { id: 'fixture', getManifest: () => ({ version: 'fixture' }), sendMessage: async () => true },
      storage: { local: {
        getKeys: async () => Object.keys(data),
        get: async keys => {
          const selected = keys === null ? Object.keys(data) : [].concat(keys);
          if (selected.some(k => k.startsWith('v1:daily:'))) window.dailyReads++;
          const snapshot = Object.fromEntries(selected.map(k => [k, data[k]]));
          if (location.search === '?concurrent' && snapshot['v1:consent']) {
            delete data['v1:consent'];
            window.update?.({ 'v1:consent': {} }, 'local');
          }
          return snapshot;
        },
      }, session: { get: async () => {
        if (location.search === '?concurrent') {
          window.update?.({ 'v1:saveError': {newValue:true} }, 'session');
        }
        return {};
      } }, onChanged: { addListener(fn) { window.update = fn; } } },
    };
  }, { language: 'en', 'v1:consent': crypto.randomUUID(), 'v1:origin:https://example.org': origin,
    ['daily:' + day(-29,date) + ':old.example']: { calls: 1, failures: 0, sessions: 1, unknown: 0, bytes: 3 },
    ['v1:daily:' + day(0,date) + ':' + origin]: row });
  await page.goto('https://fixture.example/options.html?concurrent#settings');
  await page.locator('#settings').waitFor();
  assert.equal(await page.locator('#enabled').isChecked(), false);
  assert.equal(await page.locator('#saveFailure').isVisible(), true);
  await page.evaluate(() => {
    window.update({'auto:https://chatgpt.com': {newValue: {monitoring:'diagnose', grants:[]}}}, 'local');
    window.browser.runtime.sendMessage = () => new Promise(resolve => { window.finishSave = resolve; });
  });
  const rule = page.locator('.site input[type=checkbox]');
  const apply = page.locator('.site button:not(.pause)');
  await page.locator('.site select').selectOption('detailed');
  await apply.click();
  assert.equal(await rule.isDisabled(), true);
  assert.equal(await apply.isDisabled(), true);
  await page.evaluate(() => window.finishSave(false));
  await page.waitForSelector('.site select:enabled');
  assert.equal(await rule.isEnabled(), true);
  assert.equal(await apply.isEnabled(), true);
  await page.goto('https://fixture.example/options.html#settings');
  await page.locator('#settings').waitFor();
  await page.locator('#legacy').waitFor();
  await page.clock.setFixedTime(new Date(2028, 1, 29, 1));
  await page.evaluate(()=>document.dispatchEvent(new Event('visibilitychange')));
  assert.equal(await page.locator('#legacy').isVisible(), false);
  assert.equal(await page.locator('#oldRows p').count(), 0);
  await page.clock.setFixedTime(date);
  assert.equal(await page.evaluate(() => window.dailyReads), 0);
  await page.evaluate(() => {
    window.update({'v1:saveError': {newValue:true}}, 'session');
    const session = window.browser.storage.session;
    const read = session.get;
    session.get = async key => {
      if (key !== 'v1:saveError') return read(key);
      session.get = read;
      window.warningReadFailed = true;
      throw Error('session unavailable');
    };
  });
  assert.equal(await page.locator('#saveFailure').isVisible(), true);
  await page.locator('nav a[href="#activity"]').click();
  await page.locator('#ranking strong').waitFor();
  assert.equal(await page.evaluate(() => window.warningReadFailed), true);
  assert.equal(await page.locator('#saveFailure').isVisible(), true);
  await page.evaluate(() => window.update({'v1:saveError': {oldValue:true}}, 'session'));
  assert.equal(await page.locator('#saveFailure').isVisible(), false);
  assert.equal(await page.locator('#totals dl').isVisible(), true);
  assert.equal(await page.locator('#bytes').innerText(), '512 B');
  assert.equal(await page.locator('#rows tr').count(), 0);
  await page.locator('#daily summary').click();
  await page.locator('#rows td').first().waitFor();
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
  await page.locator('#daily summary').click();
  await page.waitForFunction(() => !document.querySelector('#rows tr'));
  assert.equal(await page.evaluate(() => window.dailyReads), 1);

  // A new day's first write should enter the default range without a reload.
  const end = page.locator('#until');
  await page.clock.setFixedTime(new Date(2028, 1, 29, 12));
  await page.evaluate(change => window.update(change,'local'), {
    ['v1:daily:' + day(1,date) + ':' + origin]: {newValue:row},
  });
  assert.equal(await end.inputValue(), '2028-02-29');
  assert.equal(await end.getAttribute('max'), '2028-02-29');
  assert.equal(await end.getAttribute('min'), day(-28,date));
  assert.equal(await page.locator('#calls').innerText(), '4');
  await page.locator('#refine').click();
  await end.fill('2028-02-28');
  await page.clock.setFixedTime(new Date(2028, 2, 1, 12));
  await page.evaluate(()=>document.dispatchEvent(new Event('visibilitychange')));
  assert.equal(await end.inputValue(), '2028-02-28');
  assert.equal(await page.locator('#calls').innerText(), '2');
  await page.locator('#reset').click();
  assert.equal(await end.inputValue(), '2028-03-01');
  assert.ok(await end.evaluate(el=>el.validity.valid));
  assert.equal(await page.locator('#calls').innerText(), '4');

  // Start again in Settings and fail just the first full read.
  await page.locator('nav a[href="#settings"]').click();
  await page.reload();
  await page.locator('#settings').waitFor();
  await page.evaluate(() => {
    const local = window.browser.storage.local;
    const read = local.get;
    local.get = async keys => {
      if (keys !== null) return read(keys);
      local.get = read;
      throw Error('temporary read failure');
    };
  });
  await page.locator('nav a[href="#activity"]').click();
  await page.waitForFunction(() => document.querySelector('#notice').textContent.length > 0);
  assert.equal(await page.evaluate(() => window.dailyReads), 0);
  await page.locator('nav a[href="#settings"]').click();
  await page.locator('#settings').waitFor();
  await page.locator('nav a[href="#activity"]').click();
  await page.locator('#ranking strong').waitFor();
  assert.equal(await page.evaluate(() => window.dailyReads), 1);
  assert.equal(await page.locator('#totals dl').isVisible(), true);
  assert.equal(await page.locator('#bytes').innerText(), '512 B');
  const redundantWrites = await page.evaluate(() => {
    const observer = new MutationObserver(() => {});
    observer.observe(document.querySelector('#totals'), {childList:true, subtree:true});
    observer.observe(document.querySelector('#chart'), {attributes:true, subtree:true, attributeFilter:['data-key']});
    document.querySelector('#sort').dispatchEvent(new Event('change'));
    const count = observer.takeRecords().length;
    observer.disconnect();
    return count;
  });
  assert.equal(redundantWrites, 0);

  await page.locator('#ranking .inspect').first().click();
  await page.locator('#profile').waitFor();
  await page.goBack();
  await page.locator('#settings').waitFor();
  assert.equal(await page.locator('#profile').isVisible(), false);
  await page.locator('#enabled').focus();
  assert.equal(await page.evaluate(() => document.activeElement.id), 'enabled');

  // Recovery freezes history. Return to Activity while its settings-only read is pending.
  page.once('dialog', dialog => dialog.accept());
  await page.evaluate(() => {
    const { local } = window.browser.storage;
    const read = local.get;
    local.get = async keys => {
      const snapshot = await read(keys);
      delete snapshot['v1:consent'];
      if (Array.isArray(keys) && !keys.some(k => k.startsWith('v1:daily:'))) {
        await new Promise(resolve => { window.finishSettingsRead = resolve; });
      }
      return snapshot;
    };
    window.browser.runtime.sendMessage = async message => {
      if (message.type !== 'recover') throw Error('unexpected message');
      window.update({ 'v1:consent': {} }, 'local');
      return true;
    };
    window.recovery = document.querySelector('#recover').onclick();
  });
  await page.waitForFunction(() => !!window.finishSettingsRead);
  await page.locator('nav a[href="#activity"]').click();
  await page.locator('#activity').waitFor();
  await page.evaluate(() => {
    window.finishSettingsRead();
    return window.recovery;
  });
  assert.equal(await page.locator('#enabled').isChecked(), false);
  assert.equal(await page.locator('#ranking strong').count(), 1);
  assert.equal(await page.locator('#bytes').innerText(), '512 B');
});

test('installed popup labels costly writes without granting an unreviewed site', async t => {
  const dir = await mkdtemp(resolve(tmpdir(),'sms-discover-'));
  t.after(()=>rm(dir,{recursive:true,force:true,maxRetries:5}));
  await cp('.output/chrome-mv3',dir,{recursive:true});
  const path = resolve(dir,'manifest.json');
  const manifest = JSON.parse(await readFile(path,'utf8'));
  manifest.host_permissions = ['https://notes.example/*'];
  await writeFile(path, JSON.stringify(manifest));
  const {page,evaluatePopup} = await openPopup(t,async tab=>{
    await tab.route('**/*',r=>r.fulfill({contentType:'text/html',body:'<main></main>'}));
    await tab.goto('https://notes.example/');
  },dir);
  await evaluatePopup('');
  await evaluatePopup(`if(!await chrome.runtime.sendMessage({type:'set-mode',origin:'https://notes.example',
    mode:'detailed',grants:[]})) throw Error('mode');`);
  await page.reload();
  await page.waitForFunction(()=>!!window[Symbol.for('save-my-ssd.observer.v7')],null,{timeout:4000});
  await page.evaluate(()=>{
    for(let i=0;i<6;i++) localStorage.setItem('private-key','x'.repeat(100000)+i);
  });
  const text = await evaluatePopup("document.querySelector('#retry').click()");
  assert.match(text,/localStorage 반복 저장/);
  assert.doesNotMatch(text,/저장 API 호출 결과/);
  const expanded = await evaluatePopup("document.querySelector('#analysis summary').click()");
  assert.match(expanded,/localStorage 반복 저장/);
  assert.doesNotMatch(expanded,/private-key|초안 간격 조정/);
  assert.doesNotMatch(text,/private-key|초안 간격 조정/);
  assert.equal(await page.evaluate(()=>window[Symbol.for('save-my-ssd.observer.v7')](true).pilot.state),'off');
});

test('saved approval without site permission cannot claim automatic adjustment', async t => {
  const { evaluatePopup } = await openPopup(t, page => setupDraftFixture(page));
  await evaluatePopup('');
  const missing = await evaluatePopup(`
    if (await chrome.permissions.contains({origins:['https://chatgpt.com/*']}))
      throw Error('Expected activeTab only');
    await chrome.storage.local.set({'auto:https://chatgpt.com': {
      monitoring:'adaptive', timing:2, grants:['draft-pilot/2/new-chat/delay-draft']
    }});
    document.querySelector('#retry').click();
  `);
  assert.match(missing, /중단/);
  assert.match(missing, /사이트 권한/);
  assert.doesNotMatch(missing, /조정 중|조정 허용됨|자동 최적화 중/);
  const paused = await evaluatePopup(`
    await chrome.storage.local.set({'paused:https://chatgpt.com':true});
    document.querySelector('#retry').click();
  `);
  assert.match(paused, /중단/);
  assert.match(paused, /일시 중지를 해제/);
  assert.doesNotMatch(paused, /조정 중|조정 허용됨|새 채팅 자동 조정 허용/);
});

test('timing notices distinguish next visit, live state and recovery actions', () => {
  const active = {running:true, pilot:{state:'active',reason:null}};
  const paused = {...active, pilot:{state:'paused',reason:'assets'}};
  for (const [selection,lock,missing,stats,expected] of [
    ['unsupported',false,false,null,'unsupported'],
    ['draft-scope',false,false,null,'draft-scope'],
    ['select-rule',false,false,null,'select-rule'],
    ['experiment-consent',false,false,null,'experiment-consent'],
    ['experiment-consent',false,false,active,undefined],
    ['experiment-consent',false,false,paused,undefined],
    ['experiment-consent',true,false,null,'locked'],
    ['experiment-consent',false,true,null,'missing-api'],
    ['saved',false,false,null,undefined],
    ['saved',false,false,{running:true,pilot:{state:'off'}},'nextVisit'],
    ['saved',false,false,active,undefined],
    ['select-rule',false,false,active,undefined],
    ['check-access',false,false,active,'check-access'],
    ['resume-site',false,false,active,'resume-site'],
    ['saved',true,true,active,'locked'],
    ['saved',false,true,null,'missing-api'],
    ['saved',false,false,paused,undefined],
  ]) assert.equal(timingNotice(selection,lock,missing,stats),expected,selection);
});
