import { readFileSync, writeFileSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import { strToU8, unzipSync, zipSync } from 'fflate';
import { chromium } from 'playwright';
import { base, hash } from '../../scripts/sources.mjs';

const directory = join('.output', 'verified', base);
const checks = readFileSync(join(directory, base + '-sha256.txt'), 'utf8').split(/\r?\n/);
const files = {};
for (const browser of ['Chrome', 'Firefox']) {
  const name = base + '-' + browser.toLowerCase() + '.zip';
  const bytes = readFileSync(join(directory, name));
  if (!checks.includes(hash(bytes) + '  ' + name)) throw Error('Checksum mismatch: ' + name);
  for (const [path, data] of Object.entries(unzipSync(bytes))) {
    if (path.includes('..') || /[:\\]/.test(path) || path.startsWith('/')) throw Error(path);
    files[browser + '/' + path] = data;
  }
}
const exe = chromium.executablePath();
const build = basename(dirname(dirname(exe)));
if (!/^chromium-\d+$/.test(build)) throw Error('Expected Playwright Chrome for Testing');
const version = JSON.parse(readFileSync('package-lock.json', 'utf8')).packages['node_modules/playwright'].version;
for (const name of ['Start.cmd', 'README.txt']) {
  const template = readFileSync(new URL(name, import.meta.url), 'utf8');
  files[name] = strToU8(template.replaceAll('@BUILD@', build).replaceAll('@PLAYWRIGHT@', version)
    .replaceAll('@BASE@', base).replace(/\r?\n/g, '\r\n'));
}
const target = join('.output', base + '-windows.zip');
writeFileSync(target, zipSync(files, { level: 9, mtime: new Date(2000, 0, 1) }));
console.log(hash(readFileSync(target)), target);
