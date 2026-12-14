// Match the reviewed ChatGPT scheduler and its two draft callers, not arbitrary timers.
// A new asset build requires a new review. No downloaded code or remote rules.
const base = 'https://chatgpt.com/cdn/assets/startup-v2/optimized/assets/';
// Increment the revision whenever the reviewed signatures or behavior change.
export const draftPolicy = {
  id: 'draft-pilot',
  revision: '1',
  reviewed: '2026-12-14',
  browser: 'chrome',
  url: 'https://chatgpt.com/',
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
export type DraftRule = typeof draftRule;

export function supportsPilot(url: string, browser: string) {
  return draftPolicy.enabled && browser === draftPolicy.browser && URL.canParse(url) &&
    new URL(url).href === draftPolicy.url;
}
