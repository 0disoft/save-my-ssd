// Requires the locally verified prior release. Never touch an existing profile.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { resolve, dirname, join } from 'node:path';
import { chromium } from 'playwright';
import { unzipSync } from 'fflate';
import { openFirefox } from '../tests/firefox.mjs';
import { base, hash, pkg } from '../scripts/sources.mjs';

const previousVersion = process.env.SMS_PRIOR ?? '1.52.1';
assert.ok(['1.22.0','1.31.0','1.32.0','1.41.0','1.42.0','1.51.0','1.52.1','1.60.0'].includes(previousVersion));
const prior = 'save-my-ssd-'+previousVersion;
async function previous(engine) {
  const folder = ['1.31.0','1.41.0','1.51.0','1.60.0'].includes(previousVersion) ? resolve('.output') : resolve('.output/verified',prior);
  const name = prior + '-' + engine + '.zip';
  const path = join(folder,name);
  const sums = await readFile(join(folder,prior + '-sha256.txt'),'utf8');
  assert.ok(sums.split(/\r?\n/).includes(hash(await readFile(path)) + '  ' + name));
  return path;
}

test('Firefox temporary upgrade retains origin settings and registration', async t => {
  const {send,run,page,navigate,origin,options,setMode} = await openFirefox(t,true,await previous('firefox'));
  assert.equal(await run('browser.runtime.getManifest().version'),previousVersion);
  assert.equal(await setMode('diagnose'),true);
  const settings = 'browser.storage.local.get("auto:' + origin + '").then(JSON.stringify)';
  const before = await run(settings);
  assert.match(before,/diagnose/);
  await navigate(page,'about:blank');
  const addon = await send('webExtension.install',{extensionData:{
    type:'path',path:resolve('.output',base + '-firefox.zip'),
  }});
  assert.equal(addon.extension,'save-my-ssd@save-my-ssd.local');
  await navigate(page,options);
  assert.equal(await run('browser.runtime.getManifest().version'),pkg.version);
  assert.equal(await run(settings),before);
  assert.equal(await run('browser.scripting.getRegisteredContentScripts().then(a=>a.length)'),1);
  await navigate(page,origin);
  for (let i=0;i<80;i++) {
    if (await run('!!window[Symbol.for("save-my-ssd.observer.v7")]')) return;
    await new Promise(resolve => setTimeout(resolve,50));
  }
  assert.fail('monitor did not restart');
});

test('Chromium unpacked upgrade retains settings at the same extension ID', async t => {
  const root = await mkdtemp(join(tmpdir(),'sms-upgrade-'));
  t.after(() => rm(root,{recursive:true,force:true,maxRetries:5}));
  const dir = join(root,'extension');
  let original;
  for (const [path,version] of [[await previous('chrome'),previousVersion],[resolve('.output',base+'-chrome.zip'),pkg.version]]) {
    await rm(dir,{recursive:true,force:true});
    for (const [name,bytes] of Object.entries(unzipSync(await readFile(path)))) {
      assert.match(name,/^[a-zA-Z0-9_./-]+$/);
      assert.ok(!name.includes('..') && !name.startsWith('/'));
      const file = join(dir,name);
      await mkdir(dirname(file),{recursive:true});
      await writeFile(file,bytes);
    }
    const ctx = await chromium.launchPersistentContext(join(root,'profile'),{
      channel:'chromium',headless:true,args:['--enable-unsafe-extension-debugging','--disable-extensions-except='+dir],
    });
    try {
      const session = await ctx.browser().newBrowserCDPSession();
      const {id} = await session.send('Extensions.loadUnpacked',{path:dir});
      const page = ctx.pages()[0];
      await page.goto('chrome-extension://'+id+'/options.html');
      assert.equal(await page.evaluate(()=>chrome.runtime.getManifest().version),version);
      if (!original) {
        original=id;
        await page.evaluate(()=>chrome.storage.local.set({'paused:https://chatgpt.com':true}));
      } else {
        assert.equal(id,original);
        assert.equal(await page.evaluate(async()=> (await chrome.storage.local.get(null))['paused:https://chatgpt.com']),true);
      }
    } finally { await ctx.close(); }
  }
});
