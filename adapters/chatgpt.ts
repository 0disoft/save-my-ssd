// Match the reviewed ChatGPT scheduler and its two draft callers, not arbitrary timers.
// A new asset build requires a new review. No downloaded code or remote rules.
const base = 'https://chatgpt.com/cdn/assets/startup-v2/optimized/assets/';
export const draftRule = {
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
  if (browser !== 'chrome' || !URL.canParse(url)) return false;
  const page = new URL(url);
  return page.origin === 'https://chatgpt.com' && page.pathname === '/' && !page.search && !page.hash;
}
