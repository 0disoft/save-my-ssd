import { webSite, type WebSite } from '../adapters/generic';
import { draftRule, supportsPilot } from '../adapters/chatgpt';
import { entries, keyFor, modeFor, registration } from '../core/policies';
import { observe } from '../core/observer';

const engine = import.meta.env.BROWSER;
const allowed = (site: WebSite) => browser.permissions.contains({ origins: [site.pattern] });
const list = async () => entries(await browser.storage.local.get(null), engine);

async function reconcile(removed: string[] = []) {
  const wanted = new Map<string, ReturnType<typeof registration>>();
  for (const site of await list()) {
    if (removed.includes(site.pattern) || !await allowed(site)) {
      await browser.storage.local.remove(keyFor(site));
      continue;
    }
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
    await reconcile();
    if (!(await list()).some(other => other.pattern === site.pattern) && await allowed(site)) {
      await browser.permissions.remove({ origins: [site.pattern] });
    }
    return true;
  }
  if (!await allowed(site)) return false;
  const previous = (await browser.storage.local.get(key))[key];
  await browser.storage.local.set({ [key]: value });
  try {
    await reconcile();
    return (await browser.storage.local.get(key))[key] === value;
  } catch {
    if (previous === undefined) await browser.storage.local.remove(key);
    else await browser.storage.local.set({ [key]: previous });
    if (previous === undefined && !(await list()).some(other => other.pattern === site.pattern)) {
      await browser.permissions.remove({ origins: [site.pattern] });
    }
    throw Error('Registration failed');
  }
}

async function start(url: string, tabId: number) {
  const site = webSite(url);
  if (!site || !await allowed(site)) return false;
  const key = keyFor(site);
  const mode = modeFor(site, (await browser.storage.local.get(key))[key], engine);
  if (mode === 'off') return false;
  const pilot = mode === 'optimize' && supportsPilot(url, engine);
  await browser.scripting.executeScript({
    target: { tabId }, world: 'MAIN', func: observe,
    args: [site.host, 'start', pilot ? draftRule : null, site.protocol, true],
  });
  return true;
}

export default defineBackground(() => {
  // Serialize permission changes, settings and starts across simultaneous tabs.
  let tail = Promise.resolve();
  const enqueue = (work: () => Promise<unknown>) => {
    const next = tail.then(work).catch(() => false);
    tail = next.then(() => {});
    return next;
  };
  browser.runtime.onInstalled.addListener(() => { void enqueue(reconcile); });
  browser.runtime.onStartup.addListener(() => { void enqueue(reconcile); });
  browser.permissions.onRemoved.addListener(change => { void enqueue(() => reconcile(change.origins)); });
  browser.runtime.onMessage.addListener((message, sender, reply) => {
    if (sender.id !== browser.runtime.id || sender.tab?.incognito) return;
    const tabId = sender.tab?.id;
    if (message?.type === 'auto-start' && sender.frameId === 0 && sender.url && tabId != null) {
      const url = sender.url;
      void enqueue(() => start(url, tabId)).then(reply);
      return true;
    }
    if (message?.type === 'set-mode' && sender.url === browser.runtime.getURL('/popup.html') &&
        typeof message.origin === 'string') {
      void enqueue(() => update(message.origin, message.mode)).then(reply);
      return true;
    }
  });
});
