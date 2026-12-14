import { draftPolicy } from '../adapters/chatgpt.ts';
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
  onRequest(method: Method, store: IDBObjectStore, args: unknown[], request: IDBRequest): void;
}
export type Factory = (stats: Snapshot, hooks: Hooks, now: () => number) => PolicyHandle;

// Only one matching runtime may modify a page. Routes are exact, including query and fragment.
export const policies = [draftPolicy] as const satisfies readonly OptimizationPolicy[];
export function available(origin: string, browser: string) {
  return policies.filter(p => p.enabled && p.browser === browser && new URL(p.url).origin === origin);
}
export function routePolicy(url: string) {
  const matches = policies.filter(p => p.enabled && p.url === url);
  if (matches.length === 1) return matches[0];
}
export function policyFor(url: string, browser: string) {
  if (!URL.canParse(url)) return;
  const policy = routePolicy(new URL(url).href);
  if (policy?.browser === browser) return policy;
}
export function grant(p: OptimizationPolicy) {
  return [p.id, p.revision, p.scope, p.action].join('/');
}

export const blockKey = (approval: string) => 'v1:block:' + approval;
