import { runInNewContext } from 'node:vm';
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { available, blockKey, grant, policies, policyFor } from '../core/registry.ts';
import { draftPolicy as p, signatures, matchDraft } from '../adapters/chatgpt.ts';
import { observePage, stagePolicy } from '../.generated/observer.js';
import { worker } from '../scripts/worker.mjs';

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
    assert.equal(item, p, 'register a reviewed packaged runtime before enabling a policy');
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
  assert.equal((await worker('chrome')).source.split(signatures[0].assetBase).length, 2);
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
  assert.equal(load(grant(p)).enable, false);
  expire();
  assert.equal(window['test-key'], undefined);
  location.hostname = 'example.org';
  stage();
  assert.equal(window['test-key'], undefined);
});
