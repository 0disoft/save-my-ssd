import {zipSync} from 'fflate';
import {hash} from './sources.mjs';

// ZIP stores local wall time. Use the same calendar fields in every timezone.
export function previewArchive(files) {
  const names = Object.keys(files).sort();
  const ordered = Object.fromEntries(names.map(name => [name, files[name]]));
  const archive = zipSync(ordered, {level: 9, mtime: new Date(2000, 0, 1)});
  const entries = Object.fromEntries(names.map(name => [name, hash(files[name])]));
  return {archive, entries, sha256: hash(archive)};
}
