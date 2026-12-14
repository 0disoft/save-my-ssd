import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { auditManifest } from '../scripts/manifest.mjs';
import { pkg } from '../scripts/sources.mjs';
import { draftPolicy } from '../adapters/chatgpt.ts';
import { grant } from '../core/registry.ts';
const approvedMode = grant(draftPolicy);
import { savedMode, approvals } from '../core/policies.ts';
import { webSite } from '../adapters/generic.ts';

test('package review rejects changes to access, injection and data declarations', () => {
  for (const engine of ['chrome', 'firefox']) {
    const m = JSON.parse(readFileSync('.output/' + engine + '-mv3/manifest.json', 'utf8'));
    const check = patch => auditManifest({ ...m, ...patch }, engine, pkg.version);
    check({});
    for (const patch of [{ permissions: [...m.permissions, 'tabs'] }, { host_permissions: ['<all_urls>'] },
      { optional_host_permissions: ['<all_urls>'] }, { content_scripts: [] }, { version: '0.1.0' },
      { browser_specific_settings: {} }]) assert.throws(() => check(patch));
  }
});

test('only an explicit grant for the current reviewed policy enables timing', () => {
  const site = webSite(draftPolicy.url);
  assert.ok(readFileSync(draftPolicy.evidence, 'utf8').includes(draftPolicy.reviewed));
  const setting = { monitoring: 'detailed', grants: [approvedMode] };
  assert.deepEqual(approvals(site, setting, 'chrome'), [approvedMode]);
  for (const old of ['optimize', 'optimize@draft-pilot/2', 'optimize@unknown/1']) {
    assert.equal(savedMode(site, old), 'detailed');
    assert.deepEqual(approvals(site, old, 'chrome'), []);
  }
  assert.deepEqual(approvals(site, setting, 'firefox'), []);
  assert.deepEqual(approvals(webSite('https://example.org'), setting, 'chrome'), []);
});
