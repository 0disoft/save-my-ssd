import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, mkdirSync, readdirSync, renameSync, rmSync, writeFileSync, readFileSync } from 'node:fs';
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
  const active = () => readFileSync(join(home,'current','Launch.cmd'),'utf8');
  function blockedProfile(command) {
    const profile = join(home,'profiles','firefox');
    const state = join(home,'current','state.json');
    const before = readFileSync(state,'utf8');
    const version = active();
    renameSync(profile,profile + '.saved');
    writeFileSync(profile,'occupied');
    try {
      next(command,false);
      assert.equal(active(),version);
      assert.equal(readFileSync(state,'utf8'),before);
      assert.equal(readFileSync(profile,'utf8'),'occupied');
    } finally {
      rmSync(profile);
      renameSync(profile + '.saved',profile);
    }
  }
  function failedSwitch(command) {
    const current = join(home,'current');
    const paths = ['state.json','Launch.cmd','Chrome/manifest.json','Firefox/manifest.json','checks.json'];
    const snapshot = () => paths.map(path => readFileSync(join(current,path)));
    const before = snapshot();
    const dirs = readdirSync(home).sort();
    const result = spawnSync(process.execPath, ['--input-type=module','-e',`
      import fs from 'node:fs';
      import { basename, dirname, join } from 'node:path';
      import { syncBuiltinESMExports } from 'node:module';
      const move = fs.renameSync;
      fs.renameSync = (from, to) => {
        if (basename(from).startsWith('stage-') && basename(to) === 'current' &&
            !fs.existsSync(to) && fs.existsSync(join(dirname(to),'switch-backup'))) {
          throw Error('EBUSY: staging rename blocked');
        }
        return move(from, to);
      };
      syncBuiltinESMExports();
      await import('./Manage.mjs');
    `,'Manage.mjs',command], {
      cwd:join(root,'1.79.0'), env:{...process.env,LOCALAPPDATA:root},encoding:'utf8',windowsHide:true,
    });
    assert.equal(result.status,1,result.stderr);
    assert.match(result.stderr,/Error: EBUSY: staging rename blocked/);
    // Check before another manager invocation can recover a stranded backup.
    assert.deepEqual(snapshot(),before);
    assert.deepEqual(readdirSync(home).sort(),dirs);
    for (const path of markers) assert.equal(readFileSync(path,'utf8'),'settings');
  }
  failedSwitch('update');
  blockedProfile('update');
  next('update');
  assert.equal(active(),'1.79.0');
  assert.match(old('firefox'),/Active: 1\.79\.0/);
  failedSwitch('rollback');
  blockedProfile('rollback');
  next('rollback');
  assert.equal(active(),'1.78.0');
  assert.match(next('chrome'),/Active: 1\.78\.0/);
  next('update');
  const lockedBackup = command => spawnSync(process.execPath, ['--input-type=module','-e',`
    import fs from 'node:fs';
    import { syncBuiltinESMExports } from 'node:module';
    const remove = fs.rmSync;
    fs.rmSync = (path, options) => {
      if (path.endsWith('switch-backup')) throw Error('EBUSY: backup in use');
      return remove(path, options);
    };
    syncBuiltinESMExports();
    await import('./Manage.mjs');
  `,'Manage.mjs',command], {
    cwd:join(root,'1.79.0'), env:{...process.env,LOCALAPPDATA:root},encoding:'utf8',windowsHide:true,
  });
  const rolledBack = lockedBackup('rollback');
  assert.equal(active(),'1.78.0');
  assert.equal(rolledBack.status,0,rolledBack.stderr);
  assert.match(rolledBack.stdout,/Active: 1\.78\.0 Previous: 1\.79\.0/);
  assert.match(rolledBack.stderr,/EBUSY: backup in use/);
  for (const command of ['status','chrome','firefox']) {
    const result = lockedBackup(command);
    assert.equal(result.status,0,result.stderr);
    assert.match(result.stdout,/Active: 1\.78\.0/);
  }
  assert.equal(lockedBackup('update').status,1);
  assert.equal(active(),'1.78.0');
  assert.match(old('status'),/Active: 1\.78\.0/);
  assert.equal(existsSync(join(home,'switch-backup')),false);
  writeFileSync(join(home,'versions','1.79.0','Launch.cmd'),'changed');
  next('rollback',false);
  writeFileSync(join(root,'1.79.0','Chrome','extra.js'),'unexpected');
  next('update',false);
  assert.equal(active(),'1.78.0');
  for (const path of markers) assert.equal(readFileSync(path,'utf8'),'settings');
});
