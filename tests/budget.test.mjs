import { repeatedOverruns } from '../benchmarks/cost.mjs';
import { worker } from '../scripts/worker.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile, readdir, stat } from 'node:fs/promises';
import { join } from 'node:path';
import { control, observe } from '../core/observer.ts';

test('no production dependencies and no unreviewed tooling', async () => {
  const pkg = JSON.parse(await readFile('package.json', 'utf8'));
  const lock = JSON.parse(await readFile('package-lock.json', 'utf8'));
  assert.deepEqual(pkg.dependencies ?? {}, {});
  assert.deepEqual(Object.keys(pkg.devDependencies).sort(), ['@types/node', 'fflate', 'playwright', 'rolldown', 'typescript', 'wxt']);
  assert.deepEqual(lock.packages[''].devDependencies, pkg.devDependencies);
});

for (const browser of ['chrome', 'firefox']) {
  test(browser + ' raw script budgets', async t => {
    const dir = '.output/' + browser + '-mv3';
    const scripts = (await readdir(dir, { recursive: true })).filter(p => p.endsWith('.js'));
    let total = 0;
    for (const script of scripts) total += (await stat(join(dir, script))).size;
    const background = (await worker(browser)).bytes;
    const bootstrap = (await stat(join(dir, 'content-scripts/auto.js'))).size;
    const site = background + bootstrap;
    const uiOnly = total - site;
    const command = Buffer.byteLength(control.toString());
    t.diagnostic(JSON.stringify({ background, bootstrap, uiOnly, site, total, command, observer: Buffer.byteLength(observe.toString()) }));
    assert.ok(site <= 50_000);
    // v1.9 consumes 1,250 B of the remaining Chrome reserve for simulation and validation.
    assert.ok(total <= 75_000 - (browser === 'chrome' ? 250 : 3_750));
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
