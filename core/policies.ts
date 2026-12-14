import { webSite, type WebSite } from '../adapters/generic.ts';
import { available, grant } from './registry.ts';
import { prefix, keyFor } from './site-keys.ts';
export { prefix, keyFor, pauseKey } from './site-keys.ts';

export type Mode = 'off' | 'diagnose' | 'detailed' | 'adaptive';
export type Settings = { monitoring: Exclude<Mode, 'off'>; grants: string[] };
export function modeFor(value: unknown): Mode {
  return value === 'diagnose' || value === 'detailed' || value === 'adaptive' ? value : 'off';
}

export function savedMode(site: WebSite, value: unknown): Mode {
  // Pre-v1 settings refer only to ChatGPT, even on engines without a packaged policy.
  if (typeof value === 'string' && (value === 'optimize' || value.startsWith('optimize@')) &&
      site.origin === 'https://chatgpt.com') return 'detailed';
  return modeFor(typeof value === 'object' && value ? (value as Settings).monitoring : value);
}

export function approvals(site: WebSite, value: unknown, browser: string) {
  const list = (value as Settings | undefined)?.grants;
  if (!Array.isArray(list) || savedMode(site, value) === 'off') return [];
  return available(site.origin, browser).map(grant).filter(g => list.includes(g));
}

export function entries(settings: Record<string, unknown>) {
  const enabled: WebSite[] = [];
  for (const [key, value] of Object.entries(settings)) {
    if (!key.startsWith(prefix)) continue;
    const site = webSite(key.slice(prefix.length));
    if (site && key === keyFor(site) && savedMode(site, value) !== 'off') enabled.push(site);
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
