import { entries, keyFor, savedMode } from './policies.ts';

export const consent = 'v1:consent';
const marker = 'v1:migration';

// Idempotent in-place conversion. No second copy of history, permissions or deleted data.
// Old strings are never sufficient authorization, even if the worker stops mid-conversion.
export async function migrate(recover = false) {
  const local = browser.storage.local;
  const meta = await local.get([marker, 'historyConsent']);
  if (!recover && meta[marker] === 'committed' && !meta.historyConsent) return;
  const rollback = recover || meta[marker] === 'recovering';
  const data = local.getKeys ? await local.get((await local.getKeys()).filter(k => k.startsWith('auto:'))) : await local.get(null);
  const changes: Record<string, unknown> = {};
  for (const site of entries(data)) {
    const key = keyFor(site);
    const value = data[key];
    if (!rollback && typeof value !== 'string') continue;
    const monitoring = savedMode(site, value);
    changes[key] = { monitoring, grants: [], review: typeof value === 'string' ? value !== monitoring :
      !!(value as { grants?: unknown[] })?.grants?.length };
  }
  if (!rollback && !Object.keys(changes).length && !meta.historyConsent && !meta[marker]) return;
  await local.set({ [marker]: rollback ? 'recovering' : 'preparing' });
  if (rollback) await local.remove(consent);
  if (meta.historyConsent) await local.remove('historyConsent');
  const keys = Object.keys(changes);
  if (keys.length) {
    await local.set(changes);
    const written = await local.get(keys);
    for (const key of keys) {
      const setting = written[key] as { monitoring: string; grants: unknown[] };
      if (setting?.monitoring !== (changes[key] as typeof setting).monitoring ||
          !Array.isArray(setting.grants) || setting.grants.length) throw Error('Migration incomplete');
    }
  }
  await local.set({ [marker]: 'committed' });
}
