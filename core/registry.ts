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
  channel?: keyof typeof import('./catalog.ts').channels;
  experimental?: boolean;
  // Generated only for active routes with a non-default ceiling.
  ceiling?: number;
  benefit?: number;
  risk?: 'observed'|'synchronous';
  storage?: 'indexedDB'|'localStorage';
}

export interface PolicyHandle {
  activate(): void;
  coordinate(): void;
  stop(): void;
  checkPage(): void;
  comparable(): boolean;
  pause(reason: PauseReason): void;
  storageError(error: unknown, fallback?: PauseReason): PauseReason;
  webKey?: string | ((key:unknown)=>boolean);
  webCommit?(bytes?:number):void;
  isTarget?(method: Method, store: IDBObjectStore, args: unknown[]): boolean;
  onRequest(target: boolean, method: Method, store: IDBObjectStore, args: unknown[], request: IDBRequest, batch?: { total: number }): void;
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

export { grant } from './catalog.ts';

export const cyclePrefix = 'v1:cycle:';
export const blockPrefix = 'v1:block:';
export const cycleKey = (approval: string) => cyclePrefix + approval;
export const blockKey = (approval: string) => blockPrefix + approval;
