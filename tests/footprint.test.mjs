import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import { pathsFor, checkBudgets, scriptLimits } from '../scripts/footprint.mjs';
import { prepareSummary, consent } from '../core/history.ts';

test('count shared code once per path, both history worlds together and all origins in the package', () => {
  const scripts = [
    { name:'background.js', bytes:30000, worker:true },
    { name:'chunks/shared.js', bytes:1000, worker:true },
    { name:'chunks/menu.js', bytes:2200 },
    { name:'content-scripts/auto.js', bytes:500 },
    { name:'journal.js', bytes:2000 },
    { name:'receiver.js', bytes:1500 },
    { name:'policies/0.js', bytes:3000 },
    { name:'policies/1.js', bytes:4000 },
  ];
  const routes = ['a','b'].map((origin,i) => ({ origin, path:'policies/'+i+'.js' }));
  const result = pathsFor(scripts, routes, { popup:['chunks/menu.js','chunks/shared.js'] });
  assert.equal(result.ui.popup.bytes, 3200);
  assert.equal(result.uiOnly, 2200);
  assert.equal(result.total, 44200);
  assert.equal(result.adapters, 7000);
  assert.deepEqual(result.policies.map(p => p.withHistory), [38000,39000]);
  assert.equal(result.defaultSite, 35500);
  const report = { ...result, injections:routes.map(() => ({policy:true,bytes:4000})) };
  checkBudgets(report);
  for (const change of [{ adapters:7501 }, { site:46001 }, { defaultSite:43501 },
    { uiOnly:28501 }, { total:75001 }]) assert.throws(() => checkBudgets({...report,...change}));
  assert.throws(() => checkBudgets({ ...report, ui:{ options:{ bytes:27076 } } }));
  assert.throws(() => pathsFor(scripts, [routes[0],routes[0]], {}));
  assert.throws(() => pathsFor(scripts.filter(s => s.name !== 'receiver.js'),routes,{}));
});

for (const browserName of ['chrome','firefox']) {
  test(browserName + ' loads a reusable isolated receiver only after consent and keeps credentials out of MAIN', async t => {
    const origin = 'https://notes.example';
    const window = new EventTarget();
    const reports = [], injections = [];
    const runtime = { onMessage: { addListener() {}, removeListener() {} },
      sendMessage: async message => { reports.push(message); return true; } };
    const isolated = { window, top:window, location:{origin}, crypto, browser:{runtime} };
    const source = readFileSync('.output/'+browserName+'-mv3/receiver.js','utf8');
    const settings = {};
    globalThis.browser = { storage: { local: {get:async () => settings}, session:{get:async () => ({})} },
      scripting:{executeScript:async request => {
        injections.push(request);
        if(request.world==='MAIN') {
          assert.deepEqual(request.files,['/journal.js']);
          assert.equal(request.args,undefined);
          return [{ result:crypto.randomUUID() }];
        }
        if(request.files) {
          assert.deepEqual(request.files,['/receiver.js']);
          runInNewContext(source,isolated);
          return [{}];
        }
        return [{result:runInNewContext('('+request.func+')',isolated)(...request.args)}];
      }} };
    t.after(() => {delete globalThis.browser;});
    assert.equal(await prepareSummary(1,origin),null);
    assert.equal(injections.length,0);
    settings[consent]=crypto.randomUUID();
    const events = await Promise.all([prepareSummary(1,origin),prepareSummary(1,origin)]);
    assert.equal(new Set(events).size,2);
    assert.equal(injections.length,6);
    for(const event of events) {
      assert.ok(event);
      const keys = injections.find(i=>i.args?.[2]===event).args[3];
      const totals = Object.fromEntries(keys.map(k=>[k,0]));
      window.dispatchEvent(new CustomEvent(event,{ detail:'C'+JSON.stringify({
        ...totals, segment:0, sequence:1, date:'2026-12-18'
      }) }));
      window.dispatchEvent(new CustomEvent(event,{detail:'X'}));
    }
    assert.equal(reports.length,2);
    assert.notEqual(reports[0].id,reports[1].id);
    for(const report of reports) assert.equal(report.token,settings[consent]+'//');
    isolated.location.origin='https://other.example';
    assert.equal(await prepareSummary(1,origin),null);
  });
}

test('mixed Chrome package budgets keep per-site adapters bounded',()=>{
  const policies=['https://chatgpt.com','https://gemini.google.com'].map(origin=>({origin,bytes:7000,withHistory:49000}));
  const report={policies,site:49000,defaultSite:45200,adapters:14000,total:85000,uiOnly:29200,
    ui:{options:{bytes:27740}},injections:policies.map(p=>({...p,policy:true}))};
  checkBudgets(report);
  for(const patch of [{site:49001},{defaultSite:45201},{adapters:14501},{total:85001},{uiOnly:29201},
    {policies:[policies[0],{...policies[1],bytes:7501}]},
    {policies:[policies[0],{...policies[1],origin:'https://other.example'}]}])
    assert.throws(()=>checkBudgets({...report,...patch}));
});

test('DSH popup has its own bounded module and cannot expand the shared script budget',()=>{
  const report={policies:[],site:40000,defaultSite:39000,adapters:0,total:74000,dsh:6000,uiOnly:28000,
    ui:{popup:{bytes:23000,files:['chunks/dsh-web.js']}},injections:[]};
  checkBudgets(report);
  assert.throws(()=>checkBudgets({...report,total:74001}));
  assert.throws(()=>checkBudgets({...report,dsh:6001}));
  assert.throws(()=>checkBudgets({...report,ui:{popup:{bytes:23000,files:[]}}}));
});

test('DSH consent cannot borrow from core or transfer unused bytes across modules',()=>{
  const files=[{name:'chunks/dsh-worker-123.js',bytes:2100,worker:true},{name:'chunks/dsh-panel.js',bytes:1900,worker:false}];
  const base=scriptLimits([]), combined=scriptLimits([],files);
  assert.equal(combined.ui-base.ui,1900);
  assert.equal(combined.core-base.core,4000);
  assert.equal(combined.defaultSite-base.defaultSite,2100);
  assert.equal(combined.site-base.site,2100);
  for(const [i,bytes] of [[0,3501],[1,2601]])
    assert.throws(()=>scriptLimits([],files.map((s,j)=>j===i?{...s,bytes}:s)));
  assert.throws(()=>scriptLimits([],files.slice(1)));
  assert.throws(()=>scriptLimits([],files.map(s=>({...s,worker:!s.worker}))));
});
