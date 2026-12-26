import {dshResume,usesDsh} from '../core/dsh-resume';
declare const __DSH__: boolean;
import { hasExperiment } from '../core/catalog';
import { migrate } from '../core/migration';
import { createDispatch } from '../core/dispatch';
import { webSite, type WebSite } from '../adapters/generic';
import { cycleKey, blockKey, grant, policies as catalog, policyFor } from '../core/registry';
import { type Settings, adaptiveTimingVersion, approvals, entries, readSiteSettings, keyFor, modeFor, savedMode, pauseKey, registration } from '../core/policies';
import { observePage, stage } from '../.generated/observer.js';
import { validTotals } from '../core/daily';
import { limitCache, changeHost, needsPrune, prepareSummary, persistBatch, finalBatchLimit, type Receipt, pruneHistory, setHistory } from '../core/history';

const { storage: { local }, runtime, scripting, permissions } = browser;
const engine = import.meta.env.BROWSER;
const allowed = (site: Pick<WebSite,'pattern'>) => permissions.contains({ origins: [site.pattern] });
const read = async (key: string) => (await local.get(key))[key];

async function reconcile(removed: string[] = []) {
  const wanted = new Map<string, ReturnType<typeof registration>>();
  const settings = await readSiteSettings();
  for (const site of entries(settings)) {
    if (removed.includes(site.pattern) || !await allowed(site)) {
      await local.remove([keyFor(site),pauseKey(site)]);
      continue;
    }
    if (settings[pauseKey(site)]) continue;
    const script = registration(site);
    wanted.set(script.id, script);
  }
  const current = await scripting.getRegisteredContentScripts();
  for (const script of current) {
    if (!script.id.startsWith('sms-')) continue;
    if (wanted.delete(script.id)) continue;
    await scripting.unregisterContentScripts({ ids: [script.id] });
  }
  for (const script of wanted.values()) await scripting.registerContentScripts([script]);
}

function exactSite(origin: string) {
  const site = webSite(origin);
  return site?.origin === origin ? site : undefined;
}
async function release(site: Pick<WebSite,'pattern'>) {
  return entries(await readSiteSettings()).some(other => other.pattern === site.pattern) ||
    (__DSH__ && await usesDsh(site.pattern)) || !await allowed(site) || permissions.remove({ origins: [site.pattern] });
}

async function update(origin: string, value: unknown, grants: unknown = []) {
  const site = exactSite(origin);
  if (!site || !Array.isArray(grants)) return false;
  const key = keyFor(site);
  if (value === 'revoke' || value === 'mismatch') {
    const stored = await read(key) as Settings | undefined;
    if (!stored?.grants?.length) return false;
    const changes: Record<string, unknown> = { [key]: { ...stored, grants: [] } };
    if (value === 'mismatch') for (const g of approvals(site, stored, engine)) changes[blockKey(g)] = 'mismatch';
    await local.set(changes);
    return true;
  }
  const mode = modeFor(value);
  if (mode !== value) return false;
  if (mode === 'off') {
    await local.remove([key,pauseKey(site)]);
    // Registration cleanup can fail independently of returning the host grant.
    let released;
    try { await reconcile(); }
    finally { released = await release(site); }
    return released;
  }
  if (!await allowed(site)) return false;
  const previous = await read(key);
  const stored: Settings = { grants, monitoring: mode, ...mode === 'adaptive' && { timing: adaptiveTimingVersion } };
  const encode = JSON.stringify;
  if (encode(approvals(site, stored, engine)) !== encode(grants)) return false;
  if (grants.length && Object.values(await local.get(grants.map(blockKey))).some(Boolean)) return false;
  let written = false;
  try {
    if (encode(previous) !== encode(stored)) {
      await local.set({ [key]: stored });
      written = true;
    }
    await reconcile();
    const result = await read(key);
    return savedMode(site, result) === mode && encode(approvals(site, result, engine)) === encode(grants);
  } catch {
    if (previous === undefined) {
      if (written) await local.remove(key);
      await release(site);
    } else if (written) await local.set({ [key]: previous });
    return false;
  }
}

async function setPaused(origin: string, paused: boolean) {
  const site = exactSite(origin);
  if (!site || !await allowed(site)) return false;
  const key = keyFor(site);
  if (savedMode(site, await read(key)) === 'off') return false;
  if (paused) await local.set({ [pauseKey(site)]: true });
  else await local.remove(pauseKey(site));
  try {
    await reconcile();
    return true;
  } catch {
    await local.set({ [pauseKey(site)]: true });
    return false;
  }
}

async function start(url: string, tabId: number, current: () => boolean) {
  const site = webSite(url);
  if (!site || !await allowed(site)) return false;
  const key = keyFor(site);
  const policy = policyFor(url, engine);
  const id = policy && grant(policy);
  const settings = await local.get([key, pauseKey(site), ...id ? [blockKey(id)] : []]);
  const mode = savedMode(site, settings[key]);
  if (mode === 'off' || settings[pauseKey(site)]) return false;
  const pilot = id && !settings[blockKey(id)] && approvals(site, settings[key], engine).includes(id) && policy;
  if (!current()) return false;
  const summary = await prepareSummary(tabId, site.origin, policy);
  if (!current()) return false;
  const adaptive=mode==='adaptive';
  let limit = pilot && pilot.ceiling || 1000;
  // Hold out one session in five. Draw in the worker, never the page.
  if (summary && pilot && adaptive) {
    limit = await limitFor(site.origin, pilot);
    if (limit > 0 && Math.random() < .2) limit = -1;
  }
  const token = await stage(scripting, tabId, site.origin);
  if (!current()) return false;
  await scripting.executeScript({
    target: { tabId }, world: 'MAIN', func: observePage,
    args: [site.host, 'start', pilot ? id : null, site.protocol, true, summary, mode !== 'detailed', token, adaptive, limit],
  });
  return true;
}

// A manual pilot can outlive the toolbar and may have no history listener.
function watchLock(key: string) {
  const api = globalThis as unknown as { browser?: typeof browser; chrome: typeof browser };
  const ext = api.browser ?? api.chrome;
  if (!Reflect.has(globalThis, key)) {
    ext.storage.onChanged.addListener((changes, area) => {
      if (area === 'local' && changes[key]?.newValue) window.dispatchEvent(new Event('save-my-ssd:lock'));
    });
    Reflect.set(globalThis, key, true);
  }
  return true;
}

// Share one packaged engine between toolbar starts and automatic starts.
async function manualStart(tabId: number, origin: string, command: 'start' | 'compare', approval: unknown) {
  const tab = await browser.tabs.get(tabId);
  const site = tab.url && webSite(tab.url);
  if (!site || !tab.active || site.origin !== origin) return null;
  const policy = policyFor(tab.url!, engine);
  const id = policy && grant(policy);
  const block = id && blockKey(id);
  const permitted = (!hasExperiment || !policy?.experimental) && block && approval === id && !(await local.get(block))[block] &&
    (await scripting.executeScript({ target: { tabId }, func: watchLock, args: [block] }))[0]?.result;
  const event = tab.incognito ? null : await prepareSummary(tabId, origin, policy);
  const [frame] = await scripting.executeScript({
    target: { tabId }, world: 'MAIN', func: observePage,
    args: [site.host, command, permitted ? id : null, site.protocol, false, event, false, await stage(scripting, tabId, site.origin)],
  });
  return frame?.result ?? null;
}

const {limitFor,invalidate}=limitCache();

function main() {
  browser.storage.onChanged?.addListener((changes, area) => { if (area === 'local') invalidate(changes); });
  const dispatch = createDispatch();
  let group: { key: string; reports: Receipt[]; done: Promise<unknown> } | undefined;
  let ready = false;
  const enqueue = (work: () => Promise<unknown>, key?: string) => {
    group = undefined;
    return dispatch(async () => {
      if (!ready) { await migrate(); ready = true; }
      return work();
    }, key);
  };
  if (__DSH__) dshResume(enqueue,pattern=>release({pattern}));
  const pending = new Map<number | string, object>();
  // MV3 workers can be recreated without onStartup. Repair registrations before
  // handling the first request, including after an interrupted settings change.
  let restoring = false;
  const restore = () => {
    if (restoring) return;
    restoring = true;
    void enqueue(reconcile).finally(() => { restoring = false; });
  };
  restore();
  const startup = () => { restore(); void enqueue(() => pruneHistory()); };
  runtime.onInstalled.addListener(startup);
  runtime.onStartup.addListener(startup);
  permissions.onRemoved.addListener(change => { void enqueue(() => reconcile(change.origins)); });
  if (import.meta.env.BROWSER === 'firefox') runtime.onConnect?.addListener(port => {
    const sender = port.sender;
    if (port.name !== 'summary-v1' || !sender) return;
    // A cancelled navigation or a port disconnect alone cannot finalize a receipt.
    // Only recover a stored, settled checkpoint immediately after trusted beforeunload.
    let checkpoint: Receipt | undefined;
    let departure = -Infinity;
    port.onDisconnect.addListener(() => {
      if (!checkpoint || performance.now() - departure > 1000) return;
      const { totals } = checkpoint;
      if (!validTotals(totals) || totals.completed + totals.failures !== totals.calls) return;
      handle({ ...checkpoint, final: true, acknowledged: true, extra: undefined,
        totals: { ...totals, limited: 1 } }, sender, () => {});
    });
    port.onMessage.addListener(message => {
      if (message === 'departing') { departure = performance.now(); return; }
      if (message?.type !== 'summary-v1') return;
      if (message.final === false) checkpoint = message;
      else if (message.id === checkpoint?.id) checkpoint = undefined;
      handle(message, sender, ok => {
        try { port.postMessage([message.request, ok]); } catch { /* Document closed. */ }
      });
    });
  });
  runtime.onMessage.addListener(handle);
  function handle(message: any, sender: Browser.runtime.MessageSender, reply: (value: unknown) => void) {
    if (!message || sender.id !== runtime.id || sender.tab?.incognito) return;
    const { type, origin, approval } = message;
    const popup = sender.url === runtime.getURL('/popup.html');
    if (popup && type === 'manual-start' &&
        Number.isInteger(message.tabId) && ['start', 'compare'].includes(message.command)) {
      void enqueue(() => manualStart(message.tabId, origin, message.command, approval),
        'tab:' + message.tabId).then(reply);
      return true;
    }
    const tabId = sender.tab?.id;
    const options = sender.url?.split('#')[0] === runtime.getURL('/options.html');
    if (options && type === 'unlock' && catalog.some(p => p.browser === engine && grant(p) === approval)) {
      void enqueue(async () => {
        const key = blockKey(approval);
        if (!await read(key)) return false;
        await local.set({ [cycleKey(approval)]: crypto.randomUUID() });
        await local.remove(key);
        return true;
      }).then(reply);
      return true;
    }
    if (options && type === 'pause' && typeof origin === 'string' && typeof message.paused === 'boolean') {
      void enqueue(() => setPaused(origin, message.paused)).then(reply);
      return true;
    }
    if (type === 'summary-v1' && sender.frameId === 0 && sender.url && tabId != null) {
      const url = sender.url;
      const site = webSite(url);
      if (!site) return;
      const { token, date, final, identity, id, totals, acknowledged, extra } = message;
      const report: Receipt = { id, totals, acknowledged, extra };
      const policy = policyFor(url, engine);
      const key = JSON.stringify([site.origin, policy && grant(policy), token, date, identity, final]);
      if (final !== true || !group || group.key !== key || group.reports.length >= finalBatchLimit) {
        if (needsPrune()) void enqueue(() => pruneHistory());
        const reports: Receipt[] = [];
        const done = enqueue(async () => {
          // Reserve the dispatch lane immediately. Never cross another queued job.
          if (final && group?.reports === reports) await new Promise(resolve => setTimeout(resolve, 16));
          if (group?.reports === reports) group = undefined;
          return persistBatch(url, token, date, final, engine, tabId, identity, reports);
        }, final && policy ? undefined : 'history:' + site.origin);
        group = { key, reports, done };
      }
      group.reports.push(report);
      void group.done.then(ok => reply(!!ok && !!report.accepted));
      return true;
    }
    if (options && type === 'recover') {
      pending.clear();
      void enqueue(async () => {
        ready = false;
        await migrate(true);
        ready = true;
        await reconcile();
        return true;
      }).then(reply);
      return true;
    }
    if (options && type === 'host-history' && ['delete', 'exclude', 'allow'].includes(message.action)) {
      void enqueue(() => changeHost(message.host, message.action)).then(reply);
      return true;
    }
    if (options && type === 'history' && ['enable', 'disable', 'clear', 'prune'].includes(message.action)) {
      void enqueue(() => message.action === 'prune' ? pruneHistory() : setHistory(message.action)).then(reply);
      return true;
    }
    if (type === 'auto-start' && sender.frameId === 0 && sender.url && tabId != null) {
      const url = sender.url;
      const ticket = {};
      pending.set(tabId, ticket);
      const current = () => pending.get(tabId) === ticket;
      void enqueue(() => start(url, tabId, current), 'tab:' + tabId).then(ok => {
        if (current()) pending.delete(tabId);
        reply(ok);
      });
      return true;
    }
    if ((options || popup) && typeof origin === 'string') {
      const { mode, grants } = message;
      const save = () => enqueue(() => update(origin, mode, grants)).then(reply);
      if (engine === 'chrome' && type === 'allow' && !options) {
        const site = exactSite(origin);
        if (!site || modeFor(mode) === 'off') return;
        // Keep the native prompt outside the dispatch barrier. Closing the
        // popup cannot cancel a grant, but a newer settings action supersedes it.
        const request = permissions.request({origins:[site.pattern]});
        pending.set(origin, request);
        void request.catch(() => false).then(ok => {
          if (pending.get(origin) !== request) return reply(false);
          pending.delete(origin);
          if (ok) save();
          else reply(null);
        });
      } else if (type === 'set-mode') {
        pending.delete(origin);
        void save();
      } else return;
      return true;
    }
  }
}

export default defineBackground({ type: 'module', main });
