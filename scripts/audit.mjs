import { footprint, checkBudgets } from './footprint.mjs';
import {auditRules} from './rule-audit.mjs';
import { bindings } from '../core/catalog.ts';
import { packageGroups } from './preview-catalog.mjs';
import { relative } from 'node:path';
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync, globSync } from 'node:fs';
import { unzipSync } from 'fflate';
import { labels } from './labels.mjs';
import { auditManifest } from './manifest.mjs';
import { base, hash, pkg, sources } from './sources.mjs';

import { approvedRoutes, matchApproved, rebuild } from './candidate-build.mjs';
for (const browser of ['chrome','firefox']) {
  const approved=approvedRoutes(browser);
  if (approved.length) matchApproved(approved,readFileSync('.output/'+base+'-'+browser+'.zip'),rebuild(undefined,browser));
}

const sums = [], sizes = {};
const groups = packageGroups();
function archive(kind, expected) {
  const name = base + '-' + kind + '.zip';
  const bytes = readFileSync('.output/' + name);
  const seen = new Set();
  const files = unzipSync(bytes, { filter: file => {
    assert.ok(!seen.has(file.name), 'Duplicate ' + file.name);
    seen.add(file.name);
    return true;
  } });
  assert.deepEqual(Object.keys(files).sort(), expected.map(([path]) => path).sort());
  for (const [path, contents] of expected) assert.equal(hash(files[path]), hash(contents), path);
  sums.push(hash(bytes) + '  ' + name);
  return files;
}

for (const engine of ['chrome', 'firefox']) {
  const cwd = '.output/' + engine + '-mv3';
  const expected = globSync('**/*', { cwd, withFileTypes: true }).filter(e => e.isFile())
    .map(e => [e.parentPath, e.name]).map(([dir, name]) => {
      const path = dir + '/' + name;
      return [relative(cwd, path).replaceAll('\\', '/'), readFileSync(path)];
    });
  const files = archive(engine, expected);
  const report = await footprint(engine, groups, files);
  checkBudgets(report);
  const { scripts } = report;
  const stages = report.policies.map(p => p.path);
  const zip = readFileSync('.output/'+base+'-'+engine+'.zip').length;
  sizes[engine] = { ...report, zip };
  const read = name => Buffer.from(files[name]).toString('utf8');
  for (const {name} of scripts) {
    assert.ok(!read(name).includes('save-my-ssd.review.owner'), 'Review owner in ' + name);
  }
  const included = groups.filter(g => g.browser === engine).flatMap(g => g.items);
  auditRules(files,included);
  const markers = items => new Set(items.flatMap(({ policy, signatures }) =>
    [policy.evidence, ...signatures.map(s => s.assetBase)].filter(Boolean)));
  const allowed = markers(included);
  for (const marker of markers(bindings)) {
    for (const { name } of scripts) {
      if (!allowed.has(marker) || name === 'content-scripts/auto.js')
        assert.ok(!read(name).includes(marker), engine + ' unexpected policy in ' + name);
      if (!included.some(i => i.policy.scope === 'conversation')) assert.ok(!read(name).includes('c/:id'), 'Review template in ' + name);
    }
  }
  const manifest = JSON.parse(read('manifest.json'));
  auditManifest(manifest, engine, pkg.version);
  const required = new Set([...stages,'journal.js','receiver.js','manifest.json', 'background.js', 'content-scripts/auto.js', 'popup.html', 'options.html']);
  for (const file of ['LICENSE', 'NOTICE.txt']) {
    const path = file === 'LICENSE' ? 'LICENSE.txt' : file;
    required.add(path);
    assert.equal(read(path),readFileSync(file,'utf8'),engine + ' ' + path);
  }
  for (const [size, path] of Object.entries(manifest.icons)) {
    const image = Buffer.from(files[path]);
    assert.equal(image.readUInt32BE(0), 0x89504e47);
    assert.equal(image.readUInt32BE(16), Number(size));
    assert.equal(image.readUInt32BE(20), Number(size));
    required.add(path);
  }
  for (const html of ['popup.html', 'options.html']) {
    const markup = read(html);
    assert.deepEqual(labels(markup),labels(readFileSync('entrypoints/'+html.split('.')[0]+'/index.html','utf8')));
    // Only the two in-page options links may reference a section instead of a file.
    const resources = html === 'options.html' ? markup.replace(/<a href="#(activity|settings)"/g, (_, id) => {
      assert.ok(markup.includes('<section id="' + id + '"'));
      return '<a';
    }) : markup;
    const refs = [...resources.matchAll(/(?:src|href)="([^"]+)"/g)].map(m => m[1]);
    assert.ok(refs.some(r => r.endsWith('.js')) && refs.some(r => r.endsWith('.css')));
    for (const ref of refs) {
      assert.match(ref, /^\/(chunks\/[\w-]+\.js|assets\/[\w-]+\.css)$/);
      required.add(ref.slice(1));
    }
  }
  const dshWorker=scripts.filter(s=>s.worker && /^chunks\/dsh-worker-[\w-]+\.js$/.test(s.name));
  assert.equal(dshWorker.length,1);
  required.add(dshWorker[0].name);
  assert.ok(report.ui.popup.files.includes('chunks/dsh-panel.js'));
  assert.ok(!report.ui.options.files.includes('chunks/dsh-panel.js'));
  assert.deepEqual(new Set(Object.keys(files)), required);
  for (const path of required) {
    if (path.endsWith('.js')) assert.doesNotMatch(read(path),
      /\b(?:fetch|XMLHttpRequest|WebSocket|EventSource|sendBeacon|eval|importScripts)\s*\(/, path);
  }
}
const src = archive('sources', sources());
for (const name of ['package-lock.json', 'scripts/verify.mjs', 'tests/firefox.test.mjs', 'benchmarks/update.mjs',
  'optimizers/scheduler.ts', 'adapters/firefox-runtime.ts', 'benchmarks/firefox-v1.16.md', 'PRIVACY.md', 'RELEASE.md', 'CHANGELOG.md']) {
  assert.ok(src[name]?.length, name);
}
writeFileSync('.output/' + base + '-sizes.json', JSON.stringify(sizes, null, 2) + '\n');
writeFileSync('.output/' + base + '-sha256.txt', sums.join('\n') + '\n');
console.log(sums.join('\n'));
