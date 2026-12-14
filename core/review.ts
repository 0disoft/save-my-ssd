import { createDraftRuntime } from '../adapters/chatgpt-runtime.ts';
import { matchFirefox, reviewRoute } from '../adapters/draft-review.ts';
import { grant, type Factory } from './registry.ts';

// Bundled only into the local Playwright review harness. Bind the exact document
// for the lifetime of the runtime, without sending its path to the journal.
export default function review(browser: string, key: string) {
  const route = location.href;
  const policy = reviewRoute(route, browser);
  if (!policy || window !== window.top) return;
  const validScope = policy.scope === 'conversation' ? (drafts: object) => {
    const item = Object.getOwnPropertyDescriptor(drafts, route.slice(route.lastIndexOf('/') + 1))?.value;
    return !!item && typeof item === 'object' && !Array.isArray(item);
  } : undefined;
  const create: Factory = (stats, hooks, now) => createDraftRuntime(stats, hooks, now, route,
    browser === 'firefox' ? matchFirefox : undefined, validScope);
  Object.defineProperty(window, key, { configurable: true, value: (approval: string) =>
    ({ create, route, enable: location.href === route && approval === grant(policy) }) });
}
