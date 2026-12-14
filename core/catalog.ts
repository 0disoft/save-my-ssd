import { draftPolicy, signatures } from '../adapters/chatgpt.ts';
import { candidates } from '../adapters/draft-review.ts';
import type { OptimizationPolicy } from './registry.ts';

// Build input only. WXT substitutes the target's validated public metadata.
export const bindings = [
  { policy: draftPolicy, signatures, runtime: 'adapters/chatgpt-runtime.ts', factory: 'createDraftRuntime' },
  ...candidates.map(policy => ({ policy, signatures, runtime: 'core/review.ts', factory: 'review' })),
];
export const policies: readonly OptimizationPolicy[] = bindings.map(b => b.policy).filter(p => p.enabled);
