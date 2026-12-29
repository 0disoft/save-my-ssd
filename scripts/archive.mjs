import { approvedChrome, matchApproved, rebuild } from './candidate-build.mjs';
import { previewArchive } from './preview-archive.mjs';
import { unzipSync } from 'fflate';
import { readFileSync, writeFileSync } from 'node:fs';
import { zipSync } from 'fflate';
import { base, sources } from './sources.mjs';

const approved = approvedChrome();
if (approved.length) {
  const file = '.output/' + base + '-chrome.zip';
  const { archive } = previewArchive(unzipSync(readFileSync(file)));
  matchApproved(approved,archive,rebuild());
  writeFileSync(file,archive);
}

// Preserve the test suite and lockfile in the review archive.
writeFileSync('.output/' + base + '-sources.zip', zipSync(Object.fromEntries(sources()), {
  level: 9, mtime: new Date(2000, 0, 1),
}));
