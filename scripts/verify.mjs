import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { execFileSync } from 'node:child_process';
import { base, sources, hash } from './sources.mjs';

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
  npm('run','test:preview');
  execFileSync(process.execPath,['benchmarks/archive-trial.mjs','--fixture'],{cwd,stdio:'inherit',windowsHide:true});
  npm('run','review:fixture');
  npm('run','review:policies','--','--file','.output/'+base+'-review-fixture.json');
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
  const submission = join(target,'mozilla');
  mkdirSync(submission,{recursive:true});
  const sums = readFileSync(join(target,base + '-sha256.txt'),'utf8').split(/\r?\n/);
  const checks = ['firefox.zip','sources.zip'].map(suffix => {
    const name = base + '-' + suffix;
    const file = join(target,name);
    const line = hash(readFileSync(file)) + '  ' + name;
    if (!sums.includes(line)) throw Error('Submission checksum mismatch: ' + name);
    cpSync(file,join(submission,name));
    return line;
  });
  writeFileSync(join(submission,'SHA256SUMS'),checks.join('\n')+'\n');
  writeFileSync(join(submission,'BUILD.txt'),[
    'Save My SSD | Firefox | unsigned review package',
    'Add-on ID: save-my-ssd@save-my-ssd.local',
    'Build environment: ' + process.platform + ' ' + process.arch + ', Node ' + process.version +
      ', npm ' + execFileSync(process.execPath,[process.env.npm_execpath,'--version'],{encoding:'utf8',windowsHide:true}).trim(),
    'Extract ' + base + '-sources.zip into a clean directory.',
    'Run npm ci --no-audit --no-fund, npm run check, npm run build and npm run audit:packages.',
    'Compare .output/' + base + '-firefox.zip against SHA256SUMS.',
    'See RELEASE.md for the bundling steps, PRIVACY.md for permissions and data handling.',
    'The Firefox draft timer experiments are excluded from this build.',
  ].join('\n')+'\n');
  execFileSync(process.execPath, ['tools/windows/package.mjs',resolve(target)], { cwd, stdio:'inherit', windowsHide:true });
  console.log('Verified artifacts:', target);
} finally {
  rmSync(cwd, { recursive: true, force: true, maxRetries: 5 });
}
