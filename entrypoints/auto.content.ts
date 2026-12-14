import { webSite } from '../adapters/generic';
import { keyFor, pauseKey } from '../core/policies';

export default defineContentScript({
  // WXT copies static matches into required host_permissions, even at runtime.
  matches: [],
  registration: 'runtime',
  noScriptStartedPostMessage: true,
  runAt: 'document_start',
  async main() {
    const site = webSite(location.href);
    if (!site || window !== top || browser.extension.inIncognitoContext) return;
    const key = keyFor(site);
    if (!(await browser.storage.local.get(key))[key]) return;
    const stop = () => window.dispatchEvent(new Event('save-my-ssd:stop-auto-v7'));
    let cancelled = false;
    browser.storage.onChanged.addListener((changes, area) => {
      if (area === 'local' && (changes[pauseKey(site)]?.newValue === true ||
          (changes[key] && changes[key].oldValue !== changes[key].newValue))) {
        cancelled = true;
        stop();
      }
    });
    // No page messages, URL parameters or user content cross this boundary.
    try {
      await browser.runtime.sendMessage({ type: 'auto-start' });
      if (cancelled) stop();
    } catch { stop(); }
  },
});
