import { webSite } from '../adapters/generic.ts';

export const consent = 'historyConsent';
export const dailyPrefix = 'daily:';
export type Totals = { calls: number; bytes: number; failures: number; unknown: number };
export type Daily = Totals & { sessions: number };
const fields = ['calls', 'bytes', 'failures', 'unknown'] as const;

export function validTotals(value: unknown, stored = false): value is Totals {
  if (!value || typeof value !== 'object' || Object.keys(value).length !== (stored ? 5 : 4)) return false;
  const row = value as Daily;
  const valid = (n: number) => Number.isSafeInteger(n) && n >= 0 && (stored || n <= 3e12);
  return fields.every(k => valid(row[k])) && row.calls > 0 && row.failures <= row.calls &&
    row.unknown <= row.calls && (!stored || (valid(row.sessions) && row.sessions > 0));
}

export function combine(previous: unknown, input: Totals): Daily {
  const old = validTotals(previous, true) ? previous as Daily : undefined;
  return {
    sessions: (old?.sessions ?? 0) + 1,
    calls: (old?.calls ?? 0) + input.calls,
    bytes: (old?.bytes ?? 0) + input.bytes,
    failures: (old?.failures ?? 0) + input.failures,
    unknown: (old?.unknown ?? 0) + input.unknown,
  };
}

// Calendar days on the device, including the current day.
export function day(offset = 0, now = new Date()) {
  const d = new Date(now.getFullYear(), now.getMonth(), now.getDate() + offset);
  return [d.getFullYear(), String(d.getMonth() + 1).padStart(2, '0'), String(d.getDate()).padStart(2, '0')].join('-');
}

export function recent(key: string, now = new Date()) {
  const date = key.slice(dailyPrefix.length, dailyPrefix.length + 10);
  return key.startsWith(dailyPrefix) && date >= day(-29, now) && date <= day(0, now);
}

// Only the isolated world sees the consent token. Forward one bounded numeric
// report per session. The worker checks the token, sender and counters again.
function listenSummary(origin: string, token: string, event: string) {
  if (location.origin !== origin || window !== top) return false;
  const api = globalThis as unknown as { browser?: typeof browser; chrome: typeof browser };
  const runtime = (api.browser ?? api.chrome).runtime;
  window.addEventListener(event, e => {
    const payload = (e as CustomEvent).detail;
    if (typeof payload !== 'string' || payload.length > 180) return;
    try {
      const totals = JSON.parse(payload);
      if (!totals || Object.keys(totals).length !== 4 ||
          !['calls', 'bytes', 'failures', 'unknown'].every(k => Number.isSafeInteger(totals[k]))) return;
      void runtime.sendMessage({ type: 'summary', token, totals }).catch(() => {});
    } catch { /* The document or extension may already be closing. */ }
  }, { capture: true, once: true });
  return true;
}

export async function prepareSummary(tabId: number, origin: string) {
  try {
    const token = (await browser.storage.local.get(consent))[consent];
    if (typeof token !== 'string' || !token) return null;
    const event = 'sms-' + crypto.randomUUID();
    const [frame] = await browser.scripting.executeScript({
      target: { tabId }, func: listenSummary, args: [origin, token, event],
    });
    return frame?.result ? event : null;
  } catch { return null; }
}

let lastPrunedDay = '';

export async function saveSummary(url: string, token: unknown, totals: unknown) {
  const site = webSite(url);
  if (!site || !validTotals(totals) || typeof token !== 'string' || !token) return false;
  const today = day();
  const key = dailyPrefix + today + ':' + new URL(site.origin).hostname;
  const settings = await browser.storage.local.get([consent, key]);
  if (settings[consent] !== token) return false;
  if (lastPrunedDay !== today) await pruneHistory();
  const next = combine(settings[key], totals);
  if (!validTotals(next, true)) return false;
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
