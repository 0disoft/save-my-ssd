import { available } from '../core/registry.ts';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { checkTab, inspectAPIs } from '../readiness.ts';
import { siteFor, sites } from '../sites.ts';
import { runInNewContext } from 'node:vm';

const tab = { id: 0, url: 'https://chatgpt.com/c/example' };
const active = async () => tab;
const all = { indexedDB: true, localStorage: true, sessionStorage: true };

for (const host of ['chatgpt.com','gemini.google.com','claude.ai','grok.com','chat.deepseek.com']) {
  test(host + ' is recognized with its declared policy', async () => {
    assert.equal(siteFor('https://' + host + ':443/some/path?q=test#hash'), host);
    assert.equal(available("https://" + host, "chrome")[0]?.id ?? null, host === 'chatgpt.com' ? 'draft-pilot' : null);
    for (const browser of ['chrome', 'firefox']) {
      const result = await checkTab(async () => ({ id: 0, url: 'https://' + host }), async (id, target) => {
        assert.equal(id, 0);
        assert.equal(target, host);
        return all;
      }, browser);
      assert.deepEqual(result, { state: 'ready', host, apis: all });
    }
  });
}

test('no injection for unavailable tabs, other origins or unsupported browsers', async () => {
  let attempts = 0;
  const inspect = async () => { attempts++; return all; };
  for (const missing of [undefined, {}, { id: 1 }, { url: tab.url }, { ...tab, id: -1 }]) {
    assert.equal((await checkTab(async () => missing, inspect, 'chrome')).state, 'unavailable');
  }
  for (const url of ['https://addons.mozilla.org/', 'https://chromewebstore.google.com/',
    'file:///test', 'about:config', 'chrome://extensions', 'bad url', 'https://grok.com@example.org/']) {
    assert.equal((await checkTab(async () => ({ id: 1, url }), inspect, 'firefox')).state, 'unsupported');
  }
  assert.equal((await checkTab(active, inspect, 'unknown')).state, 'unsupported');
  assert.equal(attempts, 0);
});

test('tab query failure, injection denial and missing frame are handled', async () => {
  const denied = async () => { throw Error('permission denied'); };
  assert.equal((await checkTab(denied, denied, 'chrome')).state, 'unavailable');
  for (const inspect of [denied, async () => undefined]) {
    assert.equal((await checkTab(active, inspect, 'firefox')).state, 'denied');
  }
});

test('drops stale results after navigation, tab switch, or closure', async () => {
  for (const next of [undefined, { ...tab, id: 1 }, { ...tab, url: tab.url + '/new' }]) {
    const queue = [tab, next];
    const result = await checkTab(async () => queue.shift(), async () => all, 'chrome');
    assert.deepEqual(result, { state: 'changed' });
  }
  assert.equal((await checkTab(active, async () => null, 'chrome')).state, 'changed');
});

test('serialized probe checks only API exposure, with independent access failures', async () => {
  const location = new URL(tab.url);
  const touched = [];
  const api = new Proxy({}, { get: (_, key) => { touched.push(key); } });
  const window = {
    indexedDB: api, get localStorage() { throw Error('disabled'); }, sessionStorage: api,
  };
  const probe = runInNewContext('(' + inspectAPIs.toString() + ')', { window, location });
  assert.equal(probe('grok.com'), null);
  const result = await checkTab(active, async (_, host) => probe(host), 'chrome');
  assert.equal(result.state, 'partial');
  assert.deepEqual({ ...result.apis }, { ...all, localStorage: false });
  assert.deepEqual(touched, []);
  delete window.indexedDB;
  delete window.sessionStorage;
  assert.equal((await checkTab(active, async (_, host) => probe(host), 'chrome')).state, 'blocked');
});
