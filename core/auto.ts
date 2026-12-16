import type { Settings } from './policies';
import { keyFor, pauseKey } from './site-keys';

declare const __GEMINI__: boolean;
// Registered dynamically at document_start. No WXT navigation listeners are needed.
const api = globalThis as unknown as { browser?: typeof browser; chrome: typeof browser };
const ext = api.browser ?? api.chrome;

async function start() {
  const site = location;
  if (window !== top || ext.extension.inIncognitoContext) return;
  const key = keyFor(site);
  if (!(await ext.storage.local.get(key))[key]) return;
  let cancelled = '';
  const end = 'save-my-ssd:stop-auto-v7';
  const stop = () => window.dispatchEvent(new Event(cancelled || end));
  ext.storage.onChanged.addListener((changes, area) => {
    const { oldValue: old, newValue: next } = (changes[key] ?? {}) as { oldValue?: Settings; newValue?: Settings };
    const paused = changes[pauseKey(site)]?.newValue === true;
    if (area === 'local' && (paused || old !== next)) {
      cancelled = !paused && !cancelled && old?.grants?.length && next?.grants?.length === 0 && old.monitoring === next.monitoring
        ? 'save-my-ssd:disable' : end;
      stop();
    }
  });
  // No page messages, URL parameters or user content cross this boundary.
  let busy = false, again = false;
  async function connect() {
    if (busy) { again = true; return; }
    busy = true;
    try {
      do {
        // Collapse synchronous history bursts before asking for a new injection.
        await Promise.resolve();
        if (cancelled) return;
        again = false;
        await ext.runtime.sendMessage({ type: 'auto-start' });
        if (again || cancelled) stop();
      } while (again && !cancelled);
    } catch { stop(); }
    finally { busy = false; }
  }
  if (site.origin === 'https://chatgpt.com' || __GEMINI__ && site.origin === 'https://gemini.google.com') {
    const navigation = (window as Window & { navigation?: EventTarget }).navigation;
    let href = site.href;
    window.addEventListener('save-my-ssd:no-restart', () => { cancelled = end; });
    navigation?.addEventListener('currententrychange', event => {
      if (!event.isTrusted || cancelled || href === site.href) return;
      href = site.href;
      stop();
      if (/^\/(auth|login|logout|account)(\/|$)/.test(site.pathname)) cancelled = end;
      if (!cancelled) void connect();
    });
  }
  await connect();
}
void start();
