import { webSite } from '../adapters/generic.ts';
import { fields, mergeDaily, sessionId, validTotals } from './daily.ts';

export const consent = 'historyConsent';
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
    if (typeof payload !== 'string' || payload.length > 640) return;
    try {
      const final = payload.startsWith('F');
      if (final) window.removeEventListener(event, receive, true);
      if (payload.length === 1) return;
      const totals = JSON.parse(payload.slice(1));
      if (!totals || Object.keys(totals).length !== keys.length ||
          !keys.every(k => Number.isSafeInteger(totals[k]))) return;
      if (!date) {
        const d = new Date();
        date = [d.getFullYear(), String(d.getMonth() + 1).padStart(2, '0'), String(d.getDate()).padStart(2, '0')].join('-');
      }
      void runtime.sendMessage({ type: 'summary', token, totals, id, date, final, acknowledged })
        .then(ok => { if (ok === true) acknowledged = true; }).catch(() => {});
    } catch { /* The document or extension may already be closing. */ }
  }
  window.addEventListener(event, receive, true);
  return true;
}

export async function prepareSummary(tabId: number, origin: string) {
  try {
    const token = (await browser.storage.local.get(consent))[consent];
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
  id: unknown, date: unknown, final: unknown, acknowledged: unknown = false) {
  const site = webSite(url);
  if (!site || !validTotals(totals) || typeof token !== 'string' || !token) return false;
  if (!sessionId(id) || typeof final !== 'boolean' || typeof acknowledged !== 'boolean' || typeof date !== 'string' ||
      !/^\d{4}-\d{2}-\d{2}$/.test(date) || !recent(dailyPrefix + date)) return false;
  const today = day();
  const key = dailyPrefix + date + ':' + new URL(site.origin).hostname;
  const settings = await browser.storage.local.get([consent, key]);
  if (settings[consent] !== token) return false;
  if (lastPrunedDay !== today) await pruneHistory();
  const next = mergeDaily(settings[key], id, totals, final, acknowledged);
  if (!next) return false;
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
