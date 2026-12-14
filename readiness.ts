import { siteFor, sites, type Host } from './sites.ts';

type Tab = { id?: number; url?: string };
type Capabilities = { indexedDB: boolean; localStorage: boolean; sessionStorage: boolean };
type Result =
  | { state: 'unavailable' | 'unsupported' | 'changed' }
  | { state: 'denied'; host: Host }
  | { state: 'ready' | 'partial' | 'blocked'; host: Host; apis: Capabilities };

// Serialized by scripting.executeScript. No page data, requests or mutations.
export function inspectAPIs(host: string): Capabilities | null {
  if (location.protocol !== 'https:' || location.host !== host) return null;
  function exposed(key: 'indexedDB' | 'localStorage' | 'sessionStorage') {
    try {
      return window[key] != null;
    } catch {
      // Storage access can be blocked independently by browser settings.
      return false;
    }
  }
  return {
    indexedDB: exposed('indexedDB'),
    localStorage: exposed('localStorage'),
    sessionStorage: exposed('sessionStorage'),
  };
}

export async function checkTab(
  activeTab: () => Promise<Tab | undefined>,
  inspect: (tabId: number, host: Host) => Promise<Capabilities | null | undefined>,
  browserName: string,
  initialTab?: Tab,
): Promise<Result> {
  const tab = initialTab ?? await activeTab().catch(() => undefined);
  if (tab?.id == null || tab.id < 0 || !tab.url) return { state: 'unavailable' };
  const host = siteFor(tab.url);
  if (!host || !sites[host].browsers.some(name => name === browserName)) {
    return { state: 'unsupported' };
  }

  const apis = await inspect(tab.id, host).catch(() => undefined);
  const current = await activeTab().catch(() => undefined);
  if (current?.id !== tab.id || current.url !== tab.url || apis === null) {
    return { state: 'changed' };
  }
  if (!apis) return { state: 'denied', host };

  const count = Object.values(apis).filter(Boolean).length;
  return { state: count === 3 ? 'ready' : count ? 'partial' : 'blocked', host, apis };
}
