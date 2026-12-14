import { webSite, type WebSite } from '../adapters/generic.ts';

export type Mode = 'off' | 'diagnose' | 'optimize';
export const prefix = 'auto:';
export const keyFor = (site: WebSite) => prefix + site.origin;
export const pauseKey = (site: WebSite) => 'paused:' + site.origin;

export function modeFor(site: WebSite, value: unknown, browserName: string): Mode {
  if (value === 'optimize' && site.origin === 'https://chatgpt.com' && browserName === 'chrome') return value;
  return value === 'diagnose' ? value : 'off';
}

export function entries(settings: Record<string, unknown>, browserName: string) {
  const enabled: WebSite[] = [];
  for (const [key, value] of Object.entries(settings)) {
    if (!key.startsWith(prefix)) continue;
    const site = webSite(key.slice(prefix.length));
    if (site && key === keyFor(site) && modeFor(site, value, browserName) !== 'off') enabled.push(site);
  }
  return enabled;
}

// One isolated bootstrap per host permission. The background checks the exact port again.
export function registration(site: WebSite) {
  return {
    id: 'sms-' + encodeURIComponent(site.pattern),
    matches: [site.pattern],
    js: ['content-scripts/auto.js'],
    runAt: 'document_start' as const,
    allFrames: false,
    persistAcrossSessions: true,
  };
}
