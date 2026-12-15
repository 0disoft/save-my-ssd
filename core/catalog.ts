import { draftPolicy, signatures } from '../adapters/chatgpt.ts';
import { firefoxSignatures } from '../adapters/firefox-runtime.ts';
import { candidates } from '../adapters/draft-review.ts';
import type { OptimizationPolicy } from './registry.ts';

export { routeKey } from '../adapters/conversation.ts';

// Build input only. WXT substitutes the target's validated public metadata.
export const bindings = [
  { policy: draftPolicy, signatures, runtime: 'adapters/chatgpt-runtime.ts', factory: 'createDraftRuntime' },
  ...candidates.map(policy => policy.browser === 'chrome'
    ? { policy, signatures, runtime: 'adapters/conversation-runtime.ts', factory: 'createConversation' }
    : { policy, signatures: firefoxSignatures, runtime: 'adapters/firefox-runtime.ts',
      factory: policy.scope === 'conversation' ? 'createFirefoxConversation' : 'createFirefoxDraft' }),
];
export const policies: readonly OptimizationPolicy[] = bindings.map(b => b.policy).filter(p => p.enabled);

export function grant(p: OptimizationPolicy) {
  // Pin the pre-1.6 alias to the original tuple, including locks and impact cohorts.
  const key = JSON.stringify([p.browser, p.url, p.id, p.revision, p.scope, p.action]);
  return key === '["chrome","https://chatgpt.com/","draft-pilot","2","new-chat","delay-draft"]'
    ? 'draft-pilot/2/new-chat/delay-draft' : 'v2:' + key;
}
