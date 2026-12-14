import { webSite } from '../adapters/generic';
import { keyFor, pauseKey } from './site-keys';

// Registered dynamically at document_start. No WXT navigation listeners are needed.
const api = globalThis as unknown as { browser?: typeof browser; chrome: typeof browser };
const ext = api.browser ?? api.chrome;

async function start() {
  const site = webSite(location.href);
  if (!site || window !== top || ext.extension.inIncognitoContext) return;
  const key = keyFor(site);
  if (!(await ext.storage.local.get(key))[key]) return;
  const stop = () => window.dispatchEvent(new Event('save-my-ssd:stop-auto-v7'));
  let cancelled = false;
  ext.storage.onChanged.addListener((changes, area) => {
    if (area === 'local' && (changes[pauseKey(site)]?.newValue === true ||
        (changes[key] && changes[key].oldValue !== changes[key].newValue))) {
      cancelled = true;
      stop();
    }
  });
  // No page messages, URL parameters or user content cross this boundary.
  try {
    await ext.runtime.sendMessage({ type: 'auto-start' });
    if (cancelled) stop();
  } catch { stop(); }
}
void start();
