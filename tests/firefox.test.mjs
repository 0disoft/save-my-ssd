import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { readFile, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { randomUUID } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import { firefox } from 'playwright';

const rounds = Number(process.env.SMS_NAVIGATIONS || 4);

// WebDriver BiDi installs the packaged extension in a disposable Firefox profile.
test('Firefox MV3 installs and runs automatic monitoring on loopback', { timeout: 45000 + rounds * 4000 }, async t => {
  const profile = await mkdtemp(join(tmpdir(), 'sms-ff-'));
  const uuid = randomUUID();
  const id = 'save-my-ssd@save-my-ssd.local';
  const server = createServer((req, res) => res.end('<html>fixture</html>'));
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const origin = 'http://127.0.0.1:' + server.address().port;
  const prefs = {
    'extensions.webextensions.uuids': JSON.stringify({ [id]: uuid }),
    'extensions.webextOptionalPermissionPrompts': false,
    'browser.shell.checkDefaultBrowser': false,
    'browser.startup.page': 0,
    'browser.startup.homepage_override.mstone': 'ignore',
  };
  await writeFile(join(profile, 'user.js'), Object.entries(prefs).map(([k,v]) =>
    'user_pref(' + JSON.stringify(k) + ', ' + JSON.stringify(v) + ');').join('\n'));
  const proc = spawn(process.env.FIREFOX_BIN || firefox.executablePath(),
    ['-headless', '-no-remote', '-profile', profile, '--remote-debugging-port', '0', 'about:blank'],
    { windowsHide: true, env: { ...process.env, MOZ_REMOTE_ALLOW_SYSTEM_ACCESS: '1' } });
  let socket;
  t.after(async () => {
    server.close();
    socket?.close();
    if (proc.exitCode === null && !proc.signalCode) {
      const done = once(proc, 'exit');
      proc.kill();
      await done;
    }
    await rm(profile, { recursive: true, force: true, maxRetries: 5 });
  });
  const endpoint = await new Promise((accept, reject) => {
    let log = '';
    const timer = setTimeout(() => reject(Error(log.slice(-500) || 'BiDi unavailable')), 15000);
    for (const stream of [proc.stderr, proc.stdout]) stream.on('data', chunk => {
      log = (log + chunk).slice(-2000);
      const match = log.match(/ws:\/\/[^\s/]+:\d+/);
      if (match) { clearTimeout(timer); accept(match[0]); }
    });
  });
  socket = new WebSocket(endpoint + '/session');
  await once(socket, 'open');
  let seq = 0;
  async function send(method, params = {}) {
    socket.send(JSON.stringify({ id: ++seq, method, params }));
    for (;;) {
      const [event] = await once(socket, 'message', { signal: AbortSignal.timeout(8000) });
      const msg = JSON.parse(event.data);
      if (msg.id !== seq) continue;
      if (msg.error) throw Error(method + ': ' + msg.message);
      return msg.result;
    }
  }
  const session = await send('session.new', { capabilities: {} });
  t.diagnostic('Firefox ' + session.capabilities.browserVersion);
  const { version } = JSON.parse(await readFile('package.json', 'utf8'));
  const addon = await send('webExtension.install', { extensionData: {
    type: 'path', path: resolve('.output/save-my-ssd-' + version + '-firefox.zip'),
  } });
  assert.equal(addon.extension, id);
  const navigate = (context, url) => send('browsingContext.navigate', { context, url, wait: 'complete' });
  async function evaluate(context, expression) {
    const result = await send('script.evaluate', { target: { context }, expression, awaitPromise: true, userActivation: true });
    if (result.exceptionDetails) throw Error(result.exceptionDetails.text);
    return result.result.value;
  }
  const page = (await send('browsingContext.getTree')).contexts[0].context;
  const options = 'moz-extension://' + uuid + '/options.html';
  await navigate(page, options);
  const run = expr => evaluate(page, expr);
  assert.equal(await run('browser.runtime.id'), id);
  const setMode = mode => run('browser.runtime.sendMessage(' + JSON.stringify({ type: 'set-mode', origin, mode }) + ')');
  assert.equal(await setMode('diagnose'), false);
  await run('window.onclick = () => { window.granted = browser.permissions.request({origins:["http://127.0.0.1/*"]}); }; void 0');
  await send('input.performActions', { context: page, actions: [{ type: 'pointer', id: 'mouse',
    actions: [{ type: 'pointerMove', x: 8, y: 8 }, { type: 'pointerDown', button: 0 }, { type: 'pointerUp', button: 0 }] }] });
  assert.equal(await run('window.granted'), true);
  assert.equal(await setMode('diagnose'), true);
  assert.equal(await run('browser.runtime.sendMessage({type:"history",action:"enable"})'), true);

  await navigate(page, origin);
  const active = 'typeof window[Symbol.for("save-my-ssd.observer.v6")] === "function"';
  for (let i = 0; i < 50 && !await evaluate(page, active); i++) await delay(50);
  assert.equal(await evaluate(page, active), true);
  assert.equal(await evaluate(page, 'localStorage.setItem("test","abc"); window[Symbol.for("save-my-ssd.observer.v6")](true).localStorage.sets'), 1);
  for (let i = 0; i < rounds; i++) {
    if (i % 2) await send('browsingContext.reload', { context: page, wait: 'complete' });
    else await navigate(page, origin + '/doc-' + i);
    for (let n = 0; n < 80 && !await run(active); n++) await delay(25);
    assert.equal(await run(active), true);
    await run('localStorage.setItem("test","abc")');
  }
  await navigate(page, options);
  await run('browser.tabs.create({url:"' + origin + '/close"}).then(tab => tab.id)');
  const child = (await send('browsingContext.getTree')).contexts.find(c => c.context !== page).context;
  for (let i = 0; i < 80 && !await evaluate(child, active); i++) await delay(25);
  assert.equal(await evaluate(child, active), true);
  await evaluate(child, 'localStorage.setItem("test","abc")');
  await send('browsingContext.close', { context: child, promptUnload: true });
  const expected = rounds + 2;
  assert.equal(await setMode('off'), true);
  const calls = 'browser.storage.local.get(null).then(data => Object.entries(data).find(([k]) => k.startsWith("daily:"))?.[1].calls)';
  for (let i = 0; i < 30 && (await run(calls)) !== expected; i++) await delay(50);
  const row = await run('browser.storage.local.get(null).then(d => JSON.stringify(Object.entries(d).find(([k]) => k.startsWith("daily:"))?.[1]))');
  const daily = JSON.parse(row);
  t.diagnostic(JSON.stringify({ rounds, sessions: daily.sessions, calls: daily.calls, unfinished: Object.keys(daily.open).length }));
  assert.equal(daily.sessions, expected);
  assert.equal(daily.calls, expected);
  assert.equal(daily.detail.localStorage, expected);
  assert.equal(daily.detail.lightSessions, expected);
  assert.equal(await run('browser.runtime.sendMessage({type:"host-history",host:"127.0.0.1",action:"exclude"})'), true);
  assert.equal(await run(calls), undefined);
  assert.equal(await run('browser.permissions.contains({origins:["http://127.0.0.1/*"]})'), false);
  await navigate(page, origin + '/off');
  assert.equal(await evaluate(page, active), false);
  await send('session.end');
});
