import { draftPolicy, draftUrl, matchDraft, signatures } from './chatgpt.ts';
import type { OptimizationPolicy } from '../core/registry.ts';

// These entries have no production grants. The paths below are templates,
// never keys derived from the conversation currently being edited.
const base = { ...draftPolicy, enabled: false, revision: '1', evidence: 'benchmarks/draft-v1.8.md' };
const conversation = { ...base, scope: 'conversation', url: draftUrl + 'c/:id' };
export const candidates = [
  { ...base, browser: 'firefox' }, conversation, { ...conversation, browser: 'firefox' },
] as const satisfies readonly OptimizationPolicy[];

export function reviewRoute(href: string, browser: string) {
  const id = /^https:\/\/chatgpt\.com\/c\/([a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12})$/.exec(href)?.[1];
  return candidates.find(p => p.browser === browser && p.url === (id ? conversation.url : href) &&
    (p.scope === 'new-chat' || !!id));
}

// Gecko reports function@URL:line:column. Never accept a Chromium stack here.
// These positions are fixture evidence only, pending a logged-in Firefox trace.
export function matchFirefox(stack: string, callback: string) {
  return matchDraft(stack, callback, signatures, (frame, pos) => frame?.endsWith('@' + pos));
}
