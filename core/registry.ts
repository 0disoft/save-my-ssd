import { policies, routeKey } from './catalog.ts';
import type { Snapshot } from './observer.ts';
import type { PauseReason } from './safety.ts';
import type { Hooks, Method } from '../observers/hooks.ts';

export interface OptimizationPolicy {
  id: string;
  revision: string;
  scope: string;
  action: string;
  reviewed: string;
  evidence: string;
  browser: string;
  url: string;
  enabled: boolean;
}

export interface PolicyHandle {
  activate(): void;
  coordinate(): void;
  stop(): void;
  checkPage(): void;
  comparable(): boolean;
  pause(reason: PauseReason): void;
  storageError(error: unknown, fallback?: PauseReason): PauseReason;
  isTarget?(method: Method, store: IDBObjectStore, args: unknown[]): boolean;
  onRequest(target: boolean, method: Method, store: IDBObjectStore, args: unknown[], request: IDBRequest): void;
}
export type Factory = (stats: Snapshot, hooks: Hooks, now: () => number) => PolicyHandle;

// Only one matching runtime may modify a page. Routes are exact, including query and fragment.
export { policies };
type Catalog = readonly OptimizationPolicy[];
export function policyFor(url: string, browser: string, catalog: Catalog = policies) {
  if (!URL.canParse(url)) return;
  return unique(routeKey(new URL(url).href), browser, catalog);
}
function unique(href: string | undefined, browser: string, catalog: Catalog) {
  const matches = catalog.filter(p => p.enabled && p.browser === browser && p.url === href);
  if (matches.length === 1) return matches[0];
}
export function available(origin: string, browser: string, catalog: Catalog = policies) {
  return catalog.filter(p => new URL(p.url).origin === origin && unique(p.url, browser, catalog) === p);
}

export function grant(p: OptimizationPolicy) {
  // Pin the pre-1.6 alias to the original tuple, including locks and impact cohorts.
  const key = JSON.stringify([p.browser, p.url, p.id, p.revision, p.scope, p.action]);
  return key === '["chrome","https://chatgpt.com/","draft-pilot","2","new-chat","delay-draft"]'
    ? 'draft-pilot/2/new-chat/delay-draft' : 'v2:' + key;
}

export const cycleKey = (approval: string) => 'v1:cycle:' + approval;
export const blockKey = (approval: string) => 'v1:block:' + approval;
