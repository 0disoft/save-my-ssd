import { readdir, stat } from 'node:fs/promises';
import { join } from 'node:path';
import { watch } from 'node:fs';
import { relative, sep } from 'node:path';

// OS notifications can coalesce multiple writes and include metadata.
// Retain counters only. Missing support must not look like zero activity.
export function changes(profile, site) {
  const prefix = relative(profile, site) + sep;
  let watcher, total = 0, target = 0, valid = true;
  try {
    watcher = watch(profile, {recursive:true}, (event, path) => {
      if (!path) { valid = false; return; }
      if (event !== 'change') return;
      total++;
      if (path.startsWith(prefix)) target++;
    });
    watcher.on('error', () => { valid = false; });
  } catch { valid = false; }
  return () => {
    watcher?.close();
    return { profileChanges:valid ? total : null, siteChanges:valid ? target : null };
  };
}

export function positiveGrowth(before, after) {
  let bytes = 0;
  for (const [file,size] of after) bytes += Math.max(0,size - (before.get(file) ?? 0));
  return bytes;
}

export function growthByArea(profile,before,after) {
  const totals = {site:0,extension:0,sessions:0,cache:0,other:0};
  for (const [path,size] of after) {
    const parts = relative(profile,path).split(sep);
    const area = parts.includes('IndexedDB') ? 'site' :
      parts.some(p => /^(Local Extension Settings|Sync Extension Settings|Extension State)$/.test(p)) ? 'extension' :
      parts.includes('Sessions') ? 'sessions' : parts.some(p=>p.endsWith('Cache')) ? 'cache' : 'other';
    totals[area] += Math.max(0,size-(before.get(path)??0));
  }
  return totals;
}

export async function files(root) {
  const lengths = new Map();
  for (const entry of await readdir(root, { recursive: true, withFileTypes: true })) {
    if (!entry.isFile()) continue;
    const path = join(entry.parentPath, entry.name);
    try { lengths.set(path, (await stat(path)).size); }
    catch (e) { if (e.code !== 'ENOENT') throw e; }
  }
  return lengths;
}
