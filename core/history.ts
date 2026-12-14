import { include, validExtra } from './impact.ts';
import { supportsPilot } from '../adapters/chatgpt.ts';
import { webSite } from '../adapters/generic.ts';
import { fields, mergeDaily, sessionId, validTotals } from './daily.ts';

export const consent = 'historyConsent';
export const excludePrefix = 'exclude:';
const epoch = (host: string) => 'epoch:' + host;
async function access(host: string) {
  const key = excludePrefix + host;
  const settings = await browser.storage.local.get([consent, key]);
  const token = settings[consent];
  if (settings[key] || typeof token !== 'string' || !token) return null;
  const generation = (await browser.storage.session?.get(epoch(host)))?.[epoch(host)];
  return generation ? token + '/' + generation : token;
}

export const dailyPrefix = 'daily:';
// Calendar days on the device, including the current day.
export function day(offset = 0, now = new Date()) {
  const d = new Date(now.getFullYear(), now.getMonth(), now.getDate() + offset);
  return [d.getFullYear(), String(d.getMonth() + 1).padStart(2, '0'), String(d.getDate()).padStart(2, '0')].join('-');
}

export function recent(key: string, now = new Date()) {
  const date = key.slice(dailyPrefix.length, dailyPrefix.length + 10);
  return key.startsWith(dailyPrefix) && date >= day(-29, now) && date <= day(0, now);
}

// Serialized into the isolated world. Keep consent and session identity out of MAIN.
function listenSummary(origin: string, token: string, event: string, id: string, keys: readonly string[]) {
  if (location.origin !== origin || window !== top) return false;
  const api = globalThis as unknown as { browser?: typeof browser; chrome: typeof browser };
  const runtime = (api.browser ?? api.chrome).runtime;
  let date = '';
  let acknowledged = false;
  function receive(e: Event) {
    const payload = (e as CustomEvent).detail;
    if (typeof payload !== 'string' || payload.length > 768) return;
    try {
      const final = payload.startsWith('F');
      if (final) window.removeEventListener(event, receive, true);
      if (payload.length === 1) return;
      const { inputs, writes, idle, ...totals } = JSON.parse(payload.slice(1));
      const extra = final ? { inputs, writes, idle } : undefined;
      if (extra && !Object.values(extra).every(Number.isSafeInteger)) return;
      if (!totals || Object.keys(totals).length !== keys.length ||
          !keys.every(k => Number.isSafeInteger(totals[k]))) return;
      if (!date) {
        const d = new Date();
        date = [d.getFullYear(), String(d.getMonth() + 1).padStart(2, '0'), String(d.getDate()).padStart(2, '0')].join('-');
      }
      void runtime.sendMessage({ type: 'summary', token, totals, id, date, final, acknowledged, extra })
        .then(ok => { if (ok === true) acknowledged = true; }).catch(() => {});
    } catch { /* The document or extension may already be closing. */ }
  }
  window.addEventListener(event, receive, true);
  return true;
}

export async function prepareSummary(tabId: number, origin: string) {
  try {
    const token = await access(new URL(origin).hostname);
    if (typeof token !== 'string' || !token) return null;
    const event = 'sms-' + crypto.randomUUID();
    const [frame] = await browser.scripting.executeScript({
      target: { tabId }, func: listenSummary, args: [origin, token, event, crypto.randomUUID(), fields],
    });
    return frame?.result ? event : null;
  } catch { return null; }
}

let lastPrunedDay = '';

export async function saveSummary(url: string, token: unknown, totals: unknown,
  id: unknown, date: unknown, final: unknown, acknowledged: unknown = false, extra?: unknown, engine = '') {
  const site = webSite(url);
  if (!site || !validTotals(totals) || typeof token !== 'string' || !token) return false;
  if (!sessionId(id) || typeof final !== 'boolean' || typeof acknowledged !== 'boolean' || typeof date !== 'string' ||
      !/^\d{4}-\d{2}-\d{2}$/.test(date) || !recent(dailyPrefix + date)) return false;
  const today = day();
  const host = new URL(site.origin).hostname;
  if (await access(host) !== token) return false;
  const key = dailyPrefix + date + ':' + host;
  const settings = await browser.storage.local.get(key);
  if (lastPrunedDay !== today) await pruneHistory();
  const next = mergeDaily(settings[key], id, totals, final, acknowledged);
  if (!next) return false;
  if (final && validExtra(extra, totals)) {
    next.insight = include(next.insight, totals, extra, supportsPilot(url, engine));
  }
  await browser.storage.local.set({ [key]: next });
  return true;
}

export async function pruneHistory(clear = false) {
  const now = new Date();
  const local = browser.storage.local;
  const all = local.getKeys ? await local.getKeys() : Object.keys(await local.get(null));
  const keys = all.filter(k =>
    k.startsWith(dailyPrefix) && (clear || !recent(k, now)));
  if (keys.length) await browser.storage.local.remove(keys);
  lastPrunedDay = day(0, now);
}

export async function setHistory(action: 'enable' | 'disable' | 'clear') {
  const enabled = (await browser.storage.local.get(consent))[consent];
  if (action === 'enable' && enabled) return true;
  if (action === 'disable' || !enabled && action === 'clear') await browser.storage.local.remove(consent);
  else await browser.storage.local.set({ [consent]: crypto.randomUUID() });
  if (action !== 'enable') await pruneHistory(true);
  return true;
}

export async function changeHost(host: string, action: 'delete' | 'exclude' | 'allow') {
  if (typeof host !== 'string' || !host || !URL.canParse('https://' + host) ||
      new URL('https://' + host).hostname !== host || host.includes('*')) return false;
  const local = browser.storage.local;
  const key = excludePrefix + host;
  if (action === 'allow') {
    await local.remove(key);
    return true;
  }
  // Rotate before deleting. The host-specific token lasts only for this browser session.
  await browser.storage.session.set({ [epoch(host)]: crypto.randomUUID() });
  if (action === 'exclude') await local.set({ [key]: true });
  const keys = local.getKeys ? await local.getKeys() : Object.keys(await local.get(null));
  const remove = keys.filter(k => k.startsWith(dailyPrefix) && k.slice(dailyPrefix.length + 11) === host);
  if (remove.length) await local.remove(remove);
  return true;
}
