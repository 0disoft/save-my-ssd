import { createDispatch } from '../core/dispatch';
import { webSite, type WebSite } from '../adapters/generic';
import { draftRule, supportsPilot } from '../adapters/chatgpt';
import { approvedMode, entries, keyFor, modeFor, savedMode, pauseKey, registration } from '../core/policies';
import { observe } from '../core/observer';
import { changeHost, prepareSummary, saveSummary, pruneHistory, setHistory } from '../core/history';

const engine = import.meta.env.BROWSER;
const allowed = (site: WebSite) => browser.permissions.contains({ origins: [site.pattern] });
async function policies() {
  const local = browser.storage.local;
  if (!local.getKeys) return local.get(null);
  const keys = (await local.getKeys()).filter(k => k.startsWith('auto:') || k.startsWith('paused:'));
  return local.get(keys);
}
const list = async () => entries(await policies(), engine);

async function reconcile(removed: string[] = []) {
  const wanted = new Map<string, ReturnType<typeof registration>>();
  const settings = await policies();
  for (const site of entries(settings, engine)) {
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

async function update(origin: string, value: unknown) {
  const site = webSite(origin);
  if (!site || site.origin !== origin || modeFor(site, value, engine) !== value) return false;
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
  const stored = value === 'optimize' ? approvedMode : value;
  await browser.storage.local.set({ [key]: stored });
  try {
    await reconcile();
    return (await browser.storage.local.get(key))[key] === stored;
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
  if (savedMode(site, (await browser.storage.local.get(key))[key], engine) === 'off') return false;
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
  const settings = await browser.storage.local.get([key, pauseKey(site)]);
  const mode = savedMode(site, settings[key], engine);
  if (mode === 'off' || settings[pauseKey(site)]) return false;
  const pilot = mode === 'optimize' && supportsPilot(url, engine);
  if (!current()) return false;
  const summary = await prepareSummary(tabId, site.origin);
  if (!current()) return false;
  await browser.scripting.executeScript({
    target: { tabId }, world: 'MAIN', func: observe,
    args: [site.host, 'start', pilot ? draftRule : null, site.protocol, true, summary, mode === 'diagnose'],
  });
  return true;
}

// Share one packaged engine between toolbar starts and automatic starts.
async function manualStart(tabId: number, origin: string, command: 'start' | 'compare', enable: boolean) {
  const tab = await browser.tabs.get(tabId);
  const site = tab.url && webSite(tab.url);
  if (!site || !tab.active || site.origin !== origin) return null;
  const rule = enable && supportsPilot(tab.url!, engine) ? draftRule : null;
  const event = tab.incognito ? null : await prepareSummary(tabId, origin);
  const [frame] = await browser.scripting.executeScript({
    target: { tabId }, world: 'MAIN', func: observe,
    args: [site.host, command, rule, site.protocol, false, event],
  });
  return frame?.result ?? null;
}

export default defineBackground(() => {
  const enqueue = createDispatch();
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
      void enqueue(() => manualStart(message.tabId, message.origin, message.command, message.enable === true),
        'tab:' + message.tabId).then(reply);
      return true;
    }
    const tabId = sender.tab?.id;
    const options = sender.url === browser.runtime.getURL('/options.html');
    if (options && message?.type === 'pause' && typeof message.origin === 'string' && typeof message.paused === 'boolean') {
      void enqueue(() => setPaused(message.origin, message.paused)).then(reply);
      return true;
    }
    if (message?.type === 'summary' && sender.frameId === 0 && sender.url && tabId != null) {
      const url = sender.url;
      if (!webSite(url)) return;
      void enqueue(() => saveSummary(url, message.token, message.totals, message.id,
        message.date, message.final, message.acknowledged, message.extra, engine), 'history:' + new URL(url).hostname).then(reply);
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
      void enqueue(() => update(message.origin, message.mode)).then(reply);
      return true;
    }
  });
});
