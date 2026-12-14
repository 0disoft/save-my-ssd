import type { Settings } from './policies';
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
  let cancelled = '';
  const stop = () => window.dispatchEvent(new Event(cancelled));
  ext.storage.onChanged.addListener((changes, area) => {
    const { oldValue: old, newValue: next } = (changes[key] ?? {}) as { oldValue?: Settings; newValue?: Settings };
    const paused = changes[pauseKey(site)]?.newValue === true;
    if (area === 'local' && (paused || old !== next)) {
      cancelled = !paused && !cancelled && old?.grants?.length && next?.grants?.length === 0 && old.monitoring === next.monitoring
        ? 'save-my-ssd:disable' : 'save-my-ssd:stop-auto-v7';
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
