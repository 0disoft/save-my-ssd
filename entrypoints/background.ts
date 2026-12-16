import { migrate } from '../core/migration';
import { createDispatch } from '../core/dispatch';
import { webSite, type WebSite } from '../adapters/generic';
import { cycleKey, blockKey, grant, policies as catalog, policyFor } from '../core/registry';
import { type Settings, approvals, entries, keyFor, modeFor, savedMode, pauseKey, registration } from '../core/policies';
import { observePage, stage } from '../.generated/observer.js';
import { day, adaptiveLimit, changeHost, needsPrune, prepareSummary, persistBatch, type Receipt, pruneHistory, setHistory } from '../core/history';

const { storage: { local }, runtime, scripting, permissions } = browser;
const engine = import.meta.env.BROWSER;
const allowed = (site: WebSite) => permissions.contains({ origins: [site.pattern] });
async function policies() {
  if (!local.getKeys) return local.get(null);
  const keys = (await local.getKeys()).filter(k => k.startsWith('auto:') || k.startsWith('paused:'));
  return local.get(keys);
}
const list = async () => entries(await policies());

async function reconcile(removed: string[] = []) {
  const wanted = new Map<string, ReturnType<typeof registration>>();
  const settings = await policies();
  for (const site of entries(settings)) {
    if (removed.includes(site.pattern) || !await allowed(site)) {
      await local.remove(keyFor(site));
      if (settings[pauseKey(site)]) await local.remove(pauseKey(site));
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

async function update(origin: string, value: unknown, grants: unknown = []) {
  const site = webSite(origin);
  if (!site || site.origin !== origin || !Array.isArray(grants)) return false;
  const key = keyFor(site);
  if (value === 'revoke' || value === 'mismatch') {
    const stored = (await local.get(key))[key] as Settings | undefined;
    if (!stored?.grants?.length) return false;
    const changes: Record<string, unknown> = { [key]: { ...stored, grants: [] } };
    if (value === 'mismatch') for (const g of approvals(site, stored, engine)) changes[blockKey(g)] = 'mismatch';
    await local.set(changes);
    return true;
  }
  if (modeFor(value) !== value) return false;
  if (value === 'off') {
    await local.remove(key);
    await local.remove(pauseKey(site));
    await reconcile();
    if (!(await list()).some(other => other.pattern === site.pattern) && await allowed(site)) {
      await permissions.remove({ origins: [site.pattern] });
    }
    return true;
  }
  if (!await allowed(site)) return false;
  const previous = (await local.get(key))[key];
  const stored = { monitoring: value, grants, ...value === 'adaptive' && { timing: 2 } };
  if (JSON.stringify(approvals(site, stored, engine)) !== JSON.stringify(grants)) return false;
  if (grants.length && Object.values(await local.get(grants.map(blockKey))).some(Boolean)) return false;
  await local.set({ [key]: stored });
  try {
    await reconcile();
    const result = (await local.get(key))[key];
    return savedMode(site, result) === value && JSON.stringify(approvals(site, result, engine)) === JSON.stringify(grants);
  } catch {
    if (previous === undefined) await local.remove(key);
    else await local.set({ [key]: previous });
    if (previous === undefined && !(await list()).some(other => other.pattern === site.pattern)) {
      await permissions.remove({ origins: [site.pattern] });
    }
    throw Error('Registration failed');
  }
}

async function setPaused(origin: string, paused: boolean) {
  const site = webSite(origin);
  if (!site || site.origin !== origin || !await allowed(site)) return false;
  const key = keyFor(site);
  if (savedMode(site, (await local.get(key))[key]) === 'off') return false;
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
  const settings = await local.get([key, pauseKey(site), ...policy ? [blockKey(grant(policy))] : []]);
  const mode = savedMode(site, settings[key]);
  if (mode === 'off' || settings[pauseKey(site)]) return false;
  const pilot = policy && !settings[blockKey(grant(policy))] && approvals(site, settings[key], engine).includes(grant(policy)) && policy;
  if (!current()) return false;
  const summary = await prepareSummary(tabId, site.origin, policy);
  if (!current()) return false;
  let limit = summary && pilot && mode === 'adaptive' ? await limitFor(site.origin, pilot) : 1000;
  // Hold out one session in five. Draw in the worker, never the page.
  if (summary && pilot && mode === 'adaptive' && limit > 0 && Math.random() < .2) limit = -1;
  const token = await stage(scripting, tabId, site.origin);
  if (!current()) return false;
  await scripting.executeScript({
    target: { tabId }, world: 'MAIN', func: observePage,
    args: [site.host, 'start', pilot ? grant(pilot) : null, site.protocol, true, summary, mode !== 'detailed', token, mode === 'adaptive', limit],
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
  const block = policy && blockKey(grant(policy));
  const permitted = policy && block && approval === grant(policy) && !(await local.get(block))[block] &&
    (await scripting.executeScript({ target: { tabId }, func: watchLock, args: [block] }))[0]?.result;
  const event = tab.incognito ? null : await prepareSummary(tabId, origin, policy);
  const [frame] = await scripting.executeScript({
    target: { tabId }, world: 'MAIN', func: observePage,
    args: [site.host, command, policy && permitted ? grant(policy) : null, site.protocol, false, event, false, await stage(scripting, tabId, site.origin)],
  });
  return frame?.result ?? null;
}

let cached: { key: string; value: ReturnType<typeof adaptiveLimit> } | undefined;
async function limitFor(origin: string, policy: Parameters<typeof adaptiveLimit>[1]) {
  const key = origin + grant(policy) + day();
  if (cached?.key === key) return cached.value;
  const value = adaptiveLimit(origin, policy).catch(error => {
    if (cached?.value === value) cached = undefined;
    throw error;
  });
  cached = { key, value };
  return value;
}

function main() {
  browser.storage.onChanged?.addListener((_, area) => { if (area === 'local') cached = undefined; });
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
  const pending = new Map<number, object>();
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
    port.onMessage.addListener(message => {
      if (message?.type === 'summary-v1') handle(message, sender, ok => {
        try { port.postMessage([message.id, ok]); } catch { /* Document closed. */ }
      });
    });
  });
  runtime.onMessage.addListener(handle);
  function handle(message: any, sender: Browser.runtime.MessageSender, reply: (value: unknown) => void) {
    if (sender.id !== runtime.id || sender.tab?.incognito) return;
    if (sender.url === runtime.getURL('/popup.html') && message?.type === 'manual-start' &&
        Number.isInteger(message.tabId) && ['start', 'compare'].includes(message.command)) {
      void enqueue(() => manualStart(message.tabId, message.origin, message.command, message.approval),
        'tab:' + message.tabId).then(reply);
      return true;
    }
    const tabId = sender.tab?.id;
    const options = sender.url?.split('#')[0] === runtime.getURL('/options.html');
    if (options && message?.type === 'unlock' && catalog.some(p => p.browser === engine && grant(p) === message.approval)) {
      void enqueue(async () => {
        const key = blockKey(message.approval);
        if (!(await local.get(key))[key]) return false;
        await local.set({ [cycleKey(message.approval)]: crypto.randomUUID() });
        await local.remove(key);
        return true;
      }).then(reply);
      return true;
    }
    if (options && message?.type === 'pause' && typeof message.origin === 'string' && typeof message.paused === 'boolean') {
      void enqueue(() => setPaused(message.origin, message.paused)).then(reply);
      return true;
    }
    if (message?.type === 'summary-v1' && sender.frameId === 0 && sender.url && tabId != null) {
      const url = sender.url;
      const site = webSite(url);
      if (!site) return;
      const { token, date, final, identity, id, totals, acknowledged, extra } = message;
      const report: Receipt = { id, totals, acknowledged, extra };
      const policy = policyFor(url, engine);
      const key = JSON.stringify([site.origin, policy && grant(policy), token, date, identity, final]);
      if (final !== true || !group || group.key !== key || group.reports.length >= 16) {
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
    if (options && message?.type === 'recover') {
      void enqueue(async () => {
        ready = false;
        await migrate(true);
        ready = true;
        await reconcile();
        return true;
      }).then(reply);
      return true;
    }
    if (options && message?.type === 'host-history' && ['delete', 'exclude', 'allow'].includes(message.action)) {
      void enqueue(() => changeHost(message.host, message.action)).then(reply);
      return true;
    }
    if (options && message?.type === 'history' && ['enable', 'disable', 'clear', 'prune'].includes(message.action)) {
      void enqueue(() => message.action === 'prune' ? pruneHistory() : setHistory(message.action)).then(reply);
      return true;
    }
    if (message?.type === 'auto-start' && sender.frameId === 0 && sender.url && tabId != null) {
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
    if (message?.type === 'set-mode' && (options || sender.url === runtime.getURL('/popup.html')) &&
        typeof message.origin === 'string') {
      void enqueue(() => update(message.origin, message.mode, message.grants)).then(reply);
      return true;
    }
  }
}

export default defineBackground({ type: 'module', main });
