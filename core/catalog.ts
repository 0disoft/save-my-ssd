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
