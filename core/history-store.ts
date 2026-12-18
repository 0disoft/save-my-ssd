import { access } from './history-access.ts';
import { pruneHistory } from './history-management.ts';
import { include, regression, validExtra } from './impact.ts';
import { blockKey, grant, policyFor } from './registry.ts';
import { markCheckpoint, type Daily, readDaily, mergeDaily, sessionId, validTotals } from './daily.ts';
import { dailyKey, day, dayKeys, originPrefix, retentionWindow, saveError } from './history-schema.ts';
import { approvals, keyFor, savedMode } from './policies.ts';
import { webSite } from '../adapters/generic.ts';

export const finalBatchLimit = 16;
export type Receipt = { id: unknown; totals: unknown; acknowledged?: unknown; extra?: unknown; accepted?: boolean };
type Batch = [url: string, token: unknown, date: unknown, final: unknown, engine: string, tabId: number | undefined,
  identity: string | undefined, reports: Receipt[]];

async function saveBatch(...[url, token, date, final, engine, tabId, identity, reports]: Batch) {
  if (!reports.length || reports.length > (final === true ? finalBatchLimit : 1)) return false;
  const site = webSite(url);
  if (!site || typeof token !== 'string' || !token || typeof final !== 'boolean' || typeof date !== 'string' ||
      !/^\d{4}-\d{2}-\d{2}$/.test(date) || !retentionWindow()(date) ||
      day(0, new Date(date + 'T12:00:00')) !== date) return false;
  const route = policyFor(url, engine);
  const { origin } = site;
  const mapping = originPrefix + origin;
  const auth = await access(origin, route, mapping);
  if (auth?.token !== token) return false;
  const local = browser.storage.local;
  const stored = auth.local[mapping];
  if (stored !== undefined && !sessionId(stored)) return false;
  const originId = stored ?? crypto.randomUUID();
  const key = dailyKey(date, originId);
  const value = (await local.get(key))[key];
  let next: Daily | undefined, id = '', crossed = false, checkpoint = !final;
  const policy = identity && identity === auth.identity ? route : undefined;
  for (const report of reports) {
    const { totals, acknowledged = false, extra } = report;
    report.accepted = false;
    if (!sessionId(report.id) || typeof acknowledged !== 'boolean' || !validTotals(totals)) continue;
    const row = mergeDaily(next ?? value, report.id, totals, final, acknowledged);
    if (!row) continue;
    id = report.id;
    next = row;
    report.accepted = true;
    if ((value as Daily | undefined)?.open[id]) {
      checkpoint = true;
      if (final) markCheckpoint(next, id, false);
    }
    if (final && validExtra(extra, totals, policy?.storage==='localStorage')) {
      const previous = next.insight;
      next.insight = include(previous, totals, extra, policy, auth.cycle);
      if (policy && identity && regression(next.insight, identity) &&
          (!previous || !regression(previous, identity))) crossed = true;
    }
  }
  if (!next) return false;
  const changes: Record<string, unknown> = { [key]: next };
  if (!stored) changes[mapping] = originId;
  // Do not lose a safety threshold crossing inside a batch.
  if (policy && identity && crossed) {
    const approval = grant(policy), block = blockKey(approval), auto = keyFor(site);
    const keys = dayKeys(originId)
      .filter(k => k !== key);
    const data = await local.get([...keys, block, auto]);
    if (!data[block] && keys.some(k => {
      const row = readDaily(data[k]);
      return row?.version === 3 && row.insight && regression(row.insight, identity);
    })) {
      changes[block] = 'target';
      const grants = approvals(site, data[auto], engine);
      if (grants.includes(approval)) changes[auto] = {
        monitoring: savedMode(site, data[auto]), grants: grants.filter(g => g !== approval),
      };
    }
  }
  // The tab number stays in memory. A failed session write leaves an ordinary
  // checkpoint rather than evidence of a lost final report.
  const session = browser.storage.session;
  if (!checkpoint || tabId === undefined) {
    await local.set(changes);
    return true;
  }
  const storedTabs = await session.get(key).catch(() => null);
  const previous = storedTabs?.[key] as Record<string, number> | undefined;
  const tabs = { ...previous };
  for (const receipt of Object.keys(tabs)) if (!Object.hasOwn(next.open, receipt)) delete tabs[receipt];
  if (!final) tabs[id] = tabId;
  const sync = (map: typeof tabs = {}) => Object.keys(map).length ? session.set({ [key]: map }) : session.remove(key);
  const live = !final && !!storedTabs && await sync(tabs).then(() => true, () => false);
  if (!final) markCheckpoint(next, id, live);
  try { await local.set(changes); }
  catch (error) {
    if (live) await sync(previous).catch(() => {});
    throw error;
  }
  if (final && storedTabs) await sync(tabs).catch(() => {});
  return true;
}

// Remain in the same dispatch lane for both attempts. Only expired records
// may be removed concurrently; mapping cleanup requires a global barrier.
export async function persistBatch(...args: Batch) {
  try { return await saveBatch(...args); }
  catch {
    if (args[3] === true) {
      try {
        await pruneHistory(false, true);
        if (await saveBatch(...args)) return true;
      } catch { /* Preserve the last checkpoint. */ }
    }
    await browser.storage.session.set({ [saveError]: true }).catch(() => {});
    return false;
  }
}

// Single-receipt callers use the same validation and commit path.
function single(url: string, token: unknown, totals: unknown, id: unknown, date: unknown, final: unknown,
  acknowledged: unknown = false, extra?: unknown, engine = '', tabId?: number, identity?: string): Batch {
  return [url, token, date, final, engine, tabId, identity, [{ totals, id, acknowledged, extra }]];
}
export const saveSummary = (...args: Parameters<typeof single>) => saveBatch(...single(...args));
export const persist = (...args: Parameters<typeof single>) => persistBatch(...single(...args));
