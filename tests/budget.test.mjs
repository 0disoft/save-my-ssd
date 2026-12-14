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
    // The entire background bundle includes the observer, history listener and
    // registration code, so counting all of it gives a conservative upper bound.
    const site = (await stat(join(dir, 'background.js'))).size +
      (await stat(join(dir, 'content-scripts/auto.js'))).size;
    const command = Buffer.byteLength(control.toString());
    t.diagnostic(JSON.stringify({ site, total, command, observer: Buffer.byteLength(observe.toString()) }));
    assert.ok(site <= 50_000);
    assert.ok(total <= 75_000);
    assert.ok(command <= 512);
  });
}
