import { cohort, compare, include, regression, validExtra } from './impact.ts';
import { approvals, keyFor, savedMode } from './policies.ts';
import { cycleKey, type OptimizationPolicy, grant, blockKey, policyFor } from './registry.ts';
import { webSite } from '../adapters/generic.ts';
import { fields, markCheckpoint, type Daily, readDaily, mergeDaily, sessionId, validTotals } from './daily.ts';
import { consent, dailyKey, dailyPrefix, day, dayKeys, excludePrefix, legacyPrefix, originPrefix, recent, retentionWindow, saveError, scopeOffset } from './history-schema.ts';
export { consent, dailyPrefix, day, excludePrefix, legacyPrefix, originPrefix, recent, saveError };

const epoch = (scope: string) => 'epoch:' + scope;

async function access(origin: string, policy?: OptimizationPolicy, ...keys: string[]) {
  const host = new URL(origin).hostname;
  const key = policy && cycleKey(grant(policy));
  keys.push(consent, excludePrefix + host, excludePrefix + origin);
  if (key) keys.push(key);
  const settings = await browser.storage.local.get(keys);
  const token = settings[consent];
  if (settings[excludePrefix + host] || settings[excludePrefix + origin] || !sessionId(token)) return;
  const epochs = await browser.storage.session.get([epoch(host), epoch(origin)]);
  const value = key && settings[key];
  const cycle = sessionId(value) ? value : '';
  return { local: settings, token: [token, epochs[epoch(host)], epochs[epoch(origin)]].join('/'), cycle,
    identity: policy && cohort(policy, cycle) };
}

// Each segment gets a fresh isolated-world receipt ID. MAIN never sees the consent token.
function listenSummary(origin: string, token: string, event: string, keys: readonly string[], identity: string | null) {
  if (location.origin !== origin || window !== top) return false;
  const api = globalThis as unknown as { browser?: typeof browser; chrome: typeof browser };
  const runtime = (api.browser ?? api.chrome).runtime;
  const live = new Map<number, { id: string; date: string; seq: number; ack: boolean; final?: boolean }>();
  function probe(message: unknown, _sender: unknown, reply: (ok: boolean) => void) {
    if (typeof message === 'string' && Array.from(live.values()).some(r => r.id === message)) reply(true);
  }
  // Firefox can tear down the sender tab before a pagehide message is
  // dispatched. Register in this isolated world as well and retain the
  // original sender on a port established while the document is live.
  function departing(e: BeforeUnloadEvent) {
    if (e.isTrusted) {
      try { port?.postMessage('departing'); } catch { /* Port already closed. */ }
    }
  }
  function leave() {
    runtime.onMessage.removeListener(probe);
    if (import.meta.env.BROWSER === 'firefox') window.removeEventListener('beforeunload', departing, true);
  }
  window.addEventListener('pagehide', leave, true);
  let port: ReturnType<typeof runtime.connect> | undefined;
  const pending = new Map<string, (ok?: boolean) => void>();
  let ended = false;
  if (import.meta.env.BROWSER === 'firefox') {
    try {
      port = runtime.connect({ name: 'summary-v1' });
      window.addEventListener('beforeunload', departing, true);
      port.onMessage.addListener(([id, ok]) => pending.get(id)?.(ok));
      port.onDisconnect.addListener(() => {
        port = undefined;
        for (const retry of pending.values()) retry();
      });
    } catch { port = undefined; }
  }
  let highest = -1;
  function receive(e: Event) {
    const payload = (e as CustomEvent).detail;
    if (typeof payload !== 'string' || payload.length > 1280) return;
    if (payload === 'X') {
      ended = true;
      if (!pending.size) port?.disconnect();
      leave();
      window.removeEventListener('pagehide', leave, true);
      window.removeEventListener(event, receive, true);
      return;
    }
    try {
      const final = payload.startsWith('F');
      if (!final && !payload.startsWith('C')) return;
      const { date, segment, sequence, inputs, writes, idle, requests, failed, targetBytes, missing, ...totals } = JSON.parse(payload.slice(1));
      if (typeof date !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(date) ||
          !Number.isSafeInteger(segment) || segment < 0 || !Number.isSafeInteger(sequence) || sequence < 1 ||
          Object.keys(totals).length !== keys.length || !keys.every(k => Number.isSafeInteger(totals[k]))) return;
      const extra = final ? { inputs, writes, idle, ...requests !== undefined && { requests, failed, targetBytes, missing } } : undefined;
      if (extra && !Object.values(extra).every(Number.isSafeInteger)) return;
      let receipt = live.get(segment);
      if (!receipt) {
        if (segment <= highest || live.size >= 32) return;
        highest = segment;
        receipt = { id: crypto.randomUUID(), date, seq: 0, ack: false };
        live.set(segment, receipt);
      }
      if (receipt.date !== date || sequence <= receipt.seq || receipt.final) return;
      receipt.final = final;
      receipt.seq = sequence;
      const current = receipt;
      const message = { type: 'summary-v1', identity, token, totals, id: current.id, date, final,
        acknowledged: current.ack, extra };
      function ack(ok: unknown) {
        if (ok === true) current.ack = true;
        if (final) live.delete(segment);
      }
      const send = () => runtime.sendMessage(message).then(ack);
      if (import.meta.env.BROWSER === 'firefox' && port) {
        const request = current.id + '/' + sequence;
        pending.set(request, ok => {
          pending.delete(request);
          if (ok === undefined) void send().catch(() => { if (final) live.delete(segment); });
          else ack(ok);
          if (ended && !pending.size) port?.disconnect();
        });
        try { port.postMessage({ ...message, request }); }
        catch { pending.get(request)?.(); }
      } else void send().catch(() => {
        if (final) void send().catch(() => live.delete(segment));
      });
    } catch { /* Invalid or closing document. */ }
  }
  runtime.onMessage.addListener(probe);
  window.addEventListener(event, receive, true);
  return true;
}

// Only consult this origin's finalized days after history consent. The worker
// tracks only the keys read by each decision. No extra writes.
export async function adaptiveLimit(origin: string, policy: OptimizationPolicy, keys: string[] = []) {
  const local = browser.storage.local;
  const mapping = originPrefix + origin, cycle = cycleKey(grant(policy));
  keys.push(mapping, cycle, consent);
  const data = await local.get([mapping, cycle]);
  const id = data[mapping], version = data[cycle];
  if (!sessionId(id)) return policy.ceiling ?? 1000;
  const names=dayKeys(id);
  keys.push(...names);
  const days = await local.get(names);
  const rows = [];
  for (const value of Object.values(days)) {
    const row = readDaily(value);
    if (row?.version === 3 && row.insight && !row.partial && !Object.keys(row.open).length) rows.push(row.insight);
  }
  return compare(rows, policy, sessionId(version) ? version : '', false, true).limit;
}

export async function prepareSummary(tabId: number, origin: string, policy?: OptimizationPolicy) {
  try {
    const token = await access(origin, policy);
    if (!token) return null;
    const [ready] = await browser.scripting.executeScript({
      // @ts-expect-error WXT does not enumerate generated public assets.
      target:{tabId},world:'MAIN',files:['journal.js'],
    });
    const event=ready?.result as string;
    if (!event) return null;
    const [frame] = await browser.scripting.executeScript({
      target: { tabId }, func: listenSummary, args: [origin, token.token, event, fields, token.identity ?? null],
    });
    return frame?.result ? event : null;
  } catch { return null; }
}

let lastPrunedDay = '';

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

export function limitCache(read=adaptiveLimit) {
  const cache=new Map<string,{keys:string[];value:ReturnType<typeof adaptiveLimit>}>();
  return {
    limitFor(origin:string, policy:OptimizationPolicy) {
      const key=origin+grant(policy)+day();
      const hit=cache.get(key);
      if(hit)return hit.value;
      if(cache.size>=8)cache.delete(cache.keys().next().value!);
      const keys:string[]=[];
      const value=read(origin,policy,keys).catch(error=>{
        if(cache.get(key)?.value===value)cache.delete(key);
        throw error;
      });
      cache.set(key,{keys,value});
      return value;
    },
    invalidate(changes:object) {
      for(const [key,row] of cache)
        if(row.keys.some(k=>Object.hasOwn(changes,k)))cache.delete(key);
    },
  };
}
