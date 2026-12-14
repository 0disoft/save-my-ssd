import { cpSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { execFileSync } from 'node:child_process';
import { base, sources } from './sources.mjs';

// This entry point deliberately uses only Node builtins, before npm ci.
const cwd = mkdtempSync(join(tmpdir(), 'sms-verify-'));
const npm = (...args) => execFileSync(process.execPath, [process.env.npm_execpath, ...args], {
  cwd, stdio: 'inherit', windowsHide: true, env: { ...process.env, SMS_NAVIGATIONS: '100' },
});
try {
  for (const [name, bytes] of sources()) {
    const file = join(cwd, name);
    mkdirSync(join(file, '..'), { recursive: true });
    writeFileSync(file, bytes);
  }
  npm('ci', '--no-audit', '--no-fund');
  npm('exec', '--offline', '--', 'playwright', 'install', 'chromium', 'firefox');
  npm('run', 'check');
  npm('test'); // pretest builds both packages from this clean directory
  npm('run', 'audit:packages');
  execFileSync(process.execPath, ['benchmarks/startup.mjs'], { cwd, stdio: 'inherit', windowsHide: true });
  npm('run', 'bench');
  execFileSync(process.execPath, ['--experimental-strip-types', 'benchmarks/history.mjs'], { cwd, stdio: 'inherit', windowsHide: true });
  npm('run', 'soak');
  const paired = process.argv.includes('--installed');
  if (paired) npm('run', 'installed:paired');
  const target = join('.output', 'verified', base);
  mkdirSync(target, { recursive: true });
  for (const suffix of ['chrome.zip', 'firefox.zip', 'sources.zip', 'sha256.txt', 'performance.json', 'sizes.json', ...(paired ? ['paired.json'] : [])]) {
    const name = base + '-' + suffix;
    cpSync(join(cwd, '.output', name), join(target, name));
  }
  console.log('Verified artifacts:', target);
} finally {
  rmSync(cwd, { recursive: true, force: true, maxRetries: 5 });
}
