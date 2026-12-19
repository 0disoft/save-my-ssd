import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync, readFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { hash } from '../scripts/sources.mjs';

test('portable updates, rollback and integrity checks preserve dedicated profiles', t => {
  const root = mkdtempSync(join(tmpdir(), 'sms portable-'));
  t.after(() => rmSync(root, {recursive:true,force:true}));
  const home = join(root,'SaveMySSD','Portable');
  const manager = readFileSync('tools/windows/Manage.mjs');
  function release(version) {
    const dir = join(root, version);
    const files = {};
    for (const name of ['Chrome','Firefox']) {
      mkdirSync(join(dir,name), {recursive:true});
      const path = name + '/manifest.json';
      const data = JSON.stringify({version});
      files[path] = hash(data);
      writeFileSync(join(dir,path), data);
    }
    writeFileSync(join(dir,'Manage.mjs'), manager);
    writeFileSync(join(dir,'Launch.cmd'), version);
    files['Launch.cmd'] = hash(version);
    writeFileSync(join(dir,'checks.json'),JSON.stringify({version,files}));
    return (cmd, ok=true) => {
      const res = spawnSync(process.execPath,['Manage.mjs',cmd],{
        cwd:dir, env:{...process.env, LOCALAPPDATA:root},encoding:'utf8',windowsHide:true,
      });
      assert.equal(res.status, ok ? 0 : 1, res.stderr);
      return res.stdout;
    };
  }
  const old = release('1.78.0'), next = release('1.79.0');
  assert.match(old('chrome'),/Active: 1\.78\.0/);
  const markers = ['chrome','firefox'].map(name=>join(home,'profiles',name,'marker'));
  for (const path of markers) writeFileSync(path,'settings');
  // Stop between the two renames, while another manager tries to enter.
  const interrupted = spawnSync(process.execPath, ['--input-type=module','-e',`
    import fs from 'node:fs';
    import { syncBuiltinESMExports } from 'node:module';
    import { spawnSync } from 'node:child_process';
    const move = fs.renameSync;
    fs.renameSync = (from, to) => {
      move(from, to);
      if (to.endsWith('switch-backup')) {
        const concurrent = spawnSync(process.execPath, ['Manage.mjs','status'], {windowsHide:true});
        process.exit(concurrent.status === 1 && fs.existsSync(to) ? 42 : 43);
      }
    };
    syncBuiltinESMExports();
    await import('./Manage.mjs');
  `,'Manage.mjs','update'], {
    cwd:join(root,'1.79.0'), env:{...process.env,LOCALAPPDATA:root},encoding:'utf8',windowsHide:true,
  });
  assert.equal(interrupted.status,42,interrupted.stderr);
  assert.match(old('status'),/Active: 1\.78\.0/);
  next('update');
  const active = () => readFileSync(join(home,'current','Launch.cmd'),'utf8');
  assert.equal(active(),'1.79.0');
  assert.match(old('firefox'),/Active: 1\.79\.0/);
  next('rollback');
  assert.equal(active(),'1.78.0');
  assert.match(next('chrome'),/Active: 1\.78\.0/);
  writeFileSync(join(home,'versions','1.79.0','Launch.cmd'),'changed');
  next('rollback',false);
  writeFileSync(join(root,'1.79.0','Chrome','extra.js'),'unexpected');
  next('update',false);
  assert.equal(active(),'1.78.0');
  for (const path of markers) assert.equal(readFileSync(path,'utf8'),'settings');
});
