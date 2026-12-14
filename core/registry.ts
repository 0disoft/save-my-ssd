import { draftPolicy } from '../adapters/chatgpt.ts';
import type { Snapshot } from './observer.ts';
import type { PauseReason } from './safety.ts';
import type { Hooks, Method } from '../observers/hooks.ts';

export interface OptimizationPolicy {
  id: string;
  revision: string;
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

// One opt-in per origin. Routes are exact, including query and fragment.
export const policies = [draftPolicy] as const satisfies readonly OptimizationPolicy[];
export function forOrigin(origin: string) {
  return policies.find(p => new URL(p.url).origin === origin);
}
export function policyFor(url: string, browser: string) {
  if (!URL.canParse(url)) return;
  const page = new URL(url);
  const policy = forOrigin(page.origin);
  if (policy?.enabled && policy.browser === browser && policy.url === page.href) return policy;
}
export function grant(p: OptimizationPolicy) {
  return 'optimize@' + p.id + '/' + p.revision;
}
