import { test } from 'node:test';
import { readFile } from 'node:fs/promises';
import { setImmediate as tick } from 'node:timers/promises';
import assert from 'node:assert/strict';
import { fields } from '../core/daily.ts';
import { day, consent, dailyPrefix, saveError } from '../core/history.ts';
import { worker } from '../scripts/worker.mjs';
import { runInNewContext } from 'node:vm';
import { webSite } from '../adapters/generic.ts';
import { keyFor, modeFor, registration } from '../core/policies.ts';

test('packaged auto-start retries a disconnected worker once and respects cancellation', async () => {
  const source = await readFile('.output/chrome-mv3/content-scripts/auto.js', 'utf8');
  for (const scenario of ['recover', 'empty', 'offline', 'denied', 'pause', 'remove', 'pagehide', 'save-my-ssd:no-restart']) {
    const location = new URL('https://fixture.example/');
    const window = new EventTarget();
    const timers = [];
    let calls = 0, stops = 0, changed;
    window.addEventListener('save-my-ssd:stop-auto-v7', () => stops++);
    const chrome = {
      extension: { inIncognitoContext: false },
      storage: {
        local: { get: async key => ({ [key]: { monitoring: 'diagnose' } }) },
        onChanged: { addListener(fn) { changed = fn; } },
      },
      runtime: { async sendMessage() {
        calls++;
        if (scenario === 'denied') return false;
        if (scenario === 'empty') return calls === 1 ? undefined : true;
        if (scenario === 'recover' && calls === 2) return true;
        throw Error('message channel closed');
      } },
    };
    runInNewContext(source, { chrome, location, window, top: window, Event, setTimeout: fn => timers.push(fn) });
    await tick();
    assert.equal(calls, 1, scenario);
    if (scenario === 'denied') {
      assert.equal(timers.length, 0);
      continue;
    }
    assert.equal(timers.length, 1, scenario);
    if (scenario === 'pause') changed({ ['paused:' + location.origin]: { newValue: true } }, 'local');
    if (scenario === 'remove') changed({ [keyFor(location)]: { oldValue: { monitoring: 'diagnose' } } }, 'local');
    if (scenario === 'pagehide' || scenario.endsWith('no-restart')) window.dispatchEvent(new Event(scenario));
    timers.shift()();
    await tick();
    assert.equal(calls, ['recover', 'empty', 'offline'].includes(scenario) ? 2 : 1, scenario);
    assert.equal(timers.length, 0, scenario);
    if (scenario === 'recover' || scenario === 'empty') assert.equal(stops, 0);
    if (scenario === 'offline') assert.equal(stops, 1);
  }
});

test('generic origins are normalized without paths, wildcard access or special schemes', () => {
  const site = webSite('https://Notes.Example:9443/chat/private?q=secret#title');
  assert.equal(keyFor(site), 'auto:https://notes.example:9443');
  assert.deepEqual(registration(site).matches, ['https://notes.example/*']);
  assert.notEqual(keyFor(site), keyFor(webSite('https://notes.example/')));
  for (const url of ['about:blank', 'ftp://ftp.example', 'file:///doc', 'chrome-extension://id/page',
    'blob:https://chatgpt.com/id', 'https://*.example/', 'https://user@example.org']) assert.equal(webSite(url), undefined);
  for (const url of ['http://chatgpt.com/', 'https://chatgpt.com.evil/', 'https://chatgpt.com:8888/']) {
    assert.equal(modeFor('optimize'), 'off');
  }
});

test('Chrome DSH accepts only the latest approval per origin across overlapping prompts', async () => {
  const { source } = await worker('chrome');
  const origin = 'http://localhost:9123';
  const other = 'http://localhost:9124';
  const asset = '/assets/index-DhkunP1Z.js';
  const pattern = 'http://localhost/*';
  const popup = { id: 'test', url: 'extension://test/popup.html' };
  const messages = [], prompts = [], writes = [], injections = [];
  const data = new Map();
  const event = { addListener() {} };
  const browser = {
    runtime: { id: 'test', getURL: path => 'extension://test' + path,
      onStartup: event, onInstalled: event, onMessage: { addListener: fn => messages.push(fn) } },
    tabs: { get: async id => ({ id, url: (id === 2 ? other : origin) + '/' }) },
    storage: { local: {
      get: async keys => Object.fromEntries([].concat(keys ?? [...data.keys()])
        .filter(k => data.has(k)).map(k => [k, data.get(k)])),
      set: async values => {
        for (const [key, value] of Object.entries(values)) {
          writes.push([key, value]);
          data.set(key, value);
        }
      },
      remove: async key => data.delete(key),
    } },
    permissions: { onRemoved: event,
      request: ({ origins }) => {
        assert.deepEqual([...origins], [pattern]);
        const prompt = Promise.withResolvers();
        prompts.push(prompt);
        return prompt.promise;
      },
      contains: async ({ origins }) => origins[0] === pattern,
    },
    scripting: {
      getRegisteredContentScripts: async () => [],
      executeScript: async ({ target }) => {
        injections.push(target.tabId);
        return [{ result: true }];
      },
    },
  };
  runInNewContext(source, { browser, URL, crypto, setTimeout, performance });
  const remember = (tabId, address) => new Promise(resolve => {
    const msg = { type: 'dsh', origin: address, tabId, asset };
    assert.ok(messages.some(fn => fn(msg, popup, resolve) === true));
  });
  const old = remember(1, origin);
  const independent = remember(2, other);
  const latest = remember(3, origin);
  assert.equal(prompts.length, 3);
  prompts[2].resolve(false);
  assert.equal(await latest, false);
  prompts[1].resolve(true);
  assert.equal(await independent, true);
  prompts[0].resolve(true);
  assert.equal(await old, false);
  assert.deepEqual(writes, [['dsh:' + other, asset]]);
  assert.deepEqual([...new Set(injections)], [2]);
  assert.equal(data.has('dsh:' + origin), false);

  // An older reply must not consume the ticket of a still-pending successor.
  const earlier = remember(4, origin);
  const successor = remember(5, origin);
  prompts[3].resolve(true);
  assert.equal(await earlier, false);
  prompts[4].resolve(true);
  assert.equal(await successor, true);
  assert.deepEqual([...new Set(injections)], [2, 5]);
  assert.deepEqual(writes, [['dsh:' + other, asset], ['dsh:' + origin, asset]]);
  assert.equal(data.get('dsh:' + origin), asset);
  assert.equal(data.get('dsh:' + other), asset);
});

for (const engine of ['chrome', 'firefox']) {
  test(engine + ' DSH rolls back a stored approval on injection failure and permits a clean retry', async () => {
    const { source } = await worker(engine);
    const origin = 'http://localhost:9123';
    const pattern = 'http://localhost/*';
    const key = 'dsh:' + origin;
    const other = 'dsh:http://localhost:9124';
    const asset = '/assets/index-DhkunP1Z.js';
    const popup = { id: 'test', url: 'extension://test/popup.html' };
    const phases = ['watch', 'load', 'resume'];
    for (const shared of [false, true]) {
      for (const failure of phases) {
        const data = new Map(shared ? [[other, asset]] : []);
        const grants = new Set([pattern]);
        const messages = [];
        const calls = [];
        const removals = [];
        const event = { addListener() {} };
        let fail = true;
        const browser = {
          runtime: { id: 'test', getURL: path => 'extension://test' + path,
            onStartup: event, onInstalled: event, onMessage: { addListener: fn => messages.push(fn) } },
          tabs: { get: async id => ({ id, url: origin + '/' }) },
          storage: { local: {
            getKeys: async () => [...data.keys()],
            get: async keys => Object.fromEntries([].concat(keys).filter(k => data.has(k)).map(k => [k, data.get(k)])),
            set: async values => { for (const [k, v] of Object.entries(values)) data.set(k, v); },
            remove: async k => data.delete(k),
          } },
          permissions: { onRemoved: event, request: async ({ origins }) => grants.has(origins[0]),
            contains: async ({ origins }) => grants.has(origins[0]),
            remove: async ({ origins }) => { removals.push(...origins); return grants.delete(origins[0]); } },
          scripting: {
            getRegisteredContentScripts: async () => [],
            executeScript: async params => {
              const phase = params.files ? 'load' : params.world === 'MAIN' ? 'resume'
                : params.args[0] === key ? 'watch' : 'match';
              calls.push([phase, data.get(key)]);
              if (fail && phase === failure) throw Error('Injection failed at ' + failure);
              return [{ result: true }];
            },
          },
        };
        runInNewContext(source, { browser, URL, crypto, setTimeout, performance });
        const remember = () => new Promise(resolve => {
          const msg = { type: 'dsh', tabId: 42, origin, asset };
          assert.ok(messages.some(fn => fn(msg, popup, resolve) === true));
        });
        const expected = [['match', undefined], ...phases.map(phase => [phase, asset])];
        assert.equal(await remember(), false);
        assert.deepEqual(calls, expected.slice(0, phases.indexOf(failure) + 2));
        assert.equal(data.has(key), false);
        assert.equal(data.get(other), shared ? asset : undefined);
        assert.deepEqual(removals, shared ? [] : [pattern]);
        assert.equal(grants.has(pattern), shared);

        fail = false;
        calls.length = 0;
        grants.add(pattern);
        assert.equal(await remember(), true);
        assert.deepEqual(calls, expected);
        assert.equal(data.get(key), asset);
        assert.equal(grants.has(pattern), true);
      }
    }
  });

  test(engine + ' background reconciles permissions, origins, browser modes and registration failures', async () => {
    const handlers = {};
    const listener = key => ({ addListener: fn => {
      if (key === 'message' && handlers.message) handlers.dsh = handlers.message;
      handlers[key] = fn;
    } });
    const data = {};
    const grants = new Set();
    const registered = new Map();
    const starts = [];
    const popup = { url: 'extension://test/popup.html', id: 'test' };
    const options = { url: 'extension://test/options.html', id: 'test' };
    const origin = 'https://site.example';
    const pattern = origin + '/*';
    const tab = { url: origin + '/path', id: 'test', frameId: 0, tab: { id: 3 } };
    const mock = {
      tabs: { onUpdated: listener('updated') },
      runtime: { id: 'test', getURL: path => 'extension://test' + path,
        onConnect: listener('connect'), onStartup: listener('startup'), onInstalled: listener('install'), onMessage: listener('message') },
      storage: { local: {
        get: async key => key === null ? { ...data } : Object.fromEntries([].concat(key).map(k => [k, data[k]])),
        set: async entry => Object.assign(data, entry),
        remove: async key => { for (const k of [].concat(key)) delete data[k]; },
      } },
      permissions: { onRemoved: listener('removed'),
        contains: async ({ origins }) => grants.has(origins[0]),
        remove: async ({ origins }) => grants.delete(origins[0]) },
      scripting: {
        getRegisteredContentScripts: async () => [...registered.values()],
        registerContentScripts: async ([item]) => {
          if (item.matches[0].includes('broken')) throw Error('registration');
          registered.set(item.id, item);
        },
        unregisterContentScripts: async ({ ids }) => ids.forEach(id => registered.delete(id)),
        executeScript: async params => { if(params.files){starts.push(params.files);return [{result:crypto.randomUUID()}]} starts.push(params.args); },
      },
    };
    const { source } = await worker(engine);
    let clock = 0;
    const restart = () => runInNewContext(source, { browser: mock, URL, crypto, setTimeout, performance: { now: () => clock } });
    restart();
    const send = (sender, msg) => new Promise(resolve => {
      if (!handlers.message(msg, sender, resolve)) resolve(false);
    });
    const loopback = 'http://localhost:9123';
    const removal = mock.permissions.remove;
    const removalAttempts = [];
    mock.permissions.remove = async ({ origins }) => {
      removalAttempts.push(...origins);
      return false;
    };
    grants.add('http://localhost/*');
    data['dsh:'+loopback] = '/assets/index-DhkunP1Z.js';
    const forgotten = await new Promise(resolve => {
      assert.equal(handlers.dsh({ type: 'dsh', origin: loopback, asset: null }, popup, resolve), true);
    });
    assert.deepEqual(removalAttempts, ['http://localhost/*']);
    assert.equal(forgotten, false);
    assert.equal(data['dsh:'+loopback], undefined);
    assert.equal(grants.has('http://localhost/*'), true);
    mock.permissions.remove = removal;
    data['dsh:'+loopback] = '/assets/index-DhkunP1Z.js';
    grants.add('http://localhost/*');
    for(const url of [loopback+'/', 'https://localhost:9123/', 'http://localhost:9124/', loopback+'/other']){
      handlers.updated(42,{status:'complete'},{url, incognito:url===loopback+'/'});
    }
    await new Promise(resolve=>setImmediate(resolve));
    assert.deepEqual(starts,[]);
    handlers.updated(42,{status:'complete'},{url:loopback+'/'});
    await new Promise(resolve=>setImmediate(resolve));
    assert.deepEqual([...starts.at(-1)], [loopback,data['dsh:'+loopback]]);
    starts.length=0;
    grants.delete('http://localhost/*');
    handlers.updated(42,{status:'complete'},{url:loopback+'/'});
    await new Promise(resolve=>setImmediate(resolve));
    assert.equal(data['dsh:'+loopback],undefined);
    assert.deepEqual(starts,[]);
    // Finals for different paths of the same origin share a commit, never an ACK.
    mock.storage.session = { get: async () => ({}), remove: async () => {} };
    data[consent] = crypto.randomUUID();
    const token = data[consent] + '//';
    const totals = Object.fromEntries(fields.map(k => [k, 0]));
    Object.assign(totals, { calls: 1, completed: 1, localStorage: 1 });
    const original = mock.storage.local.set;
    let writes = 0;
    const startWrite = Promise.withResolvers(), gate = Promise.withResolvers();
    mock.storage.local.set = async changes => {
      if (Object.keys(changes).some(k => k.startsWith(dailyPrefix))) {
        writes++;
        startWrite.resolve();
        await gate.promise;
      }
      return original(changes);
    };
    const submit = (id, path, value = totals) => send({ ...tab, url: origin + path },
      { type: 'summary-v1', token, totals: value, id, date: day(), final: true });
    const ids = Array.from({ length: 10 }, () => crypto.randomUUID());
    let replied = false;
    const done = Promise.all([...ids.map((id,i) => submit(id, '/' + i)), submit(ids[0], '/dup'),
      submit(crypto.randomUUID(), '/bad', { ...totals, calls: -1 })]).then(r => { replied = true; return r; });
    await startWrite.promise;
    assert.equal(replied, false);
    gate.resolve();
    assert.deepEqual(await done, [...Array(10).fill(true), false, false]);
    assert.equal(writes, 1);
    const daily = Object.keys(data).find(k => k.startsWith(dailyPrefix));
    assert.equal(data[daily].calls, 10);
    assert.equal(data[daily].sessions, 10);
    // A valid receipt is marked accepted before the shared storage write settles.
    const pendingIds = [crypto.randomUUID(), crypto.randomUUID()];
    const resend = () => Promise.all(pendingIds.map(id => submit(id, '/retry')));
    const errors = [];
    mock.storage.session.set = async entry => { errors.push(entry[saveError]); };
    const writeSummary = mock.storage.local.set;
    let failures = 0;
    mock.storage.local.set = async changes => {
      if (Object.hasOwn(changes, daily)) {
        failures++;
        throw Error('storage full');
      }
      return writeSummary(changes);
    };
    assert.deepEqual(await resend(), [false, false]);
    assert.equal(failures, 2);
    assert.deepEqual(errors, [true]);
    assert.equal(data[daily].calls, 10);
    assert.equal(data[daily].sessions, 10);
    mock.storage.local.set = writeSummary;
    assert.deepEqual(await resend(), [true, true]);
    assert.deepEqual(await resend(), [false, false]);
    assert.equal(writes, 2);
    assert.equal(data[daily].calls, 12);
    assert.equal(data[daily].sessions, 12);

    const beforeClear = submit(crypto.randomUUID(), '/before');
    const clear = send(options, { type: 'history', action: 'clear' });
    const afterClear = submit(crypto.randomUUID(), '/after');
    assert.deepEqual(await Promise.all([beforeClear, clear, afterClear]), [true,true,false]);
    assert.equal(data[daily], undefined);
    mock.storage.local.set = original;
    // Queue both generations while the clear barrier is retrying deletion.
    const previousToken = data[consent] + '//';
    const reportWith = value => send(tab, {
      type: 'summary-v1', token: value, totals, id: crypto.randomUUID(), date: day(), final: true,
    });
    assert.equal(await reportWith(previousToken), true);
    const oldDaily = Object.keys(data).find(k => k.startsWith(dailyPrefix));
    const removeHistory = mock.storage.local.remove;
    const generations = [];
    const queued = [];
    mock.storage.local.remove = async keys => {
      if (Array.isArray(keys) && keys.includes(oldDaily)) {
        generations.push(data[consent]);
        if (generations.length === 1) {
          queued.push(reportWith(previousToken), reportWith(data[consent] + '//'));
          throw Error('temporary removal failure');
        }
      }
      return removeHistory(keys);
    };
    assert.equal(await send(options, { type: 'history', action: 'clear' }), true);
    assert.deepEqual(await Promise.all(queued), [false, true]);
    assert.notEqual(data[consent] + '//', previousToken);
    assert.deepEqual(generations, [data[consent], data[consent]]);
    assert.equal(data[oldDaily], undefined);
    const remaining = Object.keys(data).filter(k => k.startsWith(dailyPrefix));
    assert.equal(remaining.length, 1);
    assert.equal(data[remaining[0]].calls, 1);
    assert.equal(data[remaining[0]].sessions, 1);
    mock.storage.local.remove = removeHistory;
    assert.equal(await send(options, { type: 'history', action: 'clear' }), true);
    if (engine === 'firefox') {
      const drain = () => send(options, { type: 'history', action: 'enable' });
      for (const scenario of ['lost-final', 'normal', 'disconnect-only', 'expired', 'pending', 'cleared']) {
        const replies = [];
        handlers.connect({ name: 'summary-v1', sender: tab,
          onMessage: listener('report'), onDisconnect: listener('disconnect'),
          postMessage: reply => replies.push([...reply]) });
        const id = crypto.randomUUID();
        const report = { type: 'summary-v1', token: data[consent] + '//', id, date: day(),
          totals: scenario === 'pending' ? { ...totals, completed: 0 } : totals };
        if (scenario !== 'disconnect-only') handlers.report('departing');
        handlers.report({ ...report, request: 'checkpoint', final: false });
        if (scenario === 'normal') handlers.report({ ...report, request: 'final', final: true });
        if (scenario === 'expired') clock += 2000;
        if (scenario === 'cleared') assert.equal(await send(options, { type: 'history', action: 'clear' }), true);
        handlers.disconnect();
        assert.equal(await drain(), true);
        assert.deepEqual(replies, scenario === 'normal' ? [['checkpoint', true], ['final', true]] : [['checkpoint', true]]);
        const rows = Object.keys(data).filter(k => k.startsWith(dailyPrefix));
        if (scenario === 'cleared') {
          assert.equal(rows.length, 0);
          continue;
        }
        assert.equal(rows.length, 1);
        const row = data[rows[0]];
        assert.equal(row.calls, 1);
        assert.equal(row.sessions, 1);
        const closed = scenario === 'lost-final' || scenario === 'normal';
        assert.deepEqual(Object.keys(row.open), closed ? [] : [id]);
        assert.deepEqual([...row.closed], closed ? [id] : []);
        assert.equal(row.detail.limited, Number(scenario === 'lost-final'));
        if (scenario === 'lost-final') {
          assert.equal(await send(tab, { ...report, final: true }), false);
          assert.equal(data[rows[0]].calls, 1);
        }
        assert.equal(await send(options, { type: 'history', action: 'clear' }), true);
      }
    }
    delete data[consent];
    const save = (mode, address = origin) => send(popup, { type: 'set-mode', origin: address, mode });
    const start = sender => send(sender, { type: 'auto-start' });
    assert.equal(await save('diagnose'), false);
    const request = {type:'allow',mode:'diagnose',origin,grants:[]};
    const prompts=[];
    mock.permissions.request=({origins})=>{
      assert.deepEqual(Array.from(origins),[pattern]);
      const prompt=Promise.withResolvers();
      prompts.push(prompt);
      return prompt.promise;
    };
    for(const sender of [tab,options,{...popup,id:'wrong'},{...popup,tab:{incognito:true}}])
      assert.equal(await send(sender,request),false);
    for(const patch of [{origin:origin+'/path'},{mode:'off'},{mode:'bad'}])
      assert.equal(await send(popup,{...request,...patch}),false);
    assert.equal(prompts.length,0);
    if(engine==='chrome'){
      const declined=send(popup,request);
      prompts.shift().resolve(false);
      assert.equal(await declined,null);
      assert.equal(registered.size,0);
      const failed=send(popup,request);
      prompts.shift().reject(Error('prompt closed'));
      assert.equal(await failed,null);
      const stale=send(popup,request);
      // A dismissed popup must not stall unrelated settings or override off.
      assert.equal(await save('off'),true);
      grants.add(pattern);
      prompts.shift().resolve(true);
      assert.equal(await stale,false);
      assert.equal(registered.size,0);
      grants.delete(pattern);
      const missing=send(popup,request);
      prompts.shift().resolve(true);
      assert.equal(await missing,false);
      assert.equal(registered.size,0);
      // The worker must finish even if there is no popup to consume the reply.
      assert.equal(handlers.message(request,popup,()=>{}),true);
      grants.add(pattern);
      prompts.shift().resolve(true);
      await new Promise(resolve=>setImmediate(resolve));
      assert.equal(registered.size,1);
      assert.equal(await save('off'),true);
      assert.equal(registered.size,0);
    }else{
      assert.equal(await send(popup,request),false);
      assert.equal(prompts.length,0);
    }
    grants.add(pattern);
    assert.equal(await save('optimize'), false);
    assert.equal(await save('diagnose'), true);
    assert.equal(registered.size, 1);
    const pause = { type: 'pause', origin, paused: true };
    assert.equal(await send(tab, pause), false);
    assert.equal(await send(options, pause), true);
    restart();
    assert.equal(await start(tab), false);
    assert.equal(registered.size, 0);
    assert.ok(grants.has(pattern));
    assert.equal(await start(tab), false);
    assert.equal(await send(options, { ...pause, paused: false }), true);
    assert.equal(registered.size, 1);
    for (const changed of [{ frameId: 1 }, { tab: { id: 3, incognito: true } }, { url: origin + ':8080/' },
      { id: 'other' }, { url: 'https://other.example/' }]) assert.equal(await start({ ...tab, ...changed }), false);
    assert.equal(await start(tab), true);
    assert.equal(starts.length, 1);
    assert.equal(starts[0][2], null);
    assert.equal(starts[0][6], true);
    assert.equal(starts[0][7], null);
    assert.equal(await save('detailed'), true);
    assert.deepEqual(await Promise.all([start(tab), start(tab)]), [false, true]);
    assert.equal(starts.at(-1)[6], false);
    registered.clear();
    restart();
    assert.equal(await start(tab), true);
    assert.equal(registered.size, 1);
    registered.clear();
    handlers.install({ reason: 'update' });
    await start(tab);
    assert.equal(registered.size, 1);
    handlers.removed({ origins: [pattern] });
    assert.equal(await start(tab), false);
    assert.equal(registered.size, 0);
    assert.deepEqual(data, {});
    assert.equal(await save('diagnose', origin + ':8080'), true);
    assert.equal(await save('diagnose'), true);
    assert.equal(await save('off'), true);
    assert.equal(registered.size, 1);
    assert.ok(grants.has(pattern));
    assert.equal(await save('off', origin + ':8080'), true);
    assert.equal(registered.size, 0);
    assert.ok(!grants.has(pattern));
    // A failed unregister must not strand an otherwise unused permission.
    grants.add(pattern);
    assert.equal(await save('diagnose'), true);
    const unregister = mock.scripting.unregisterContentScripts;
    mock.scripting.unregisterContentScripts = async () => { throw Error('unregister failed'); };
    assert.equal(await save('off'), false);
    assert.equal(data['auto:' + origin], undefined);
    assert.equal(grants.has(pattern), false);
    mock.scripting.unregisterContentScripts = unregister;
    assert.equal(await save('off'), true);
    assert.equal(registered.size, 0);

    grants.add(pattern);
    assert.equal(await save('diagnose'), true);
    const removePermission = mock.permissions.remove;
    mock.permissions.remove = async () => false;
    assert.equal(await save('off'), false);
    assert.equal(registered.size, 0);
    assert.ok(grants.has(pattern));
    mock.permissions.remove = removePermission;
    assert.equal(await save('off'), true);
    assert.equal(grants.has(pattern), false);
    // A rejected first write must release only unshared site access.
    const local = mock.storage.local;
    const write = local.set;
    let attempts = 0;
    const full = async () => { attempts++; throw Error('Quota exceeded'); };
    local.set = full;
    grants.add(pattern);
    if (engine === 'chrome') {
      const firstSave = send(popup, request);
      prompts.shift().resolve(true);
      assert.equal(await firstSave, false);
    } else assert.equal(await save('diagnose'), false);
    assert.equal(attempts, 1);
    assert.equal(grants.has(pattern), false);
    assert.equal(registered.size, 0);
    assert.equal(data['auto:' + origin], undefined);

    local.set = write;
    grants.add(pattern);
    assert.ok(await save('diagnose'));
    const beforeQuota = structuredClone(data);
    local.set = full;
    assert.equal(await save('detailed'), false);
    assert.equal(await save('diagnose', origin + ':8443'), false);
    assert.equal(attempts, 3);
    assert.deepEqual(structuredClone(data), beforeQuota);
    assert.ok(grants.has(pattern));
    assert.equal(registered.size, 1);
    local.set = write;
    assert.equal(await save('off'), true);

    grants.add('https://broken.example/*');
    assert.equal(await save('diagnose', 'https://broken.example'), false);
    assert.deepEqual(data, {});
    assert.ok(!grants.has('https://broken.example/*'));
    grants.add('https://chatgpt.com/*');
    const approve = () => send(popup, { type: 'set-mode', origin: 'https://chatgpt.com', mode: 'detailed', grants: ['draft-pilot/2/new-chat/delay-draft'] });
    assert.equal(await save('optimize', 'https://chatgpt.com'), false);
    const adaptive = { type:'set-mode', mode:'adaptive', origin:'https://chatgpt.com',
      grants:['draft-pilot/2/new-chat/delay-draft'] };
    assert.equal(await send(tab,adaptive),false);
    assert.equal(await send(popup,adaptive),engine==='chrome');
    if (engine==='chrome') {
      const root = { ...tab,url:adaptive.origin+'/' };
      const saved = data['auto:' + adaptive.origin];
      assert.equal(saved.timing,2);
      delete saved.timing;
      await start(root);
      assert.equal(starts.at(-1)[2],null);
      assert.equal(starts.at(-1)[6],true);
      assert.equal(await send(popup,adaptive),true);
      await start(root);
      assert.equal(starts.at(-1)[8],true);
      assert.equal(starts.at(-1)[6],true);
      assert.equal(starts.at(-1)[2],adaptive.grants[0]);
      await start({ ...root,url:root.url+'c/other' });
      assert.equal(starts.at(-1)[2],null);
      assert.equal(await save('revoke',adaptive.origin),true);
      await start(root);
      assert.equal(starts.at(-1)[2],null);
      assert.equal(starts.at(-1)[8],true);
    }
    assert.equal(await approve(), engine === 'chrome');
    if (engine === 'chrome') {
      await start({ ...tab, url: 'https://chatgpt.com/c/id' });
      assert.equal(starts.at(-1)[2], null);
      await start({ ...tab, url: 'https://chatgpt.com/' });
      assert.equal(starts.at(-1)[2], 'draft-pilot/2/new-chat/delay-draft');
      assert.match(starts.at(-2)[0],/^policies\/\d+\.js$/);
      assert.match(starts.at(-1)[7], /^[a-f0-9-]{36}$/);
      const approval = 'draft-pilot/2/new-chat/delay-draft';
      const lock = 'v1:block:' + approval;
      assert.equal(await save('mismatch', adaptive.origin), true);
      assert.equal(data[lock], 'mismatch');
      assert.equal(data['auto:' + adaptive.origin].grants.length, 0);
      assert.equal(await approve(), false);
      await start({ ...tab, url: 'https://chatgpt.com/' });
      assert.equal(starts.at(-1)[2], null);
      mock.tabs = { get: async () => ({ url: 'https://chatgpt.com/', active: true }) };
      mock.scripting.executeScript = async params => { starts.push(params.args); return [{ result: true }]; };
      await send(popup, { type: 'manual-start', tabId: 3, origin: 'https://chatgpt.com', command: 'start', approval });
      assert.equal(starts.at(-1)[2], null);
      const unlock = { type: 'unlock', approval };
      assert.equal(await send(tab, unlock), false);
      assert.equal(await send(popup, unlock), false);
      assert.equal(await send(options, { ...unlock, approval: 'unknown' }), false);
      assert.equal(await send(options, unlock), true);
      assert.equal(data[lock], undefined);
      assert.ok(data['v1:cycle:' + approval]);
      assert.equal(await send(options, unlock), false);
      for (const old of ['optimize', 'optimize@draft-pilot/0']) {
        data['auto:https://chatgpt.com'] = old;
        restart();
        assert.equal(await start({ ...tab, url: 'https://chatgpt.com/' }), true);
        assert.equal(starts.at(-1)[2], null);
      }
      assert.equal(await approve(), true);
      assert.equal(await start({ ...tab, url: 'https://chatgpt.com/' }), true);
      assert.equal(starts.at(-1)[2], 'draft-pilot/2/new-chat/delay-draft');
    }
  });
}
