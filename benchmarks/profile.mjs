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
