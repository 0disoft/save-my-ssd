import { setupDraftFixture } from './draft-fixture.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { chromium } from 'playwright';
import { draftRule, supportsPilot } from '../adapters/chatgpt.ts';
import { observe } from '../core/observer.ts';
import { isSnapshot } from '../core/metrics.ts';

test('pilot is restricted to the reviewed Chromium new-chat route', () => {
  assert.ok(supportsPilot('https://chatgpt.com/', 'chrome'));
  assert.equal(supportsPilot('https://chatgpt.com/', 'firefox'), false);
  for (const url of ['http://chatgpt.com/', 'https://chatgpt.com/c/id', 'https://chatgpt.com/?temporary-chat=true',
    'https://chatgpt.com/#settings', 'https://claude.ai/', 'https://chatgpt.com.example.org/']) {
    assert.equal(supportsPilot(url, 'chrome'), false);
  }
});

test('ChatGPT scheduler preserves cancellation, immediate flush and fallback', async t => {
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage();
  await setupDraftFixture(page);
  const command = action => page.evaluate('(' + observe.toString() + ')("chatgpt.com","' +
    action + '",' + JSON.stringify(draftRule) + ')');
  assert.equal((await command('start')).pilot.state, 'waiting');
  await page.locator('div').focus();
  await page.keyboard.insertText('a');
  await page.waitForFunction(() => saves.length === 1);
  assert.equal((await command('read')).pilot.adjusted, 0);
  await page.evaluate(() => write());
  await page.keyboard.insertText('b');
  const active = await command('read');
  assert.ok(isSnapshot(active));
  assert.equal(active.pilot.adjusted, 1);
  await page.evaluate(() => clearTimeout(window.timer));
  await page.keyboard.insertText('c');
  await page.evaluate(() => window.dispatchEvent(new Event('blur')));
  assert.deepEqual(await page.evaluate(() => saves), ['a', 'abc']);
  await page.keyboard.insertText('d');
  assert.equal((await command('stop')).pilot.adjusted, 3);
  assert.ok(await page.evaluate(() => original[0] === setTimeout && original[1] === clearTimeout));
  assert.deepEqual(await page.evaluate(() => saves), ['a', 'abc', 'abcd']);

  for (const mode of ['unknown', 'abort']) {
    await command('start');
    await page.evaluate(m => write(m), mode);
    assert.equal((await command('read')).pilot.state, 'paused');
    assert.ok(await page.evaluate(() => original[0] === setTimeout));
    await command('stop');
  }
  await command('start');
  await page.evaluate(() => write());
  await page.keyboard.insertText('e');
  await page.waitForFunction(() => saves.length >= 4);
  assert.deepEqual(await page.evaluate(() => saves), ['a', 'abc', 'abcd', 'abcde']);
  await page.evaluate(() => history.pushState(null, '', '/c/other'));
  assert.equal((await command('read')).pilot.state, 'paused');
  await command('stop');
});

for (const [kind, patch] of [
  ['callback', { callback: 'changed' }],
  ['assets', { scheduler: 'unknown', draft: 'unknown' }],
]) test('changed draft ' + kind + ' keeps the original timer and disables adjustment', async t => {
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage();
  await setupDraftFixture(page);
  const changed = { ...draftRule, ...patch };
  const command = action => page.evaluate('(' + observe.toString() + ')("chatgpt.com","' +
    action + '",' + JSON.stringify(changed) + ')');
  await command('start');
  await page.evaluate(() => write());
  await page.locator('div').focus();
  await page.keyboard.insertText('kept');
  assert.deepEqual((await command('read')).pilot, { state: 'paused', adjusted: 0, writes: 1,
    reason: 'scheduler', pending: 0 });
  await page.waitForFunction(() => saves.length === 1);
  assert.deepEqual(await page.evaluate(() => saves), ['kept']);
  await command('stop');
});
