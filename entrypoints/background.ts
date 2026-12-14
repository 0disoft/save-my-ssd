import { migrate } from '../core/migration';
import { createDispatch } from '../core/dispatch';
import { webSite, type WebSite } from '../adapters/generic';
import { blockKey, grant, policies as catalog, policyFor } from '../core/registry';
import { approvals, entries, keyFor, modeFor, savedMode, pauseKey, registration } from '../core/policies';
import { observe } from '../core/observer';
import { changeHost, needsPrune, prepareSummary, saveSummary, pruneHistory, setHistory } from '../core/history';

const engine = import.meta.env.BROWSER;
const allowed = (site: WebSite) => browser.permissions.contains({ origins: [site.pattern] });
async function policies() {
  const local = browser.storage.local;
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
      await browser.storage.local.remove(keyFor(site));
      if (settings[pauseKey(site)]) await browser.storage.local.remove(pauseKey(site));
      continue;
    }
    if (settings[pauseKey(site)]) continue;
    const script = registration(site);
    wanted.set(script.id, script);
  }
  const current = await browser.scripting.getRegisteredContentScripts();
  for (const script of current) {
    if (!script.id.startsWith('sms-')) continue;
    if (wanted.delete(script.id)) continue;
    await browser.scripting.unregisterContentScripts({ ids: [script.id] });
  }
  for (const script of wanted.values()) await browser.scripting.registerContentScripts([script]);
}

async function update(origin: string, value: unknown, grants: unknown = []) {
  const site = webSite(origin);
  if (!site || site.origin !== origin || modeFor(value) !== value || !Array.isArray(grants)) return false;
  const key = keyFor(site);
  if (value === 'off') {
    await browser.storage.local.remove(key);
    await browser.storage.local.remove(pauseKey(site));
    await reconcile();
    if (!(await list()).some(other => other.pattern === site.pattern) && await allowed(site)) {
      await browser.permissions.remove({ origins: [site.pattern] });
    }
    return true;
  }
  if (!await allowed(site)) return false;
  const previous = (await browser.storage.local.get(key))[key];
  const stored = { monitoring: value, grants };
  if (JSON.stringify(approvals(site, stored, engine)) !== JSON.stringify(grants)) return false;
  if (grants.length && Object.values(await browser.storage.local.get(grants.map(blockKey))).some(Boolean)) return false;
  await browser.storage.local.set({ [key]: stored });
  try {
    await reconcile();
    const result = (await browser.storage.local.get(key))[key];
    return savedMode(site, result) === value && JSON.stringify(approvals(site, result, engine)) === JSON.stringify(grants);
  } catch {
    if (previous === undefined) await browser.storage.local.remove(key);
    else await browser.storage.local.set({ [key]: previous });
    if (previous === undefined && !(await list()).some(other => other.pattern === site.pattern)) {
      await browser.permissions.remove({ origins: [site.pattern] });
    }
    throw Error('Registration failed');
  }
}

async function setPaused(origin: string, paused: boolean) {
  const site = webSite(origin);
  if (!site || site.origin !== origin || !await allowed(site)) return false;
  const key = keyFor(site);
  if (savedMode(site, (await browser.storage.local.get(key))[key]) === 'off') return false;
  if (paused) await browser.storage.local.set({ [pauseKey(site)]: true });
  else await browser.storage.local.remove(pauseKey(site));
  try {
    await reconcile();
    return true;
  } catch {
    await browser.storage.local.set({ [pauseKey(site)]: true });
    return false;
  }
}

async function start(url: string, tabId: number, current: () => boolean) {
  const site = webSite(url);
  if (!site || !await allowed(site)) return false;
  const key = keyFor(site);
  const policy = policyFor(url, engine);
  const settings = await browser.storage.local.get([key, pauseKey(site), ...policy ? [blockKey(grant(policy))] : []]);
  const mode = savedMode(site, settings[key]);
  if (mode === 'off' || settings[pauseKey(site)]) return false;
  const pilot = policy && !settings[blockKey(grant(policy))] && approvals(site, settings[key], engine).includes(grant(policy)) && policy;
  if (!current()) return false;
  const summary = await prepareSummary(tabId, site.origin);
  if (!current()) return false;
  await browser.scripting.executeScript({
    target: { tabId }, world: 'MAIN', func: observe,
    args: [site.host, 'start', pilot ? grant(pilot) : null, site.protocol, true, summary, mode === 'diagnose'],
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
  const permitted = policy && block && approval === grant(policy) && !(await browser.storage.local.get(block))[block] &&
    (await browser.scripting.executeScript({ target: { tabId }, func: watchLock, args: [block] }))[0]?.result;
  const event = tab.incognito ? null : await prepareSummary(tabId, origin);
  const [frame] = await browser.scripting.executeScript({
    target: { tabId }, world: 'MAIN', func: observe,
    args: [site.host, command, policy && permitted ? grant(policy) : null, site.protocol, false, event],
  });
  return frame?.result ?? null;
}

function main() {
  const dispatch = createDispatch();
  let ready = false;
  const enqueue = (work: () => Promise<unknown>, key?: string) => dispatch(async () => {
    if (!ready) { await migrate(); ready = true; }
    return work();
  }, key);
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
  browser.runtime.onInstalled.addListener(startup);
  browser.runtime.onStartup.addListener(startup);
  browser.permissions.onRemoved.addListener(change => { void enqueue(() => reconcile(change.origins)); });
  browser.runtime.onMessage.addListener((message, sender, reply) => {
    if (sender.id !== browser.runtime.id || sender.tab?.incognito) return;
    if (sender.url === browser.runtime.getURL('/popup.html') && message?.type === 'manual-start' &&
        Number.isInteger(message.tabId) && ['start', 'compare'].includes(message.command)) {
      void enqueue(() => manualStart(message.tabId, message.origin, message.command, message.approval),
        'tab:' + message.tabId).then(reply);
      return true;
    }
    const tabId = sender.tab?.id;
    const options = sender.url?.split('#')[0] === browser.runtime.getURL('/options.html');
    if (options && message?.type === 'unlock' && catalog.some(p => p.browser === engine && grant(p) === message.approval)) {
      void enqueue(async () => {
        await browser.storage.local.remove(blockKey(message.approval));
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
      if (!webSite(url)) return;
      if (needsPrune()) void enqueue(() => pruneHistory());
      void enqueue(() => saveSummary(url, message.token, message.totals, message.id,
        message.date, message.final, message.acknowledged, message.extra, engine), message.final && policyFor(url, engine) ? undefined : 'history:' + new URL(url).hostname).then(reply);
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
    if (message?.type === 'set-mode' && (options || sender.url === browser.runtime.getURL('/popup.html')) &&
        typeof message.origin === 'string') {
      void enqueue(() => update(message.origin, message.mode, message.grants)).then(reply);
      return true;
    }
  });
}

export default defineBackground({ type: 'module', main });
