import { webSite, type WebSite } from '../adapters/generic.ts';
import { draftPolicy, supportsPilot } from '../adapters/chatgpt.ts';

export type Mode = 'off' | 'diagnose' | 'detailed' | 'optimize';
export const prefix = 'auto:';
export const keyFor = (site: WebSite) => prefix + site.origin;
export const pauseKey = (site: WebSite) => 'paused:' + site.origin;

export function modeFor(site: WebSite, value: unknown, browserName: string): Mode {
  if (value === 'optimize' && supportsPilot(site.origin, browserName)) return value;
  return value === 'diagnose' || value === 'detailed' ? value : 'off';
}

export const approvedMode = 'optimize@' + draftPolicy.id + '/' + draftPolicy.revision;

// A saved grant covers only the reviewed revision. Legacy settings retain diagnosis.
export function savedMode(site: WebSite, value: unknown, browserName: string): Mode {
  if (value === approvedMode && supportsPilot(site.origin, browserName)) return 'optimize';
  if (site.origin + '/' === draftPolicy.url && typeof value === 'string' &&
      (value === 'optimize' || value.startsWith('optimize@'))) return 'diagnose';
  return value === 'diagnose' || value === 'detailed' ? value : 'off';
}

export function entries(settings: Record<string, unknown>, browserName: string) {
  const enabled: WebSite[] = [];
  for (const [key, value] of Object.entries(settings)) {
    if (!key.startsWith(prefix)) continue;
    const site = webSite(key.slice(prefix.length));
    if (site && key === keyFor(site) && savedMode(site, value, browserName) !== 'off') enabled.push(site);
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
