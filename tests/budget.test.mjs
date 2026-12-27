import {scriptLimits} from '../scripts/footprint.mjs';
import {packageGroups} from '../scripts/preview-catalog.mjs';
import { repeatedOverruns } from '../benchmarks/cost.mjs';
import { worker, injectionSizes } from '../scripts/worker.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile, readdir, stat } from 'node:fs/promises';
import { join } from 'node:path';
import { control, observe } from '../core/observer.ts';

test('no production dependencies and no unreviewed tooling', async () => {
  const pkg = JSON.parse(await readFile('package.json', 'utf8'));
  const lock = JSON.parse(await readFile('package-lock.json', 'utf8'));
  assert.deepEqual(pkg.dependencies ?? {}, {});
  assert.deepEqual(Object.keys(pkg.devDependencies).sort(), ['@types/node', 'fflate', 'htmlparser2', 'playwright', 'rolldown', 'typescript', 'wxt']);
  assert.deepEqual(lock.packages[''].devDependencies, pkg.devDependencies);
});

for (const browser of ['chrome', 'firefox']) {
  test(browser + ' raw script budgets', async t => {
    const dir = '.output/' + browser + '-mv3';
    const scripts = (await readdir(dir, { recursive: true })).filter(p => p.endsWith('.js'));
    let total = 0;
    for (const script of scripts) total += (await stat(join(dir, script))).size;
    const graph = await worker(browser);
    const background = graph.bytes;
    const bootstrap = (await stat(join(dir, 'content-scripts/auto.js'))).size;
    const groups=packageGroups();
    const consentFiles=await Promise.all(scripts.filter(p=>p.includes('dsh-worker-')||p.endsWith('dsh-panel.js')).map(async p=>({
      name:p.replaceAll('\\','/'),bytes:(await stat(join(dir,p))).size,
      worker:graph.modules.some(f=>f.replaceAll('\\','/').endsWith('/'+p.replaceAll('\\','/')))
    })));
    assert.equal(consentFiles.length,2);
    const limits=scriptLimits(groups.filter(g=>g.browser===browser).map(g=>g.origin),consentFiles);
    const paths=groups.flatMap((g,i)=>g.browser===browser?['policies/'+i+'.js']:[]);
    const sizes=await Promise.all(paths.map(async p=>(await stat(join(dir,p))).size));
    const journal=(await stat(join(dir,'journal.js'))).size;
    const receiver=(await stat(join(dir,'receiver.js'))).size;
    const defaultSite=background+bootstrap+Math.max(0,...sizes);
    const site=defaultSite+journal+receiver;
    const dsh=(await stat(join(dir,'chunks/dsh-web.js'))).size;
    assert.ok(dsh > 0 && dsh <= 6000);
    const uiOnly=total-dsh-journal-receiver-background-bootstrap-sizes.reduce((a,b)=>a+b,0);
    const command = Buffer.byteLength(control.toString());
    t.diagnostic(JSON.stringify({ background, bootstrap, uiOnly, defaultSite, journal, receiver, site, total, command, observer: Buffer.byteLength(observe.toString()) }));
    const injections = injectionSizes('background.js',await readFile(join(dir,'background.js'),'utf8'));
    for(const path of paths) injections.push(...injectionSizes(path,await readFile(join(dir,path),'utf8')));
    const policies = injections.filter(i=>i.policy);
    const adapters = policies.reduce((n,i)=>n+i.bytes,0);
    t.diagnostic(JSON.stringify({core:total-adapters,adapters,injections}));
    // Account separately for the isolated policy, never deduct it from the loaded worker.
    assert.equal(policies.length,paths.length);
    assert.ok(policies.every(p => p.bytes <= 7500));
    assert.ok(adapters <= limits.adapters);
    assert.ok(total-adapters-dsh <= limits.core);
    assert.ok(site <= limits.site);
    assert.ok(defaultSite <= limits.defaultSite);
    assert.ok(uiOnly <= limits.ui);
    assert.ok(injections.every(i=>i.bytes<=15_000));
    assert.ok(command <= 512);
  });
}

test('CPU gate requires repeated overruns of the same measured mode', () => {
  const sample = (light, detailed) => ({ modes: { light: { rendererCpu: { withinTarget: light } },
    detailed: { rendererCpu: { withinTarget: detailed } } } });
  const light = sample(false, true), detailed = sample(true, false);
  assert.deepEqual(repeatedOverruns([light, detailed]), []);
  assert.deepEqual(repeatedOverruns([light, light, sample(false, false)]), ['light']);
  assert.deepEqual(repeatedOverruns([{ modes: { light: {}, detailed: {} } }]), []);
});

for (const dir of ['popup', 'options']) {
  test(dir + ' static labels exist in both languages and have unique keys', async () => {
    const root = 'entrypoints/' + dir + '/';
    const html = await readFile(root + 'index.html', 'utf8');
    const labels = [...html.matchAll(/id="text-([^"]+)" data-ko="[^"]+" data-en="[^"]*"/g)].map(m => m[1]);
    assert.equal(new Set(labels).size, labels.length);
    for (const file of (await readdir(root)).filter(f => f.endsWith('.ts'))) {
      const source = await readFile(root + file, 'utf8');
      for (const [, key] of source.matchAll(/labelText\('([^']+)'\)/g)) assert.ok(labels.includes(key), key);
    }
  });
}

test('documented automatic draft support matches the packaged routes', async () => {
  const readme = await readFile('README.md','utf8');
  const groups = packageGroups();
  for (const browser of ['Chrome','Firefox']) {
    const modes = ['https://chatgpt.com','https://gemini.google.com'].map(origin => {
      const group = groups.find(g => g.origin === origin && g.browser === browser.toLowerCase());
      if (!group) return '진단 전용';
      assert.ok(group.items.every(i => i.policy.scope === 'new-chat' && i.signatures.length));
      return group.items.some(i => i.policy.experimental) ? '실험' : '정식';
    });
    assert.ok(readme.includes('| ' + browser + ' | ' + modes.join(' | ') + ' | 진단 전용 |'));
  }
});
