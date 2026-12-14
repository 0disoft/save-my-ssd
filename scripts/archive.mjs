import { writeFileSync } from 'node:fs';
import { zipSync } from 'fflate';
import { base, sources } from './sources.mjs';

// Preserve the test suite and lockfile in the review archive.
writeFileSync('.output/' + base + '-sources.zip', zipSync(Object.fromEntries(sources()), {
  level: 9, mtime: new Date(2000, 0, 1),
}));
