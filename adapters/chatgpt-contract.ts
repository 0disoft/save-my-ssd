import { conversationUrl } from './conversation.ts';
import { draftUrl } from './chatgpt.ts';
import type { OptimizationPolicy } from '../core/registry.ts';

// Build-time only. Browser and document scope determine the allowed factory.
export const chatContract = {
  strategy: 'single-throttle', storage: 'indexedDB', completion: 'transaction', reset: ['clear','delete'],
  nativeDelayMs: 250, allowedDelaysMs: [500,1000], maximumExtraDelayMs: 3000, minimumWriteBytes: 65536,
  dependencies: ['adapters/chatgpt.ts','adapters/chatgpt-runtime.ts','adapters/chatgpt-contract.ts'],
} as const;
export function chatRuntime(policy: OptimizationPolicy) {
  const thread = policy.scope === 'conversation';
  if (thread ? policy.url !== conversationUrl : policy.scope !== 'new-chat' || policy.url !== draftUrl)
    throw Error('Invalid ChatGPT policy route');
  if (policy.browser === 'firefox') return {runtime:'adapters/firefox-runtime.ts',
    factory:thread?'createFirefoxConversation':'createFirefoxDraft'};
  return thread ? {runtime:'adapters/conversation-runtime.ts',factory:'createConversation'}
    : {runtime:'adapters/chatgpt-runtime.ts',factory:'createDraftRuntime'};
}
