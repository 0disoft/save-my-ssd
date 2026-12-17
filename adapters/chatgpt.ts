// Match the reviewed ChatGPT scheduler and its two draft callers, not arbitrary timers.
// A new asset build requires a new review. No downloaded code or remote rules.
const base = 'https://chatgpt.com/cdn/assets/startup-v2/optimized/assets/';
// Increment the revision whenever the reviewed signatures or behavior change.
export const draftUrl = 'https://chatgpt.com/';
export const draftPolicy = {
  id: 'draft-pilot',
  revision: '2',
  scope: 'new-chat',
  action: 'delay-draft',
  reviewed: '2026-12-14',
  browser: 'chrome',
  url: draftUrl,
  evidence: 'benchmarks/chatgpt-v0.4.md',
  enabled: true,
} as const;

export const draftRule = {
  assetBase: base,
  scheduler: base + '878089.7fb65f267d.js:502:32800',
  update: base + '878089.7fb65f267d.js:502:36800',
  draft: base + '405789.bacfc40855.js:12:258478',
  callers: [
    base + '405789.bacfc40855.js:12:147872',
    base + '412512.0d6812db6b.js:12:57351',
  ],
  callback: '()=>{P(e,o)}',
};

declare const __DRAFT_TRIAL__: boolean;
// Preview callers always supply the exact live rules. No legacy fallback.
export const signatures = typeof __DRAFT_TRIAL__!=='undefined' && __DRAFT_TRIAL__ ? [] : [draftRule] as const;

// Never combine the scheduler of one reviewed build with another build's caller.
export function matchDraft(stack: string, callback: string, rules: readonly typeof draftRule[] = signatures,
  at = (frame: string | undefined, pos: string) => frame?.endsWith('(' + pos + ')'),
  matched?: (rule:typeof draftRule,lane:number)=>void) {
  const frames = stack.split('\n');
  let known = false, candidate = false;
  for (const s of rules) {
    known ||= stack.includes(s.draft) || stack.includes(s.scheduler);
    candidate ||= stack.includes(s.assetBase) && callback === s.callback;
    const i = frames.findIndex(f => at(f, s.scheduler));
    if (i > 0 && at(frames[i + 1], s.update) && at(frames[i + 2], s.draft) &&
        callback === s.callback) {
      const lane=s.callers.findIndex(c=>at(frames[i+3],c));
      if(lane>=0){matched?.(s,lane);return true;}
    }
  }
  return known ? 'scheduler' : candidate ? 'assets' : false;
}
