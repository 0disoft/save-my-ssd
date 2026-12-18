import { webSite } from '../adapters/generic.ts';
import { epoch } from './history-access.ts';
import { sessionId } from './daily.ts';
import { consent, dailyPrefix, day, excludePrefix, legacyPrefix, originPrefix, retentionWindow, saveError, scopeOffset } from './history-schema.ts';

let lastPrunedDay = '';

async function removeRecords(keys: string[]) {
  await browser.storage.local.remove(keys);
  await browser.storage.session.remove(keys).catch(() => {});
}

async function inventory() {
  const local = browser.storage.local;
  const all = local.getKeys ? await local.getKeys() : Object.keys(await local.get(null));
  const mappings = await local.get(all.filter(k => k.startsWith(originPrefix)));
  return [all, Object.entries(mappings)] as const;
}

// Only barrier jobs can remove orphaned origins or mark the full prune complete.
export async function pruneHistory(clear = false, expiredOnly = false) {
  const [all, mappings] = await inventory();
  const retained = expiredOnly ? undefined : new Set<string>();
  const keep = retentionWindow();
  const remove: string[] = [];
  for (const k of all) {
    const daily = k.startsWith(dailyPrefix);
    if (!daily && !k.startsWith(legacyPrefix)) continue;
    if (clear || !keep(k, daily ? dailyPrefix : legacyPrefix)) remove.push(k);
    else if (daily) retained?.add(k.slice(dailyPrefix.length + scopeOffset));
  }
  if (retained) {
    for (const [k, id] of mappings) if (!retained.has(String(id))) remove.push(k);
  }
  if (remove.length) await removeRecords(remove);
  if (!expiredOnly) lastPrunedDay = day();
}

export const needsPrune = () => lastPrunedDay !== day();

export async function setHistory(action: 'enable' | 'disable' | 'clear') {
  const local = browser.storage.local;
  const enable = action === 'enable';
  if (action === 'disable') await local.remove(consent);
  else {
    const enabled = (await local.get(consent))[consent];
    if (enable ? !sessionId(enabled) : enabled)
      await local.set({ [consent]: crypto.randomUUID() });
  }
  if (!enable) {
    await pruneHistory(true).catch(() => pruneHistory(true));
    await browser.storage.session.remove(saveError);
  }
  return true;
}

export async function changeHost(scope: string, action: 'delete' | 'exclude' | 'allow') {
  if (typeof scope !== 'string' || !scope) return false;
  const exact = webSite(scope)?.origin === scope;
  if (!exact && (!URL.canParse('https://' + scope) || new URL('https://' + scope).hostname !== scope ||
      scope.includes('*'))) return false;
  const local = browser.storage.local;
  const key = excludePrefix + scope;
  if (action === 'allow') {
    await local.remove(key);
    return true;
  }
  const [all, mappings] = await inventory();
  await browser.storage.session.set({ [epoch(scope)]: crypto.randomUUID() });
  if (action === 'exclude') await local.set({ [key]: true });
  const remove: string[] = [];
  const ids = new Set<string>();
  for (const [k, id] of mappings) {
    const origin = k.slice(originPrefix.length);
    if (exact ? scope === origin : URL.canParse(origin) && new URL(origin).hostname === scope) {
      remove.push(k);
      ids.add(String(id));
    }
  }
  for (const k of all) {
    if (k.startsWith(dailyPrefix) && ids.has(k.slice(dailyPrefix.length + scopeOffset)) ||
        !exact && k.startsWith(legacyPrefix) && k.slice(legacyPrefix.length + scopeOffset) === scope) remove.push(k);
  }
  if (remove.length) await removeRecords(remove);
  return true;
}
