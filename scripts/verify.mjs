import assert from "node:assert/strict";
import { readFileSync, cpSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { execFileSync } from 'node:child_process';
import { base, sources } from './sources.mjs';
import { stageMozilla } from './distribution.mjs';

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
  npm('run','review:gecko');
  npm('run','build:preview');
  const previewReport = () => JSON.parse(readFileSync(join(cwd,'.output',base+'-preview.json'),'utf8'));
  const first = previewReport();
  npm('run','test:preview'); // rebuild and exercise the second archive
  const second = previewReport();
  npm('run','review:packages');
  assert.deepEqual(second.entries,first.entries,'Preview file content changed between builds');
  assert.equal(second.sha256,first.sha256,'Preview ZIP changed between builds');
  execFileSync(process.execPath,['--experimental-strip-types','--test','tests/draft-review.test.mjs'],{cwd,stdio:'inherit'});
  execFileSync(process.execPath,['benchmarks/archive-trial.mjs','--fixture'],{cwd,stdio:'inherit',windowsHide:true});
  npm('run','review:fixture');
  npm('run','review:policies','--','--file','.output/'+base+'-review-fixture.json');
  npm('run','review:matrix','--','--file','.output/'+base+'-review-fixture.json');
  const attended=process.argv.includes('--archive');
  if(attended)npm('run','test:archive');
  execFileSync(process.execPath, ['benchmarks/startup.mjs'], { cwd, stdio: 'inherit', windowsHide: true });
  npm('run', 'bench');
  execFileSync(process.execPath, ['--experimental-strip-types', 'benchmarks/history.mjs'], { cwd, stdio: 'inherit', windowsHide: true });
  npm('run', 'soak');
  execFileSync(process.execPath, ['benchmarks/adaptive-soak.mjs'], { cwd, stdio: 'inherit', windowsHide: true });
  const paired = process.argv.includes('--installed');
  if (paired) npm('run', 'installed:paired');
  // The verified archive always uses the full suite, even if a local baseline exists.
  npm('run','review:changes');
  const target = join('.output', 'verified', base);
  mkdirSync(target, { recursive: true });
  cpSync(join(cwd,'.output','compatibility-plan.json'),join(target,base+'-compatibility.json'));
  for (const suffix of ['draft-preview.zip','preview.json','modified-fixture.json','review-fixture.json','gecko-lifecycle.json',...(attended?['unmodified.json']:[]),'chrome.zip', 'firefox.zip', 'sources.zip', 'sha256.txt', 'performance.json', 'sizes.json', ...(paired ? ['paired.json'] : [])]) {
    const name = base + '-' + suffix;
    cpSync(join(cwd, '.output', name), join(target, name));
  }
  // Stage only the unsigned Firefox package, its matching sources and review notes.
  const npmVersion = execFileSync(process.execPath, [process.env.npm_execpath, '--version'],
    { encoding:'utf8', windowsHide:true }).trim();
  stageMozilla(target, npmVersion);
  execFileSync(process.execPath, ['tools/windows/package.mjs',resolve(target)], { cwd, stdio:'inherit', windowsHide:true });
  console.log('Verified artifacts:', target);
} finally {
  rmSync(cwd, { recursive: true, force: true, maxRetries: 5 });
}
