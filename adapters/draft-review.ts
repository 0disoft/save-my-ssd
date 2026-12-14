import { conversationUrl, routeKey } from './conversation.ts';
import { draftPolicy } from './chatgpt.ts';
import type { OptimizationPolicy } from '../core/registry.ts';

// These entries have no production grants. The paths below are templates,
// never keys derived from the conversation currently being edited.
const base = { ...draftPolicy, enabled: false, revision: '1', evidence: 'benchmarks/draft-v1.8.md' };
const conversation = { ...base, scope: 'conversation', url: conversationUrl };
const gecko = { browser: 'firefox', revision: '2', evidence: 'benchmarks/firefox-v1.16.md' };
export const candidates = [
  { ...base, ...gecko }, conversation, { ...conversation, ...gecko },
] as const satisfies readonly OptimizationPolicy[];

export function reviewRoute(href: string, browser: string) {
  return candidates.find(p => p.browser === browser && p.url === routeKey(href));
}

export { matchFirefox } from './firefox-runtime.ts';
