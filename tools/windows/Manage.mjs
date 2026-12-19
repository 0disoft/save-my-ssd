import { createServer } from 'node:net';
import { once } from 'node:events';
import { createHash } from 'node:crypto';
import { cpSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { isAbsolute, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const source = fileURLToPath(new URL('.', import.meta.url));
const root = process.env.LOCALAPPDATA;
if (!root || !isAbsolute(root)) throw Error('LOCALAPPDATA required');
const home = join(root, 'SaveMySSD', 'Portable');
const current = join(home, 'current');
const backup = join(home, 'switch-backup');
const versions = join(home, 'versions');
const payload = ['Chrome', 'Firefox', 'Launch.cmd', 'checks.json'];
const json = file => JSON.parse(readFileSync(file, 'utf8'));
const hash = file => createHash('sha256').update(readFileSync(file)).digest('hex');

function verify(dir, expected) {
  const file = join(dir, 'checks.json');
  const { version, files } = json(file);
  const digest = hash(file);
  if (typeof version !== 'string' || !/^\d+\.\d+\.\d+$/.test(version) ||
      (expected && (expected.version !== version || expected.digest !== digest))) throw Error('Invalid release identity');
  let count = 0;
  function check(name) {
    const path = join(dir, name);
    const stat = lstatSync(path);
    if (stat.isDirectory()) {
      for (const child of readdirSync(path)) check(name + '/' + child);
    } else {
      if (!stat.isFile() || files[name] !== hash(path)) throw Error('Checksum mismatch: ' + name);
      count++;
    }
  }
  for (const name of payload.slice(0, 3)) check(name);
  if (count !== Object.keys(files).length || !files['Launch.cmd']) throw Error('Incomplete package');
  for (const browser of ['Chrome','Firefox']) {
    if (json(join(dir, browser, 'manifest.json')).version !== version) throw Error('Manifest mismatch');
  }
  return { version, digest };
}

function cleanBackup(required) {
  try { rmSync(backup, { recursive:true }); }
  catch (error) {
    // A new switch needs the backup path, but the previous switch already committed.
    if (required) throw error;
    console.warn('Backup cleanup deferred:', error.message);
  }
}

function stage(from, release, publish) {
  const temp = mkdtempSync(join(home, 'stage-'));
  try {
    for (const name of payload) cpSync(join(from, name), join(temp, name), { recursive:true });
    verify(temp, release);
    publish(temp);
  } finally { rmSync(temp, { recursive:true, force:true }); }
}

function activate(temp, release, previous) {
  writeFileSync(join(temp, 'state.json'), JSON.stringify({ release, previous }));
  if (existsSync(current)) renameSync(current, backup);
  try { renameSync(temp, current); }
  catch (error) {
    if (existsSync(backup)) renameSync(backup, current);
    throw error;
  }
  if (existsSync(backup)) cleanBackup(false);
}

function recoverSwitch(switching) {
  if (!existsSync(backup)) return;
  if (!existsSync(current)) renameSync(backup, current);
  else {
    verify(current, json(join(current, 'state.json')).release);
    cleanBackup(switching);
  }
}

async function run(command) {
  if (command === 'verify') return console.log('Verified', verify(source).version);
  if (!['','chrome','firefox','status','update','rollback'].includes(command)) throw Error('Unknown command');
  mkdirSync(versions, { recursive:true });
  // The OS releases the named pipe when the manager exits, even mid-switch.
  const name = 'save-my-ssd-' + createHash('sha256').update(home.toLowerCase()).digest('hex');
  const endpoint = process.platform === 'win32' ? '\\\\.\\pipe\\' + name :
    process.platform === 'linux' ? '\0' + name : join(home, 'switch.sock');
  const lock = createServer(socket => socket.destroy());
  lock.listen(endpoint);
  await once(lock, 'listening');
  try {
    const switching = command === 'update' || command === 'rollback';
    recoverSwitch(switching);
    const state = existsSync(current) ? json(join(current, 'state.json')) : null;
    if (command === 'rollback' && !state?.previous) throw Error('No previous release');
    if (command === 'status' && !state) return console.log('Not installed');
    for (const name of ['chrome','firefox']) mkdirSync(join(home, 'profiles', name), { recursive:true });
    if (!state || switching) {
      const next = command === 'rollback' ? state.previous : verify(source);
      if (!/^\d+\.\d+\.\d+$/.test(next.version)) throw Error('Invalid version');
      const dir = join(versions, next.version);
      if (command !== 'rollback' && !existsSync(dir)) stage(source, next, temp => renameSync(temp, dir));
      verify(dir, next);
      const previous = state?.release.version === next.version ? state.previous : state?.release;
      stage(dir, next, temp => activate(temp, next, previous));
    }
    const { release, previous } = json(join(current, 'state.json'));
    verify(current, release);
    console.log('Active:', release.version, 'Previous:', previous?.version ?? '-');
  } finally { lock.close(); }
}
await run((process.argv[2] ?? '').toLowerCase());
