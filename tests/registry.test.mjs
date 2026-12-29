import {buildId} from '../scripts/build-selection.mjs';
import { runInNewContext } from 'node:vm';
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { available, blockKey, grant, policies, policyFor } from '../core/registry.ts';
import { draftPolicy as p, signatures, matchDraft } from '../adapters/chatgpt.ts';
import { observePage, stage0 as stagePolicy } from '../.generated/observer.js';
import stageRoutes from '../core/runtime.ts';
import { bindings, catalog, services } from '../core/catalog.ts';
import { entry, plan, qualified, geckoReady, fingerprint, reviewedBuilds } from '../scripts/policies.mjs';
import { worker } from '../scripts/worker.mjs';

test('only reviewed bindings are emitted, with no duplicate routes or mismatched signatures', () => {
  const groups = plan(bindings);
  assert.deepEqual(groups.flatMap(g => g.items.map(i => i.policy)), policies);
  const binding = bindings.find(b => b.policy === p);
  assert.ok(entry([binding]).includes(grant(p)));
  assert.deepEqual(plan(bindings.filter(b => !b.policy.enabled)), []);
  assert.throws(() => plan([binding,binding]), /Duplicate/);
  for (const patch of [{ factory: 'missing' }, { signatures: [{}] }])
    assert.throws(() => plan([{ ...binding, ...patch }]), /evidence/);
  assert.throws(() => plan([{...binding,policy:{...p,browser:'firefox'}}]), /route/);
  for (const url of [p.url + 'c/:id', 'https://chatgpt.com', 'http://chatgpt.com/'])
    assert.throws(() => plan([{ ...binding, policy: { ...p, url } }]), /route/);
  for (const item of bindings.filter(b => !b.policy.enabled))
    assert.throws(() => plan([{ ...item, policy: { ...item.policy, enabled: true } }]));
});

test('new policy evidence must cover isolation, recovery and net benefit', () => {
  const clean = { trials: 1, mismatches: 0 };
  const review = { loggedIn: true, allBuildChecks: true, reload: clean, close: clean,
    account: clean, conversation: clean, before: 10, after: 8, failureDelta: 0, netBenefit: true };
  assert.ok(qualified(review));
  const trial = { ...review, conversation: { ...clean, trials: 100 }, send: clean };
  assert.ok(qualified(trial,true));
  assert.ok(!qualified({...trial, conversation: {...clean,trials:99}},true));
  assert.ok(!qualified({...trial, send: {...clean,mismatches:1}},true));
  for (const change of [{ after: 9 }, { after: 0 }, { failureDelta: 0.01 }, { netBenefit: false },
    { loggedIn: false }, { allBuildChecks: false }, { reload: null }, { close: { ...clean, trials: 0 } },
    { account: { ...clean, mismatches: 1 } }, { conversation: { ...clean, trials: '1' } }])
    assert.equal(qualified({ ...review, ...change }), false);
});

test('browser and exact route precede uniqueness and consent', () => {
  const firefox = { ...p, browser: 'firefox' };
  const other = { ...p, url: p.url + '?temporary-chat=true' };
  const catalog = [firefox, p, other, { ...p, enabled: false }];
  const origin = new URL(p.url).origin;
  assert.equal(policyFor(p.url, 'chrome', catalog), p);
  assert.equal(policyFor(p.url, 'firefox', catalog), firefox);
  assert.equal(policyFor(other.url, 'chrome', catalog), other);
  assert.deepEqual(available(origin, 'chrome', catalog), [p, other]);
  catalog.push({ ...p, id: 'ambiguous' });
  assert.equal(policyFor(p.url, 'chrome', catalog), undefined);
  assert.deepEqual(available(origin, 'chrome', catalog), [other]);
  assert.deepEqual(available(origin, 'firefox', catalog), [firefox]);
  assert.equal(blockKey(grant(p)), 'v1:block:draft-pilot/2/new-chat/delay-draft');
  const variants = [p, firefox, other, { ...p, revision: '3' }, { ...p, id: 'other' },
    { ...p, scope: 'x/y', action: 'z' }, { ...p, scope: 'x', action: 'y/z' }];
  assert.equal(new Set(variants.map(grant)).size, variants.length);
});

test('active catalog entries have canonical routes and reviewed signatures', () => {
  for (const item of policies.filter(item => item.enabled)) {
    const url = new URL(item.url);
    assert.equal(url.href, item.url);
    assert.equal(url.protocol, 'https:');
    assert.equal(url.username + url.password, '');
    assert.equal(policyFor(item.url, item.browser), item);
    const evidence = readFileSync(item.evidence, 'utf8');
    assert.ok(evidence.includes(item.reviewed));
    if (item !== p) continue; // Other adapters may use a different signature format.
    const digest = createHash('sha256').update(JSON.stringify(signatures)).digest('hex');
    assert.ok(evidence.includes(grant(item) + ' ' + digest));
    for (const s of signatures) {
      assert.equal(new URL(s.assetBase).origin, url.origin);
      assert.ok(s.callers.length && s.callback);
      for (const pos of [s.scheduler, s.update, s.draft, ...s.callers])
        assert.ok(pos.startsWith(s.assetBase) && /\.js:\d+:\d+$/.test(pos));
    }
  }
});

test('reviewed builds match atomically and report drift', () => {
  const a = signatures[0];
  const b = JSON.parse(JSON.stringify(a).replaceAll('startup-v2', 'fixture-v3'));
  const check = (s, callback = s.callback) => matchDraft(['Error', s.scheduler, s.update, s.draft, s.callers[0]]
    .map(pos => 'at fn (' + pos + ')').join('\n'), callback, [a, b]);
  assert.equal(check(a), true);
  assert.equal(check(b), true);
  for (const field of ['scheduler', 'update', 'draft', 'callers'])
    assert.equal(check({ ...a, [field]: b[field] }), 'scheduler');
  assert.equal(check(a, 'changed'), 'scheduler');
  assert.equal(matchDraft(a.assetBase + 'unknown', a.callback), 'assets');
  assert.equal(matchDraft('unrelated', a.callback), false);
});

test('generic injection and Firefox package exclude the draft adapter', async () => {
  const marker = 'save-my-ssd.draft.v5';
  assert.ok(stagePolicy.toString().includes(marker));
  for (const source of [observePage.toString(), (await worker('firefox')).source]) {
    assert.ok(!source.includes(marker));
    assert.ok(!source.includes(signatures[0].assetBase));
  }
  assert.ok(!(await worker('chrome')).source.includes(signatures[0].assetBase));
  const {readFile}=await import('node:fs/promises');
  assert.ok((await readFile('.output/chrome-mv3/policies/0.js','utf8')).includes(signatures[0].assetBase));
});

test('a second reviewed route cannot borrow another grant or factory', () => {
  const url = new URL(p.url);
  const window = {};
  window.top = window;
  const first = () => 1, second = () => 2;
  const routes = [[url.href, 'a', first], [url.href + 'editor', 'b', second]];
  const stage = () => runInNewContext('(' + stageRoutes + ')("test-key",routes)', { location:url, window, URL, routes, setTimeout() {} });
  stage();
  const load = k => window['test-key'](k);
  assert.equal(load('a').create, first);
  assert.equal(load('b').enable, false);
  url.pathname = '/editor';
  assert.equal(load('a'), undefined);
  stage();
  assert.equal(load('b').create, second);
  assert.equal(load('b').enable, true);
  url.search = '?different';
  assert.equal(load('b'), undefined);
});

test('a staged runtime has no hooks, rechecks navigation, and expires on abandoned starts', () => {
  const location = new URL(p.url);
  const window = {};
  window.top = window;
  let expire;
  const setTimeout = (fn, delay) => { assert.equal(delay, 5000); expire = fn; };
  const stage = () => runInNewContext('(' + stagePolicy + ')("test-key")', { location, window, URL, setTimeout });
  stage();
  const load = window['test-key'];
  assert.equal(load(null).enable, false);
  assert.equal(load(grant(p)).enable, true);
  location.hash = 'settings';
  assert.equal(load(grant(p)), undefined);
  expire();
  assert.equal(window['test-key'], undefined);
  location.hostname = 'example.org';
  stage();
  assert.equal(window['test-key'], undefined);
});

test('candidate grant is independent of the thread, never the new chat grant', () => {
  const item = bindings.find(b => b.factory === 'createConversation');
  const policy = {...item.policy, enabled:true};
  const catalog = [p,policy];
  const id = 'aaaaaaaa-1111-4222-8333-aaaaaaaaaaaa';
  const url = p.url + 'c/' + id;
  assert.equal(policyFor(url,'chrome',catalog),policy);
  assert.deepEqual(available(new URL(url).origin,'chrome',catalog),catalog);
  assert.ok(!grant(policy).includes(id));
  assert.notEqual(grant(policy),grant(p));
  for (const bad of [policy.url,url.toUpperCase(),url+'/',url+'?x',url+'#x'])
    assert.equal(policyFor(bad,'chrome',catalog),undefined);
  assert.throws(() => plan([{...item,policy:{...policy,url}}]), /route/);
  assert.throws(() => plan([{...item,policy}]), /evidence/);
});

test('Firefox policy needs independent lifecycle evidence and a scope-specific Gecko factory', () => {
  const clean = {trials:1,mismatches:0};
  const record = {engine:'firefox',unsupportedAdjustments:0,background:clean,restore:clean,send:clean};
  assert.ok(geckoReady(record));
  for (const change of [{engine:'chrome'},{unsupportedAdjustments:1},{background:null},
    {restore:{trials:0,mismatches:0}},{send:{...clean,mismatches:1}}])
    assert.ok(!geckoReady({...record,...change}));
  for (const binding of bindings.filter(b=>b.policy.browser==='firefox')) {
    const policy = {...binding.policy,enabled:true};
    assert.throws(()=>plan([{...binding,policy}]),/evidence/);
    assert.throws(()=>plan([{...binding,policy,factory:'createDraftRuntime'}]),/route/);
    assert.ok(entry([binding]).includes(binding.factory));
  }
});

test('build evidence cannot cross browsers, revisions, asset builds or fixture boundaries', () => {
  const pass = {trials:100,mismatches:0};
  for (const binding of bindings) {
    const p = binding.policy;
    const row = { engine:p.browser, scope:p.scope, date:p.reviewed, source:'live', accounts:2,
      signature:createHash('sha256').update(JSON.stringify(binding.signatures[0])).digest('hex'),
      loggedIn:true, allBuildChecks:true, before:100, after:80, failureDelta:0, netBenefit:true,
      ime:pass,paste:pass,delete:pass,offline:pass,tabs:pass,unsupportedAdjustments:0, background:pass, restore:pass, reload:pass, close:pass, send:pass,
      conversation:pass, account:pass };
    const runtime=fingerprint(binding);
    Object.assign(row,{status:'approved',expires:null,build:buildId(runtime,row.signature)});
    const review = {fingerprint:runtime,builds:[row]};
    assert.ok(reviewedBuilds({...binding,review}));
    for (const patch of [{status:'retired'},{build:'stale'},{expires:'2000-01-01'},{accounts:1},{source:'fixture'},{loggedIn:false},{signature:'other'},
      {scope:'other'},{engine:'other'},{date:'2000-01-01'},{send:null},{ime:null},{offline:{trials:1,mismatches:1}},{after:81}]) {
      assert.ok(!reviewedBuilds({...binding,review:{...review,builds:[{...row,...patch}]}}));
    }
    assert.ok(!reviewedBuilds({...binding,policy:{...p,revision:'next'},review}));
    assert.ok(!reviewedBuilds({...binding,signatures:[...binding.signatures,...binding.signatures],review}));
  }
});

test('resource drift inventory exposes counts only, never observed URLs',async()=>{
  const {inventory}=await import('../benchmarks/assets.mjs');
  const {signatures}=bindings[0];
  const scan=async urls=>inventory({evaluate:(fn,args)=>runInNewContext('('+fn+')(args)',{
    document:{scripts:[]},performance:{getEntriesByType:()=>urls.map(name=>({name}))},args
  })},signatures);
  const rule=signatures[0];
  assert.equal((await scan([]))[0].status,'unknown');
  assert.equal((await scan([rule.assetBase+'new.js']))[0].status,'review-needed');
  const urls = [rule.scheduler,rule.update,rule.draft,...rule.callers].map(x=>x.split('.js:')[0]+'.js');
  const [seen]=await scan(urls);
  assert.equal(seen.status,'assets-present');
  assert.equal(seen.found,new Set(urls).size);
  assert.ok(!JSON.stringify(seen).includes('https:'));
});

test('service registration binds exact origins, independent rules and scheduling contracts',()=>{
  const chat=services.get('https://chatgpt.com');
  const notes={...chat,routes:[{...p,url:'https://notes.example/',enabled:false}],
    contract:{...chat.contract,nativeDelayMs:150,allowedDelaysMs:[300,600]},
    resolve:()=>({runtime:'adapters/notes.ts',factory:'createNotes'}), rules:()=>[]};
  const registration=['https://notes.example',notes];
  const {bindings}=catalog([registration]);
  assert.deepEqual(plan(bindings),[]);
  assert.ok(entry(bindings).includes('[150,300,600'));
  assert.throws(()=>catalog([registration,registration]));
  assert.throws(()=>catalog([['https://notes.example',chat]]));
  for (const patch of [{reset:[]},{dependencies:['../x.ts']},{completion:'request'},{storage:'unknown'}])
    assert.throws(()=>catalog([['https://notes.example',{...notes,contract:{...notes.contract,...patch}}]]));
});

test('resource presence and idle writes alone never grant timing',async()=>{
  const {assess}=await import('../benchmarks/build-check.mjs');
  const probe={editor:'textbox',assets:[{status:'assets-present'}],authenticated:true,phases:[{kind:'idle',writes:2},{kind:'typing',writes:4}]};
  assert.deepEqual(assess(probe),{eligible:false,readyForTrial:true,reasons:[]});
  for(const patch of [{editor:'other'},{authenticated:false},{assets:[]},{phases:[probe.phases[0]]}])
    assert.equal(assess({...probe,...patch}).readyForTrial,false);
});

test('manual trials refuse non-conversation and unverified Firefox routes before editing',async()=>{
 const {conversationTrial}=await import('../benchmarks/conversation.mjs');
 await assert.rejects(conversationTrial({url:()=>p.url},'chrome',true),/Invalid/);
 await assert.rejects(conversationTrial({url:()=>p.url+'c/aaaaaaaa-1111-4222-8333-aaaaaaaaaaaa',
   evaluate:async()=>[]},'firefox',true),/Unverified/);
});

test('web storage services require a synchronous completion contract and matching policy',()=>{
 const service=services.get('https://chatgpt.com');
 const contract={...service.contract,storage:'localStorage',completion:'return'};
 const entries=Array.from({length:10},(_,i)=>{
   const origin='https://notes'+i+'.example';
   return [origin,{...service,contract,routes:[{...p,url:origin+'/',enabled:false,storage:'localStorage'}],
     resolve:()=>({factory:'notes',runtime:'adapters/notes.ts'}),rules:()=>[]}];
 });
 const result=catalog(entries);
 assert.equal(result.bindings.length,10);
 assert.deepEqual(plan(result.bindings),[]);
 assert.throws(()=>catalog([[entries[0][0],{...entries[0][1],contract:service.contract}]]));
});

test('deployment channels reject contradictory states and preserve the original alias',()=>{
  const origin=new URL(p.url).origin, service=services.get(origin);
  const register=(channel,enabled,strategy=service.contract.strategy)=>catalog([[origin,{
    ...service,contract:{...service.contract,strategy},routes:[{...p,channel,enabled}],
  }]]).bindings;
  for(const channel of ['suspended','candidate']){
    assert.deepEqual(plan(register(channel,false)),[]);
    assert.throws(()=>register(channel,true));
  }
  assert.throws(()=>register('stable',false));
  assert.throws(()=>register('unknown',false));
  assert.throws(()=>register('stable',true,'observe-only'));
  assert.throws(()=>register('stable',true,'unknown'));
  assert.equal(grant(register('stable',true)[0].policy),'draft-pilot/2/new-chat/delay-draft');
});

test('the packaged journal is optional and expires if startup is interrupted',()=>{
  for(const browser of ['chrome','firefox']){
    const dir='.output/'+browser+'-mv3/';
    const window=new EventTarget();
    const cleanup=[], notices=[];
    const stage=()=>runInNewContext(readFileSync(dir+'journal.js','utf8'),{
      window,crypto,CustomEvent,setTimeout(fn,ms){assert.equal(ms,5000);cleanup.push(fn)},
    });
    const event=stage();
    window.addEventListener(event,e=>notices.push(e.detail));
    assert.match(event,/^sms-[a-f0-9-]{36}$/);
    assert.equal(typeof window[event],'function');
    assert.deepEqual(Object.keys(window),[]);
    const active=stage();
    window.addEventListener(active,e=>notices.push(e.detail));
    // lifecycle() takes ownership of the second journal before expiry.
    Reflect.deleteProperty(window,active);
    cleanup[0]();
    assert.equal(Object.hasOwn(window,event),false);
    assert.deepEqual(notices,['X']);
    cleanup[1]();
    assert.deepEqual(notices,['X']);
  }
});

test('a start without storage hooks releases the installed receiver on every attempt', async () => {
  for (const engine of ['chrome', 'firefox']) {
    const dir = '.output/' + engine + '-mv3/';
    const { observePage } = await import('../.generated/' + engine + '-worker.js');
    const window = new EventTarget();
    window.top = window;
    const probes = new Set(), timers = [];
    let ports = 0;
    const runtime = {
      onMessage: { addListener: fn => probes.add(fn), removeListener: fn => probes.delete(fn) },
      connect() {
        ports++;
        return { onMessage: { addListener() {} }, onDisconnect: { addListener() {} },
          disconnect() { ports--; } };
      },
    };
    const location = new URL('https://notes.example/');
    const isolated = { window, top: window, location, crypto, browser: { runtime } };
    const main = { window, location, crypto, performance, AbortController, Blob, CustomEvent, queueMicrotask,
      document: { visibilityState: 'visible' }, setTimeout: fn => timers.push(fn) };
    const start = runInNewContext('(' + observePage + ')', main);
    for (let i = 0; i < 2; i++) {
      const event = runInNewContext(readFileSync(dir + 'journal.js', 'utf8'), main);
      runInNewContext(readFileSync(dir + 'receiver.js', 'utf8'), isolated);
      assert.ok(isolated.smsReceiver(location.origin, 'token', event, [], null));
      assert.equal(probes.size, 1);
      assert.equal(ports, engine === 'firefox' ? 1 : 0);
      assert.equal(start(location.host, 'start', null, location.protocol, true, event), null);
      await Promise.resolve();
      for (const expire of timers.splice(0)) expire();
      assert.equal(probes.size, 0);
      assert.equal(ports, 0);
    }
  }
});
