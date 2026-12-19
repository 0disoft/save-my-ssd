import { readFileSync, writeFileSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import { strToU8, unzipSync, zipSync } from 'fflate';
import { chromium } from 'playwright';
import { base, hash } from '../../scripts/sources.mjs';
import { checkedArchive, checksums, finishDistribution } from '../../scripts/distribution.mjs';

const directory = process.argv[2] ?? join('.output', 'verified', base);
const checks = checksums(directory);
const files = {};
for (const browser of ['Chrome', 'Firefox']) {
  const name = base + '-' + browser.toLowerCase() + '.zip';
  const { bytes } = checkedArchive(directory, name, checks);
  for (const [path, data] of Object.entries(unzipSync(bytes))) {
    if (path.includes('..') || /[:\\]/.test(path) || path.startsWith('/')) throw Error(path);
    files[browser + '/' + path] = data;
  }
}
const exe = chromium.executablePath();
const build = basename(dirname(dirname(exe)));
if (!/^chromium-\d+$/.test(build)) throw Error('Expected Playwright Chrome for Testing');
const version = JSON.parse(readFileSync('package-lock.json', 'utf8')).packages['node_modules/playwright'].version;
for (const name of ['Start.cmd', 'README.txt', 'Launch.cmd', 'Manage.mjs']) {
  const template = readFileSync(new URL(name, import.meta.url), 'utf8');
  files[name] = strToU8(template.replaceAll('@BUILD@', build).replaceAll('@PLAYWRIGHT@', version)
    .replaceAll('@BASE@', base).replace(/\r?\n/g, '\r\n'));
}
const entries = Object.entries(files).filter(([name]) => name.includes('/') || name === 'Launch.cmd');
files['checks.json'] = strToU8(JSON.stringify({
  version: JSON.parse(new TextDecoder().decode(files['Chrome/manifest.json'])).version,
  files: Object.fromEntries(entries.map(([name, data]) => [name, hash(data)])),
}));
const target = join(process.argv[2] ?? '.output', base + '-windows.zip');
writeFileSync(target, zipSync(files, { level: 9, mtime: new Date(2000, 0, 1) }));
console.log(hash(readFileSync(target)), target);
if (process.argv[2]) finishDistribution(directory, checks);
