import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { readFile, mkdtemp, rm, writeFile, mkdir, copyFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { randomUUID } from 'node:crypto';
import { firefox } from 'playwright';

export async function openFirefox(t, installed = true, previous, executable = process.env.FIREFOX_BIN || firefox.executablePath(), signed, probe) {
  const profile = signed?.profile ?? await mkdtemp(join(tmpdir(), 'sms-ff-'));
  const uuid = signed?.uuid ?? randomUUID();
  const id = 'save-my-ssd@save-my-ssd.local';
  const server = createServer((req, res) => res.end('<html>fixture</html>'));
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const origin = 'http://127.0.0.1:' + server.address().port;
  if (signed) {
    await mkdir(join(profile,'extensions'),{recursive:true});
    await copyFile(signed.file,join(profile,'extensions',id+'.xpi'));
  }
  const prefs = {
    ...(signed ? {'extensions.autoDisableScopes':0,'extensions.startupScanScopes':15,
      'extensions.update.enabled':false} : {}),
    'extensions.webextensions.uuids': JSON.stringify({ [id]: uuid }),
    ...(!probe && {'extensions.webextOptionalPermissionPrompts': false}),
    'browser.shell.checkDefaultBrowser': false,
    'browser.startup.page': 0,
    'browser.startup.homepage_override.mstone': 'ignore',
  };
  await writeFile(join(profile, 'user.js'), Object.entries(prefs).map(([k,v]) =>
    'user_pref(' + JSON.stringify(k) + ', ' + JSON.stringify(v) + ');').join('\n'));
  const proc = spawn(executable,
    [...(probe?.interactive?[]:['-headless']), '-no-remote', '-profile', profile, '--remote-debugging-port', '0', 'about:blank'],
    { windowsHide: !probe?.interactive, env: { ...process.env, MOZ_REMOTE_ALLOW_SYSTEM_ACCESS: '1' } });
  let socket;
  t.after(async () => {
    server.close();
    if (proc.exitCode === null && !proc.signalCode) {
      const done = once(proc, 'exit');
      if (socket?.readyState===WebSocket.OPEN) {
        // Allow Gecko to release SQLite handles held by its child processes.
        socket.send(JSON.stringify({id:2147483647,method:'browser.close',params:{}}));
        await Promise.race([done,new Promise(resolve=>setTimeout(resolve,4000).unref())]);
      }
      if(proc.exitCode===null && !proc.signalCode) proc.kill();
      await done;
    }
    socket?.close();
    if(!signed)await rm(profile, { recursive: true, force: true, maxRetries: 14, retryDelay: 150 });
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
  const navigate = (context, url) => send("browsingContext.navigate", { context, url, wait: "complete" });
  async function evaluate(context, expression) {
    const result = await send('script.evaluate', { target: { context }, expression, awaitPromise: true, userActivation: true });
    if (result.exceptionDetails) throw Error(result.exceptionDetails.text);
    return result.result.value;
  }
  const page = (await send('browsingContext.getTree')).contexts[0].context;
  const base = { send, page, profile, evaluate, navigate, origin };
  if (!installed) return base;
  if(signed){
    let active=false;
    for(let i=0;i<100 && !active;i++){
      try {
        const data=JSON.parse(await readFile(join(profile,'extensions.json'),'utf8'));
        active=data.addons.some(a=>a.id===id && a.version===signed.version &&
          a.signedState>=2 && a.active && !a.userDisabled && !a.appDisabled && !a.temporarilyInstalled);
      } catch(e){if(e.code!=='ENOENT' && !(e instanceof SyntaxError))throw e}
      if(!active)await new Promise(r=>setTimeout(r,200));
    }
    assert.ok(active,'Signed XPI was not activated by Firefox');
  }else{
    const addon = await send('webExtension.install', { extensionData: {
      type: 'path', path: previous ?? resolve('.output/save-my-ssd-' + version + '-firefox.zip'),
    } });
    assert.equal(addon.extension, id);
  }
  const options = 'moz-extension://' + uuid + '/options.html';
  await navigate(page, options);
  const run = expr => evaluate(page, expr);
  assert.equal(await run('browser.runtime.id'), id);
  const setMode = mode => run('browser.runtime.sendMessage(' + JSON.stringify({ type: 'set-mode', origin, mode }) + ')');
  if(signed?.upgrade || probe)return {...base,options,setMode,run};
  assert.equal(await setMode('diagnose'), false);
  await run('window.onclick = () => { window.granted = browser.permissions.request({origins:["http://127.0.0.1/*"]}); }; void 0');
  await send('input.performActions', { context: page, actions: [{ type: 'pointer', id: 'mouse',
    actions: [{ type: 'pointerMove', x: 8, y: 8 }, { type: 'pointerDown', button: 0 }, { type: 'pointerUp', button: 0 }] }] });
  assert.equal(await run('window.granted'), true);
  return { ...base, options, setMode, run };
}
