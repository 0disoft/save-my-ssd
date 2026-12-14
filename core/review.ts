import { createConversation } from '../adapters/conversation-runtime.ts';
import { createFirefoxConversation, createFirefoxDraft } from '../adapters/firefox-runtime.ts';
import { reviewRoute } from '../adapters/draft-review.ts';
import { grant, type Factory } from './registry.ts';

// Bundled only into the local Playwright review harness. Bind the exact document
// for the lifetime of the runtime, without sending its path to the journal.
export default function review(browser: string, key: string) {
  const route = location.href;
  const policy = reviewRoute(route, browser);
  if (!policy || window !== window.top) return;
  const create: Factory = browser === 'chrome' ? createConversation :
    policy.scope === 'conversation' ? createFirefoxConversation : createFirefoxDraft;
  Object.defineProperty(window, key, { configurable: true, value: (approval: string) =>
    ({ create, route, enable: location.href === route && approval === grant(policy) }) });
}
