import type { Settings } from './policies';
import { keyFor, pauseKey } from './site-keys';

declare const __NAV_ORIGINS__: string[];
// Registered dynamically at document_start. No WXT navigation listeners are needed.
const api = globalThis as unknown as { browser?: typeof browser; chrome: typeof browser };
const ext = api.browser ?? api.chrome;

async function start() {
  const site = location;
  if (window !== top || ext.extension.inIncognitoContext) return;
  const key = keyFor(site);
  if (!(await ext.storage.local.get(key))[key]) return;
  let cancelled = '';
  const prefix = 'save-my-ssd:';
  const end = prefix+'stop-auto-v7';
  const stop = () => window.dispatchEvent(new Event(cancelled || end));
  ext.storage.onChanged.addListener((changes, area) => {
    const { oldValue: old, newValue: next } = (changes[key] ?? {}) as { oldValue?: Settings; newValue?: Settings };
    const paused = changes[pauseKey(site)]?.newValue === true;
    if (area === 'local' && (paused || old !== next)) {
      cancelled = !paused && !cancelled && old?.grants?.length && next?.grants?.length === 0 && old.monitoring === next.monitoring
        ? prefix+'disable' : end;
      stop();
    }
  });
  // No page messages, URL parameters or user content cross this boundary.
  const cancel = () => { cancelled = end; };
  window.addEventListener(prefix+'no-restart', cancel);
  window.addEventListener('pagehide', cancel);
  let busy = false, again = false;
  async function connect() {
    if (busy) { again = true; return; }
    busy = true;
    try {
      do {
        // Collapse synchronous history bursts before asking for a new injection.
        await 0;
        if (cancelled) return;
        again = false;
        // A worker can disappear between receiving the request and replying.
        // Retry only a broken channel, never a denied start or a stale document.
        const request = () => ext.runtime.sendMessage({ type: 'auto-start' });
        const reply = await request().catch(() => undefined);
        if (reply === undefined && !cancelled && !again) {
          await new Promise(resolve => setTimeout(resolve, 200));
          if (!cancelled && !again && await request() === undefined) stop();
        }
        if (again || cancelled) stop();
      } while (again && !cancelled);
    } catch { stop(); }
    finally { busy = false; }
  }
  if (__NAV_ORIGINS__.includes(site.origin)) {
    const navigation = (window as Window & { navigation?: EventTarget }).navigation;
    let href = site.href;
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
