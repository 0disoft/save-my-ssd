import assert from 'node:assert/strict';
import { resolve, relative } from 'node:path';
import { scriptGraph, worker, injectionSizes } from './worker.mjs';

const sum = rows => rows.reduce((n, row) => n + row.bytes, 0);

// The two history files belong to different worlds but are always loaded together.
// A policy group covers one origin. Count every group in the package, only one per page.
export function pathsFor(scripts, routes, pages) {
  const byName = new Map(scripts.map(s => [s.name, s]));
  const bytes = name => {
    const file = byName.get(name);
    assert.ok(file && file.bytes > 0 && !file.worker, 'Missing or shared injected asset: ' + name);
    return file.bytes;
  };
  const background = sum(scripts.filter(s => s.worker));
  const bootstrap = bytes('content-scripts/auto.js');
  const journal = bytes('journal.js'), receiver = bytes('receiver.js');
  const history = journal + receiver;
  const passive = background + bootstrap;
  const policies = routes.map(({ origin, path }) => {
    const size = bytes(path);
    return { origin, path, bytes: size, automatic: passive + size, withHistory: passive + size + history };
  });
  assert.equal(new Set(policies.map(p => p.path)).size, policies.length, 'Duplicate policy path');
  assert.equal(new Set(policies.map(p => p.origin)).size, policies.length, 'Duplicate site group');
  const adapters = sum(policies);
  const defaultSite = Math.max(passive, ...policies.map(p => p.automatic));
  const total = sum(scripts);
  const dsh = byName.has('chunks/dsh-web.js') ? bytes('chunks/dsh-web.js') : 0;
  const uiOnly = total - passive - history - adapters - dsh;
  const ui = Object.fromEntries(Object.entries(pages).map(([page, names]) => {
    const files = [...new Set(names)].map(name => {
      const script = byName.get(name);
      assert.ok(script && name.startsWith('chunks/'), 'Invalid UI dependency: ' + name);
      return script;
    });
    return [page, { bytes: sum(files), exclusive: sum(files.filter(f => !f.worker)), files: names }];
  }));
  return { total, dsh, background, bootstrap, passive, journal, receiver, history, defaultSite,
    site: defaultSite + history, adapters, policies, uiOnly, ui };
}

export async function footprint(engine, groups, files) {
  const dir = '.output/' + engine + '-mv3';
  const relativeNames = graph => graph.modules.map(path => relative(dir, path).replaceAll('\\', '/'));
  const modules = new Set(relativeNames(await worker(engine)));
  const scripts = Object.entries(files).filter(([path]) => path.endsWith('.js'))
    .map(([name, data]) => ({ name, bytes: data.length, worker: modules.has(name) }))
    .sort((a,b) => b.bytes - a.bytes);
  const read = name => Buffer.from(files[name]).toString('utf8');
  const pages = {};
  for (const page of ['popup', 'options']) {
    const refs = [...read(page + '.html').matchAll(/(?:src|href)="\/(chunks\/[\w-]+\.js)"/g)].map(m => m[1]);
    assert.ok(refs.length, 'Missing ' + page + ' entry');
    const entries = [...read(page + '.html').matchAll(/<script\b[^>]*\bsrc="\/(chunks\/[\w-]+\.js)"/g)];
    assert.ok(entries.length, 'Missing script for ' + page);
    const graphs = await Promise.all(entries.map(match => scriptGraph(resolve(dir, match[1]))));
    pages[page] = [...new Set([...refs, ...graphs.flatMap(relativeNames)])];
  }
  const routes = groups.flatMap((g,i) => g.browser === engine ? [{ origin:g.origin, path:'policies/'+i+'.js' }] : []);
  const injections = scripts.flatMap(({name}) => {
    const code = read(name);
    if (name !== 'chunks/dsh-panel.js') return injectionSizes(name,code);
    // Resolve the panel's injected function from the preceding standalone script.
    const binding = 'const dshControl=globalThis.__smsDshInit;';
    const controller = read('chunks/dsh-web.js').match(/^\(\(\)=>\{(function dshControl[\s\S]+?\})\s*globalThis\.__smsDshInit=dshControl;/);
    assert.ok(controller && code.startsWith(binding));
    return injectionSizes(name,controller[1] + '\n' + code.slice(binding.length));
  });
  return { ...pathsFor(scripts, routes, pages), injections, scripts };
}

// The mixed Chrome worker carries both IDB throttling and Web Storage debounce.
// Only one origin adapter is injected per tab.
// The address-consent panel and its worker are separately bundled. Charge
// only their actual bytes. Unused headroom cannot subsidize other code.
export function scriptLimits(origins, scripts = []) {
  const workers = scripts.filter(s => /^chunks\/dsh-worker-[\w-]+\.js$/.test(s.name));
  const panels = scripts.filter(s => s.name === 'chunks/dsh-panel.js');
  assert.equal(workers.length,panels.length);
  assert.ok(workers.length <= 1 && workers.every(s=>s.worker) && panels.every(s=>!s.worker));
  const workerBytes = sum(workers), panelBytes = sum(panels);
  assert.ok(workerBytes <= 3500 && panelBytes <= 2600, 'DSH consent module exceeds its budget');
  const mixed = origins.length === 2 && origins.includes('https://chatgpt.com') &&
    origins.includes('https://gemini.google.com');
  const base = mixed
    ? { adapters: 14500, core: 71000, site: 49000, defaultSite: 45200, ui: 29200 }
    : { adapters: 7500, core: 68000, site: 46000, defaultSite: 43500, ui: 28500 };
  return {...base,core:base.core+workerBytes+panelBytes,site:base.site+workerBytes,
    defaultSite:base.defaultSite+workerBytes,ui:base.ui+panelBytes};
}

export function checkBudgets(report) {
  const limits = scriptLimits(report.policies.map(p => p.origin),report.scripts);
  const { total, adapters, policies, site, defaultSite, uiOnly, injections } = report;
  assert.equal(injections.filter(i => i.policy).length, policies.length);
  assert.ok(adapters <= limits.adapters);
  const dsh = report.dsh ?? 0;
  assert.ok(dsh >= 0 && dsh <= 6000);
  if (dsh) assert.ok(report.ui.popup.files.includes('chunks/dsh-web.js'));
  assert.ok(total - adapters - dsh <= limits.core);
  assert.ok(site <= limits.site);
  assert.ok(defaultSite <= limits.defaultSite);
  assert.ok(uiOnly <= limits.ui);
  assert.ok(injections.every(i => i.bytes <= 15000));
  for (const page of Object.values(report.ui)) assert.ok(page.bytes <= scriptLimits(report.policies.map(p=>p.origin)).ui * 0.95, 'UI entry exceeds 95% of its budget');
  for (const route of policies) {
    assert.ok(route.bytes <= 7500 && route.withHistory <= limits.site, route.origin);
  }
}
