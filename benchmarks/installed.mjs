import { grant, policies } from '../core/registry.ts';
// Disposable profiles only. Sample file length changes, never profile contents.
import assert from 'node:assert/strict';
import { cp, readFile, writeFile, mkdtemp, readdir, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { chromium } from 'playwright';
import { openPopup } from '../tests/chromium.mjs';
import { openFirefox } from '../tests/firefox.mjs';
import { setupDraftFixture } from '../tests/draft-fixture.mjs';

const seconds = Number(process.env.SMS_SECONDS || 4);
const tabs = Number(process.env.SMS_TABS || 1);
const kib = Number(process.env.SMS_KIB || 250);
assert.ok([1, 3, 10].includes(tabs) && [250, 1024, 4096].includes(kib));
assert.ok(Number.isInteger(seconds) && seconds >= 3 && seconds <= 28800);
const active = 'window[Symbol.for("save-my-ssd.observer.v7")]';
const snapshot = active + '?.(false)';

async function files(root) {
  const lengths = new Map();
  for (const entry of await readdir(root, { recursive: true, withFileTypes: true })) {
    if (!entry.isFile()) continue;
    const path = join(entry.parentPath, entry.name);
    try { lengths.set(path, (await stat(path)).size); }
    catch (e) { if (e.code !== 'ENOENT') throw e; }
  }
  return lengths;
}

async function chrome(t, mode) {
  const profile = await mkdtemp(join(tmpdir(), 'sms-cpu-'));
  t.after(() => rm(profile, { force: true, recursive: true, maxRetries: 5 }));
  let ctx, page;
  if (mode === 'off') {
    ctx = await chromium.launchPersistentContext(profile, { channel: 'chromium', headless: true });
    t.after(() => ctx.close());
    page = ctx.pages()[0];
    await setupDraftFixture(page);
  } else if (tabs > 1) {
    // Pregrant only the intercepted origin in a disposable copy to avoid permission dialogs.
    const dir = join(profile, 'fixture-extension');
    await cp(resolve('.output/chrome-mv3'), dir, { recursive: true });
    const file = join(dir, 'manifest.json');
    const manifest = JSON.parse(await readFile(file, 'utf8'));
    manifest.host_permissions = ['https://chatgpt.com/*'];
    await writeFile(file, JSON.stringify(manifest));
    ctx = await chromium.launchPersistentContext(profile, { channel: 'chromium', headless: true,
      args: ['--enable-unsafe-extension-debugging', '--disable-extensions-except=' + dir] });
    t.after(() => ctx.close());
    const session = await ctx.browser().newBrowserCDPSession();
    const { id } = await session.send('Extensions.loadUnpacked', { path: dir });
    page = ctx.pages()[0];
    await page.goto('chrome-extension://' + id + '/options.html');
    assert.equal(await page.evaluate(({ mode, grants }) => chrome.runtime.sendMessage({
      type: 'set-mode', origin: 'https://chatgpt.com', mode, grants,
    }), {mode: 'detailed', grants: mode === 'optimize' ? [grant(policies[0])] : []}), true);
    await setupDraftFixture(page);
  } else {
    const popup = await openPopup(t, page => setupDraftFixture(page), undefined, profile);
    ({ ctx, page } = popup);
    await popup.evaluatePopup('');
    await popup.evaluatePopup((mode === 'optimize' ? "document.querySelector('#optimize').click();" : '') +
      "document.querySelector('#toggle').click()");
  }
  const pages = [page];
  // Same-origin tabs must fall back before input.
  const cdp = await ctx.browser().newBrowserCDPSession();
  t.diagnostic('Chromium ' + ctx.browser().version());
  const cpu = async () => new Map((await cdp.send('SystemInfo.getProcessInfo')).processInfo.map(p => [p.id, p.cpuTime]));
  for (let i = 1; i < tabs; i++) {
    const other = await ctx.newPage();
    await setupDraftFixture(other);
    pages.push(other);
  }
  await page.bringToFront();
  for (const p of pages) {
    if (mode !== 'off') await p.waitForFunction('!!' + active, null, { timeout: 5000 });
    await p.evaluate(async n => {
      const bytes = new Uint8Array(n * 1024);
      for (let i = 0; i < bytes.length; i += 65536) crypto.getRandomValues(bytes.subarray(i, i + 65536));
      // A changing, incompressible synthetic record.
      window.count = 0;
      window.P = () => {
        bytes[0]++;
        window.saved = write('save', bytes).then(() => count++);
      };
      document.querySelector('div').oninput = () => { clearTimeout(window.timer); window.timer = caller(); };
      await write();
    }, kib);
    await p.locator('div').focus();
  }
  return { cpu, root: join(profile, 'Default', 'IndexedDB'),
    workers: pages.map(p => ({ read: expr => p.evaluate(expr), type: () => p.keyboard.insertText('한') })) };
}

async function mozilla(t, mode) {
  const { page, evaluate, send, profile, navigate, origin, setMode, run } = await openFirefox(t, mode !== 'off');
  if (setMode) assert.equal(await setMode(mode), true);
  const pages = [page];
  for (let i = 1; i < tabs; i++) {
    if (run) await run('browser.tabs.create({url:"' + origin + '/tab-' + i + '"}).then(tab=>tab.id)');
    else await evaluate(page, 'void window.open("' + origin + '/tab-' + i + '")');
    const child = (await send('browsingContext.getTree')).contexts.find(c => !pages.includes(c.context));
    assert.ok(child);
    pages.push(child.context);
  }
  const workers = [];
  for (const id of pages) {
    await navigate(id, origin);
    const read = expr => evaluate(id, expr);
    if (setMode) {
      for (let i = 0; i < 80 && !await read('!!' + active); i++) await delay(50);
      assert.ok(await read('!!' + active));
    }
    await read('(' + (async n => {
      const open = indexedDB.open('fixture', 1);
      open.onupgradeneeded = () => open.result.createObjectStore('records');
      const db = await new Promise(resolve => { open.onsuccess = () => resolve(open.result); });
      const bytes = new Uint8Array(n * 1024);
      for (let i = 0; i < bytes.length; i += 65536) crypto.getRandomValues(bytes.subarray(i, i + 65536));
      window.count = 0;
      window.write = () => new Promise((resolve, reject) => {
        const tx = db.transaction('records', 'readwrite');
        bytes[0]++;
        tx.objectStore('records').put({ text: bytes }, 'draft');
        tx.oncomplete = () => resolve(++count);
        tx.onabort = reject;
      });
      await write();
      window.count = 0;
    }).toString() + ')(' + kib + ')');
    workers.push({ read, type: () => read('write()') });
  }
  const base = join(profile, 'storage', 'default');
  const dir = (await readdir(base)).find(name => name.startsWith('http+++127.0.0.1+'));
  assert.ok(dir);
  return { workers, root: join(base, dir, 'idb') };
}

async function measure(engine, mode) {
  const cleanup = [];
  let version;
  try {
    const { workers, root, cpu } = await engine({ after: f => cleanup.unshift(f), diagnostic: v => { version = v; } }, mode);
    const before = await cpu?.();
    let prev = await files(root), growth = 0, events = 0;
    assert.ok(prev.size);
    const sample = async () => {
      const next = await files(root);
      for (const [path, size] of next) {
        const delta = size - (prev.get(path) ?? 0);
        if (delta > 0) { growth += delta; events++; }
      }
      prev = next;
    };
    const start = performance.now();
    let inputs = 0;
    do {
      for (const w of workers) await w.type();
      inputs++;
      await delay(seconds > 60 ? 10000 : 350);
      await sample();
    } while (performance.now() - start < seconds * 1000);
    await delay(1500);
    let commits = 0, adjusted = 0;
    for (const { read } of workers) {
      await read('window.saved');
      const count = await read('count');
      assert.ok(count > 0);
      commits += count;
      const s = JSON.parse(await read('JSON.stringify(' + snapshot + ' ?? null)'));
      if (mode === 'off') assert.equal(s, null);
      else {
        assert.ok(s.running && s.intact);
        assert.equal(s.indexedDB.succeeded, count + 1);
        adjusted += s.pilot.adjusted;
        if (mode === 'optimize' && tabs === 1) assert.ok(s.pilot.confirmed);
      }
    }
    if (tabs > 1 || mode !== 'optimize') assert.equal(adjusted, 0);
    await sample();
    const after = await cpu?.();
    const cpuSeconds = before ? [...before].reduce((sum, [id, time]) => sum + ((after.get(id) ?? time) - time), 0) : null;
    console.log(JSON.stringify({ version, mode, tabs, kib, elapsedMs: Math.round(performance.now() - start),
      inputs: inputs * tabs, commits, adjusted, events, sampledFileGrowthBytes: growth, cpuSeconds }));
  } finally { for (const f of cleanup) await f(); }
}

for (const engine of [chrome, mozilla]) {
  for (const mode of ['off', 'detailed', 'optimize']) {
    if (process.env.SMS_ENGINE && process.env.SMS_ENGINE !== engine.name) continue;
    if (engine === mozilla && mode === 'optimize') continue;
    if (process.env.SMS_MODE && process.env.SMS_MODE !== mode) continue;
    await measure(engine, mode);
  }
}
