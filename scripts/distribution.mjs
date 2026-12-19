import { cpSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { base, hash } from './sources.mjs';

const chrome = base + '-chrome.zip';
const mozilla = [base + '-firefox.zip', base + '-sources.zip'];
const line = (name, digest) => digest + '  ' + name;

export function checksums(directory) {
  return readFileSync(join(directory, base + '-sha256.txt'), 'utf8').split(/\r?\n/);
}

export function checkedArchive(directory, name, checks, message = 'Checksum mismatch: ') {
  const bytes = readFileSync(join(directory, name));
  const digest = hash(bytes);
  if (!checks.includes(line(name, digest))) throw Error(message + name);
  return { bytes, digest };
}

export function stageMozilla(directory, npmVersion) {
  const submission = join(directory, 'mozilla');
  mkdirSync(submission, { recursive:true });
  const checks = checksums(directory);
  const lines = mozilla.map(name => {
    const { digest } = checkedArchive(directory, name, checks, 'Submission checksum mismatch: ');
    cpSync(join(directory, name), join(submission, name));
    return line(name, digest);
  });
  writeFileSync(join(submission, 'SHA256SUMS'), lines.join('\n') + '\n');
  writeFileSync(join(submission,'BUILD.txt'),[
    'Save My SSD | Firefox | unsigned review package',
    'Add-on ID: save-my-ssd@save-my-ssd.local',
    'Build environment: ' + process.platform + ' ' + process.arch + ', Node ' + process.version +
      ', npm ' + npmVersion,
    'Extract ' + base + '-sources.zip into a clean directory.',
    'Run npm ci --no-audit --no-fund, npm run check, npm run build and npm run audit:packages.',
    'Compare .output/' + base + '-firefox.zip against SHA256SUMS.',
    'See RELEASE.md for the bundling steps, PRIVACY.md for permissions and data handling.',
    'The Firefox draft timer experiments are excluded from this build.',
  ].join('\n')+'\n');
}

// Recheck both submission copies after packaging, before publishing the index.
export function finishDistribution(directory, checks) {
  const store = join(directory, 'chrome-web-store');
  mkdirSync(store, { recursive:true });
  cpSync(join(directory, chrome), join(store, chrome));
  const sums = {};
  for (const name of [chrome, ...mozilla]) {
    const copy = name === chrome ? store : join(directory, 'mozilla');
    const { digest } = checkedArchive(directory, name, checks, 'Staging mismatch: ');
    if (hash(readFileSync(join(copy, name))) !== digest) throw Error('Staging mismatch: ' + name);
    sums[name] = digest;
  }
  const windows = base + '-windows.zip';
  sums[windows] = hash(readFileSync(join(directory, windows)));
  writeFileSync(join(store, 'SHA256SUMS'), line(chrome, sums[chrome]) + '\n');
  for (const file of ['PRIVACY.md','RELEASE.md']) cpSync(file, join(store, file));
  writeFileSync(join(directory, 'distribution.json'), JSON.stringify({
    release: base, chrome: 'not-submitted', firefox: 'unsigned', sha256: sums,
  }, null, 2) + '\n');
}
