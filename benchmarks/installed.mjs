import {cadence,report} from '../scripts/trials.mjs';
import { changes, positiveGrowth, growthByArea } from './profile.mjs';
import { processSample, transferDelta, memoryTrend, compareRuns } from './process.mjs';
import { grant, policies } from '../core/registry.ts';
// Disposable profiles only. Sample file length changes, never profile contents.
import assert from 'node:assert/strict';
import { cp, readFile, writeFile, mkdtemp, readdir, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { chromium } from 'playwright';
import { pairedSummary, sequence } from './paired.mjs';
import { base, pkg } from '../scripts/sources.mjs';
import { openFirefox } from '../tests/firefox.mjs';
import { setupDraftFixture } from '../tests/draft-fixture.mjs';

const compareTiming = process.argv.includes('--timing');
const cost = process.argv.includes('--cost');
const net = cost || process.argv.includes('--net');
const paired = net || compareTiming || process.argv.includes('--paired');
const requested=process.env.SMS_GAPS;
const interval=requested===undefined ? Number(process.env.SMS_INTERVAL ?? (net || compareTiming ? 350 : 500)) : JSON.parse(requested);
if(requested!==undefined)assert.ok(net && Array.isArray(interval) && process.env.SMS_INTERVAL===undefined,'Use SMS_GAPS only with net or cost');
const fixed = paired ? Number(process.env.SMS_INPUTS ?? (Array.isArray(interval)?interval.length+1:net ? 8 : compareTiming ? 12 : 4)) : 0;
const rounds = Number(process.env.SMS_ROUNDS ?? (cost ? 10 : 5));
const gaps=paired ? cadence(interval,fixed) : [];
if (paired) {
  assert.ok(!process.argv.includes('--matrix') && !process.env.SMS_MODE && !process.env.SMS_SECONDS);
  assert.ok(gaps.every(ms=>ms>=50&&ms<=2000) && [5,10].includes(rounds));
  assert.ok(Number.isInteger(fixed) && fixed >= 3 && fixed <= 50);
}
const seconds = Number(process.env.SMS_SECONDS || 4);
let tabs = Number(process.env.SMS_TABS || 1);
const matrix = process.argv.includes('--matrix');
if (matrix) assert.ok(seconds <= 60, 'Use a single configuration for long runs');
const kib = Number(process.env.SMS_KIB || (paired && !net && !compareTiming ? 1 : 250));
assert.ok([1, 3, 10].includes(tabs) && [1, 250, 1024, 4096].includes(kib));
assert.ok(Number.isInteger(seconds) && seconds >= 3 && seconds <= 28800);
const modes = ['off', 'light', 'detailed', 'history', 'optimize', 'adaptive'];
const timing = mode => ['optimize','adaptive','adaptiveHistory'].includes(mode);
const geckoModes = [...modes.filter(m => !timing(m)), 'adaptiveControl'];
assert.ok(!process.env.SMS_MODE || (process.env.SMS_ENGINE==='mozilla'?geckoModes:modes).includes(process.env.SMS_MODE));
assert.ok(!process.env.SMS_ENGINE || ['chrome', 'mozilla'].includes(process.env.SMS_ENGINE));
assert.ok(process.env.SMS_ENGINE !== 'mozilla' || !timing(process.env.SMS_MODE));
if (seconds > 60) assert.ok(process.env.SMS_ENGINE && process.env.SMS_MODE,
  'Choose SMS_ENGINE and SMS_MODE for a single long run');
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

// Count the logical size of changed daily rows, not the on-disk extension DB.
async function historyProbe(run) {
  assert.equal(await run(`(async () => {
    globalThis.cost = { changes: 0, bytes: 0, calls: 0 };
    const rows = new Map();
    const api = globalThis.browser ?? chrome;
    api.storage.onChanged.addListener((changes, area) => {
      if (area !== 'local') return;
      for (const [key, { newValue }] of Object.entries(changes)) {
        if (!key.startsWith('v1:daily:') || !newValue) continue;
        cost.changes++;
        cost.bytes += new TextEncoder().encode(JSON.stringify(newValue)).length;
        rows.set(key, newValue.calls);
        cost.calls = [...rows.values()].reduce((a,b) => a+b, 0);
      }
    });
    return true;
  })()`), true);
  assert.equal(await run("(globalThis.browser ?? chrome).runtime.sendMessage({type:'history',action:'enable'})"),true);
  return async expected => {
    for (let i = 0; i < 100; i++) {
      const data = JSON.parse(await run('JSON.stringify(globalThis.cost)'));
      if (data.calls === expected) return data;
      await delay(50);
    }
    throw Error('Missing daily history reports, expected '+expected+' saw '+await run('JSON.stringify(globalThis.cost)'));
  };
}

async function chrome(t, mode) {
  const profile = await mkdtemp(join(tmpdir(), 'sms-cpu-'));
  t.after(() => rm(profile, { force: true, recursive: true, maxRetries: 5 }));
  let ctx, page, history;
  if (mode === 'off') {
    ctx = await chromium.launchPersistentContext(profile, { channel: 'chromium', headless: true });
    t.after(() => ctx.close());
    page = await ctx.newPage();
    await setupDraftFixture(page);
  } else {
    // Pregrant only the intercepted origin in a disposable copy to avoid permission dialogs.
    const dir = await mkdtemp(join(tmpdir(),'sms-extension-'));
    t.after(() => rm(dir,{recursive:true,force:true,maxRetries:5}));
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
    if (mode !== 'inactive') assert.equal(await page.evaluate(({ mode, grants }) => chrome.runtime.sendMessage({
      type: 'set-mode', origin: 'https://chatgpt.com', mode, grants,
    }), {mode: mode === 'light' ? 'diagnose' : mode.startsWith('adaptive') ? 'adaptive' : 'detailed',
      grants: timing(mode) ? [grant(policies.find(p => p.browser === 'chrome' && p.url === 'https://chatgpt.com/'))] : []}), true);
    const options = page;
    if (mode === 'history') history = await historyProbe(expr => options.evaluate(expr));
    if (mode === 'adaptiveHistory') {
      assert.equal(await options.evaluate(()=>chrome.runtime.sendMessage({type:'history',action:'enable'})),true);
      // Reopen only after sampling. A final snapshot cannot count change events.
      history = async expected => {
        const view = await ctx.newPage();
        await view.goto('chrome-extension://' + id + '/options.html');
        for (let i=0;i<100;i++) {
          const data=await view.evaluate(async()=>{
            const rows=Object.entries(await chrome.storage.local.get(null))
              .filter(([k])=>k.startsWith('v1:daily:')).map(([,r])=>r);
            if(!rows.length || rows.some(r=>r.partial || Object.keys(r.open).length))return;
            return {calls:rows.reduce((sum,r)=>sum+r.calls,0),changes:null,
              bytes:rows.reduce((sum,r)=>sum+new TextEncoder().encode(JSON.stringify(r)).length,0)};
          });
          if (data?.calls===expected) return data;
          await delay(50);
        }
        throw Error('Unconfirmed final daily report');
      };
    }
    page = await ctx.newPage();
    await setupDraftFixture(page);
  }
  if (net) {
    for (const tab of ctx.pages()) if (tab !== page) await tab.close();
    assert.equal(ctx.pages().length,1);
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
    if (!['inactive','off'].includes(mode)) await p.waitForFunction('!!' + active, null, { timeout: 5000 });
    await p.evaluate(async n => {
      const bytes = new Uint8Array(n * 1024);
      for (let i = 0; i < bytes.length; i += 65536) crypto.getRandomValues(bytes.subarray(i, i + 65536));
      // A changing, incompressible synthetic record.
      window.count = window.requests = 0;
      window.waits = [];
      window.verifyDraft=async()=>{
        const saved=await readDraft();
        return saved?.length===bytes.length && bytes.every((v,i)=>saved[i]===v);
      };
      // Update the expected marker on input, not on save. A missed final
      // callback must fail the byte comparison even if all prior commits succeeded.
      window.P = () => {
        window.waits.push(performance.now()-window.typed);
        window.requests++;
        window.saved = write('save', bytes).then(ok => { if (ok) window.count++; });
      };
      document.querySelector('div').oninput = () => { bytes[0]++; window.typed=performance.now(); clearTimeout(window.timer); window.timer = caller(); };
      if (!await write()) throw Error("Warmup failed");
    }, kib);
    await p.locator('div').focus();
  }
  return { cpu, history, profile, root: join(profile, 'Default', 'IndexedDB'),
    workers: pages.map(p => ({ read: expr => p.evaluate(expr), type: () => p.keyboard.insertText('한') })) };
}

async function mozilla(t, mode) {
  const { page, evaluate, send, profile, navigate, origin, setMode, run } = await openFirefox(t, mode !== 'off');
  const history = mode === 'history' ? await historyProbe(run) : undefined;
  if (setMode) assert.equal(await setMode(mode === 'adaptiveControl' ? 'adaptive' : history ? 'detailed' : mode === 'light' ? 'diagnose' : mode), true);
  const pages = [];
  for (let i = pages.length; i < tabs; i++) {
    if (run) await run('browser.tabs.create({url:"' + origin + '/tab-' + i + '"}).then(tab=>tab.id)');
    else await evaluate(page, 'void window.open("' + origin + '/tab-' + i + '")');
    const child = (await send('browsingContext.getTree')).contexts.find(c => c.context !== page && !pages.includes(c.context));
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
  return { workers, history, profile, root: join(base, dir, 'idb') };
}

async function measure(engine, mode) {
  const cleanup = [];
  let version;
  const startedAt=Date.now();
  const launched = performance.now();
  try {
    const { workers, root, cpu, history, profile } = await engine({ after: f => cleanup.unshift(f), diagnostic: v => { version = v; } }, mode);
    const setupMs=Math.round(performance.now()-launched);
    let processInfo = await processSample();
    const workingSets = [];
    let osBytes = 0, last = 0;
    function memory(ms = 0) {
      if (processInfo) workingSets.push([ms, processInfo.workingSet]);
    }
    memory();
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
    const initial = net ? await files(profile) : null;
    const finish = net ? changes(profile,root) : null;
    if (finish) cleanup.unshift(finish);
    const start = performance.now();
    let inputs = 0;
    const starts = [], latencies = [];
    do {
      if (paired) starts.push(Math.round(performance.now() - start));
      const typing = performance.now();
      for (const w of workers) await w.type();
      if (paired) latencies.push(Math.ceil(performance.now()-typing));
      inputs++;
      if (!paired) await delay(seconds > 60 && inputs % 3 === 0 ? 9300 : 350);
      await sample();
      const elapsed = performance.now() - start;
      if (paired && inputs < fixed) await delay(Math.max(0, gaps[inputs-1] - (performance.now() - start - starts.at(-1))));
      if (elapsed - last >= 60000) {
        last = elapsed;
        const next = await processSample();
        const delta = transferDelta(processInfo, next);
        osBytes = delta == null || osBytes == null ? null : osBytes + delta;
        processInfo = next;
        memory(elapsed);
        console.log(JSON.stringify({ progressSeconds: Math.round(elapsed / 1000), mode, tabs, inputs,
          workingSet: next?.workingSet, osBytes, growth }));
      }
    } while (paired ? inputs < fixed : performance.now() - start < seconds * 1000);
    await delay(1500);
    let control = false;
    const waits=[];
    let commits = 0, adjusted = 0, requests = 0;
    for (const { read } of workers) {
      await read('window.saved');
      const count = await read('count');
      assert.ok(count > 0);
      commits += count;
      if (engine===chrome && paired) waits.push(...await read('window.waits'));
      requests += engine === chrome ? await read('window.requests') : inputs;
      const s = JSON.parse(await read('JSON.stringify(' + snapshot + ' ?? null)'));
      if (mode === 'off' || mode === 'inactive') assert.equal(s, null);
      else {
        assert.ok(s.running && s.intact);
        assert.equal(s.light, mode === 'light' || mode.startsWith('adaptive'));
        assert.equal(s.indexedDB.succeeded, count + 1);
        if(mode==='adaptiveHistory' && s.pilot.state==='off') control=true;
        if(mode==='adaptiveControl') {
          assert.equal(s.pilot.state,'off');
          assert.equal(s.pilot.pending,0);
          assert.equal(s.pilot.adjusted,0);
        }
        adjusted += s.pilot.adjusted;
        if (tabs === 1 && (mode === 'optimize' || s.pilot.adjusted)) assert.ok(s.pilot.confirmed);
        if (mode === 'adaptive' && kib === 1) assert.equal(s.pilot.adjusted, 0);
      }
    }
    assert.equal(commits, requests, 'Incomplete or failed fixture writes');
    if (engine === mozilla) assert.equal(commits, inputs * tabs);
    if (history || cost && mode!=='off' && mode!=='inactive')
      for (const w of workers) await w.read(active + '(true).running');
    if(cost)await delay(500);
    let daily = history && !cost ? await history(commits + tabs) : null;
    if (tabs > 1 || !timing(mode)) assert.equal(adjusted, 0);
    await sample();
    const notifications = finish?.();
    const final = initial && await files(profile);
    const profileGrowth = initial && positiveGrowth(initial,final);
    const areas = initial && growthByArea(profile,initial,final);
    const after = await cpu?.();
    const cpuSeconds = before ? [...before].reduce((sum, [id, time]) => sum + ((after.get(id) ?? time) - time), 0) : null;
    const end = await processSample();
    const delta = transferDelta(processInfo, end);
    const osWriteTransferBytes = delta == null || osBytes == null ? null : osBytes + delta;
    processInfo = end;
    const elapsedMs = Math.round(performance.now() - start);
    memory(elapsedMs);
    const trend = memoryTrend(workingSets, elapsedMs);
    if (history && cost) daily=await history(commits+tabs);
    const mismatches=net ? +(await workers[0].read('verifyDraft()')!==true) : null;
    if(net)assert.equal(mismatches,0,'Final synthetic draft differs');
    const result = { startedAt, mismatches, setupMs, control, ...notifications, ...(initial && { profileGrowth, areas }),
      ...(waits.length && {callbackP95Ms:waits.sort((a,b)=>a-b)[Math.ceil(waits.length*.95)-1]}),
      version, mode, tabs, kib, daily, workingSets, trend, osWriteTransferBytes, elapsedMs,
      ...(paired && { interval, starts, failures:requests-commits, inputP95Ms:latencies.sort((a,b)=>a-b)[Math.ceil(latencies.length*.95)-1] }), inputs: inputs * tabs, requests, commits, adjusted, events, sampledFileGrowthBytes: growth, cpuSeconds };
    if (cost) {
      const closing=performance.now();
      while(cleanup.length) await cleanup.shift()();
      result.teardownMs=Math.round(performance.now()-closing);
    }
    console.log(JSON.stringify(result));
    if (seconds === 28800 && process.platform === 'win32') {
      assert.ok(trend, 'Insufficient hourly samples');
      assert.equal(trend.sustainedGrowth, false, 'Review increasing hourly browser working sets');
    }
    return result;
  } finally { for (const f of cleanup) await f(); }
}

if (net) {
  assert.ok(tabs === 1 && !compareTiming && process.env.SMS_ENGINE !== 'mozilla');
  const samples = [];
  for (let round=0;round<rounds;round++) {
    const row = {};
    for (const mode of (cost ? sequence(['adaptiveHistory','off','inactive','light','adaptive'],round) : round % 2 ? ['adaptive','off'] : ['off','adaptive'])) row[mode] = await measure(chrome,mode);
    samples.push(row);
  }
  const summary = pairedSummary(samples,true);
  await writeFile('.output/'+base+(cost?'-cost.json':'-net.json'),JSON.stringify({samples,summary,trial:report(samples,{source:'fixture',version:pkg.version,install:'modified-fixture',execution:process.env.SMS_ISOLATED==='1'?'isolated':'uncontrolled',engine:'chrome'})},null,2)+'\n');
} else if (compareTiming) {
  assert.ok(tabs === 1 && process.env.SMS_ENGINE !== 'mozilla');
  const runs = {};
  for (const m of ['off','optimize','adaptive']) runs[m] = await measure(chrome, m);
  assert.equal(runs.adaptive.inputs, runs.off.inputs);
  await writeFile('.output/' + base + '-timing.json', JSON.stringify(runs, null, 2) + '\n');
} else if (paired) {
  const report = {};
  for (const engine of [chrome, mozilla]) {
    if (process.env.SMS_ENGINE && process.env.SMS_ENGINE !== engine.name) continue;
    const supported = engine === chrome ? modes : geckoModes;
    const samples = [];
    for (let round = 0; round < rounds; round++) {
      const series = {};
      for (const mode of sequence(supported, round)) series[mode] = await measure(engine, mode);
      samples.push(series);
    }
    report[engine.name] = { samples, summary: pairedSummary(samples) };
  }
  await writeFile('.output/' + base + '-paired.json', JSON.stringify(report, null, 2) + '\n');
} else for (const count of matrix ? [1, 3, 10] : [tabs]) {
  tabs = count;
  for (const engine of [chrome, mozilla]) {
    const runs = {};
    for (const mode of engine === chrome ? modes : geckoModes) {
      if (process.env.SMS_ENGINE && process.env.SMS_ENGINE !== engine.name) continue;
      if (process.env.SMS_MODE && process.env.SMS_MODE !== mode) continue;
      runs[mode] = await measure(engine, mode);
      const reference = mode === 'history' ? 'detailed' : 'off';
      if (mode !== reference && runs[reference])
        console.log(JSON.stringify({ engine: engine.name, tabs, mode, reference,
          comparison: compareRuns(runs[reference], runs[mode]) }));
    }
  }
}
