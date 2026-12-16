import { chatRuntime, chatContract } from '../adapters/chatgpt-contract.ts';
import { draftPolicy, signatures } from '../adapters/chatgpt.ts';
import { firefoxSignatures } from '../adapters/firefox-runtime.ts';
import { candidates } from '../adapters/draft-review.ts';
import type { OptimizationPolicy } from './registry.ts';

export { routeKey } from '../adapters/conversation.ts';

// Explicit origin registry. A new service supplies its own contract and
// resolver, never an arbitrary runtime path from the review report.
export const services = new Map([['https://chatgpt.com',{contract:chatContract,resolve:chatRuntime}]]);

// Build input only. WXT substitutes the target's validated public metadata.
export const bindings = [draftPolicy,...candidates].map(policy => ({
  policy, contract:chatContract, ...chatRuntime(policy),
  signatures:policy.browser === 'firefox' ? firefoxSignatures : signatures,
}));
export const policies: readonly OptimizationPolicy[] = bindings.map(b => b.policy).filter(p => p.enabled);

export function grant(p: OptimizationPolicy) {
  // Pin the pre-1.6 alias to the original tuple, including locks and impact cohorts.
  const key = JSON.stringify([p.browser, p.url, p.id, p.revision, p.scope, p.action]);
  return key === '["chrome","https://chatgpt.com/","draft-pilot","2","new-chat","delay-draft"]'
    ? 'draft-pilot/2/new-chat/delay-draft' : 'v2:' + key;
}
