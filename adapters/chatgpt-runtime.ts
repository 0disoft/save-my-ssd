import type { Snapshot } from '../core/observer.ts';
import { draftPolicy, signatures } from './chatgpt.ts';
import type { PauseReason } from '../core/safety.ts';
import { apply, type Hooks, type Method } from '../observers/hooks.ts';

export function createDraftRuntime(stats: Snapshot, { hooks, hook }: Hooks, now: () => number) {
  // The site folds subsequent edits into its own pending record. Never delay IDB calls.
  const pilot = stats.pilot;
  let release = () => {};
  let unlock = () => {};
  let ownsLock = false;
  let channel: BroadcastChannel | undefined;
  let lastRun = 0;
  let committedRun = 0;
  let schemaKnown = true;
  let confirmed = (_generation: number) => {};

  function pause(reason: PauseReason) {
    if (pilot.state === 'off' || pilot.state === 'paused') return;
    pilot.state = 'paused';
    pilot.reason = reason;
    try { release(); } finally { unlock(); }
  }

  // A Web Lock excludes racing pilots. Presence messages also protect an
  // observation-only tab. Messages can only cause a fallback, never activation.
  function coordinate() {
    try {
      channel = new BroadcastChannel('save-my-ssd.draft.v5');
      channel.onmessage = ({ data }) => {
        if (!stats.running || (data !== 'hello' && data !== 'present')) return;
        if (data === 'hello') channel?.postMessage('present');
        pause('conflict');
      };
      channel.onmessageerror = () => pause('coordination');
      channel.postMessage('hello');
      if (pilot.state !== 'waiting') return;
      void navigator.locks.request('save-my-ssd.draft.v5', { ifAvailable: true }, lock => {
        if (!stats.running || pilot.state !== 'waiting') return;
        if (!lock) return pause('conflict');
        ownsLock = true;
        if (pilot.writes) pilot.state = 'active';
        return new Promise<void>(resolve => { unlock = resolve; });
      }).catch(() => pause('coordination'));
    } catch { pause('coordination'); }
  }

  function storageError(error: unknown, fallback: PauseReason = 'storage'): PauseReason {
    if (error instanceof DOMException) {
      if (error.name === 'QuotaExceededError') return 'quota';
      if (error.name === 'SecurityError' || error.name === 'NotAllowedError') return 'denied';
      if (error.name === 'AbortError') return 'aborted';
    }
    return fallback;
  }
  function activate() {
    const first = hooks.length;
    const pending = new Map<number, () => void>();
    const cancel = window.clearTimeout.bind(window);
    const scheduleTimeout = window.setTimeout.bind(window);
    let watchdog: number | undefined;
    confirmed = generation => {
      // A transaction already in flight before the callback cannot confirm it.
      if (generation !== lastRun) return;
      if (watchdog !== undefined) cancel(watchdog);
      watchdog = undefined;
    };
    const listeners = new AbortController();
    const options = { capture: true, signal: listeners.signal };
    let inputAt = -Infinity;
    function input(event: Event) {
      if (event.isTrusted && event.target instanceof HTMLElement &&
          event.target.isContentEditable && event.target.getAttribute('role') === 'textbox') inputAt = now();
    }
    function flush() {
      for (const [id, run] of [...pending]) {
        cancel(id);
        try { run(); } catch { pause('callback'); }
      }
    }
    function leave() {
      inputAt = -Infinity;
      if (location.href !== draftPolicy.url) pause('navigation');
      else flush();
    }
    function enter(e: KeyboardEvent) { if (e.key === 'Enter' && !e.isComposing) flush(); }
    release = () => {
      release = () => {};
      listeners.abort();
      confirmed(lastRun);
      confirmed = () => {};
      for (const hook of hooks.splice(first)) {
        try { hook.undo(); } catch { stats.intact = false; }
      }
      flush();
    };
    window.addEventListener('beforeinput', input, options);
    window.addEventListener('input', input, options);
    window.addEventListener('keydown', enter, options);
    for (const name of ['blur', 'visibilitychange', 'pointerdown', 'popstate', 'hashchange']) {
      window.addEventListener(name, leave, options);
    }
    window.addEventListener('offline', () => pause('offline'), options);
    document.addEventListener('freeze', () => pause('lifecycle'), options);
    window.addEventListener('pageshow', event => { if (event.persisted) pause('lifecycle'); }, options);
    // The Navigation API covers pushState/replaceState without wrapping the site's history.
    const navigation = (window as Window & { navigation?: EventTarget }).navigation;
    navigation?.addEventListener('navigate', () => pause('navigation'), options);
    navigation?.addEventListener('currententrychange', leave, options);
    hook(window, 'clearTimeout', (target, receiver, args) => {
      if (typeof args[0] === 'number' && pending.delete(args[0])) pilot.pending = pending.size;
      return apply(target, receiver, args);
    });
    hook(window, 'setTimeout', (target, receiver, args) => {
      const [fn, delay] = args;
      const original = () => apply(target, receiver, args);
      if (!stats.running || pilot.state === 'paused' || delay !== 250 ||
          typeof fn !== 'function' || args.length !== 2) return original();
      let match = false;
      try {
        if (location.href !== draftPolicy.url) pause('navigation');
        else if (!navigator.onLine) pause('offline');
        else if (!stats.intact || !hooks.every(h => h.intact())) pause('changed');
        else if (ownsLock && now() - inputAt <= 100 && document.visibilityState === 'visible' &&
            document.activeElement?.getAttribute('role') === 'textbox') {
          const stack = new Error().stack ?? '';
          const frames = stack.split('\n');
          const at = (frame: string | undefined, pos: string) => frame?.endsWith('(' + pos + ')');
          const callback = Function.prototype.toString.call(fn);
          let known = false, candidate = false;
          // All four frames must come from the same reviewed signature.
          for (const s of signatures) {
            known ||= stack.includes(s.draft) || stack.includes(s.scheduler);
            candidate ||= stack.includes(s.assetBase) && callback === s.callback;
            const i = frames.findIndex(f => at(f, s.scheduler));
            if (i > 0 && at(frames[i + 1], s.update) && at(frames[i + 2], s.draft) &&
                s.callers.some(c => at(frames[i + 3], c)) && callback === s.callback) {
              match = true;
              break;
            }
          }
          if (!match && (known || candidate)) pause(known ? 'scheduler' : 'assets');
        }
      } catch { pause('scheduler'); }
      if (!match || pilot.state !== 'active') return original();
      if (pending.size >= 2) { pause('scheduler'); return original(); }
      const run = () => {
        if (!pending.delete(id)) return;
        pilot.pending = pending.size;
        lastRun++;
        try { apply(fn, window, []); } catch (error) { pause('callback'); throw error; }
        if (stats.running && pilot.state === 'active' && watchdog === undefined) {
          watchdog = scheduleTimeout(() => pause('timeout'), 5000);
        }
      };
      const id: number = apply(target, receiver, [run, 1000]);
      pending.set(id, run);
      pilot.pending = pending.size;
      pilot.adjusted++;
      return id;
    });
  }

  function checkTarget(store: IDBObjectStore, args: unknown[], request: IDBRequest) {
    if (args[1] !== 'codex.browser.persistedAtomState' ||
        store.transaction.db.name !== 'codex-browser-host' || store.name !== 'records') return;
    const value = args[0];
    if (!stats.light || pilot.state !== 'off') {
      const record = (v: unknown) => !!v && typeof v === 'object' &&
        (Object.getPrototypeOf(v) === Object.prototype || Object.getPrototypeOf(v) === null);
      const valid = record(value) && ['composer-prompt-drafts-v2', 'chatgpt-conversation-prompt-drafts-v2'].every(key => {
        const field = value && typeof value === 'object' && Object.getOwnPropertyDescriptor(value, key)?.value;
        return record(field);
      });
      if (!valid || store.transaction.db.version !== 1 || store.transaction.mode !== 'readwrite') {
        schemaKnown = false;
        pause('schema');
      }
    }
    const generation = lastRun;
    let failed = false;
    request.addEventListener('error', () => {
      failed = true;
      pause(storageError(request.error));
    }, { once: true });
    store.transaction.addEventListener('complete', () => {
      if (failed || !stats.running) return;
      pilot.writes++;
      if (pilot.state === 'active' && generation > 0 && generation === lastRun) pilot.confirmed = true;
      committedRun = Math.max(committedRun, generation);
      confirmed(generation);
      if (ownsLock && pilot.state === 'waiting') pilot.state = 'active';
    }, { once: true });
    const tx = store.transaction;
    tx.addEventListener('abort', () => pause(storageError(tx.error, 'aborted')), { once: true });
  }
  function onRequest(method: Method, store: IDBObjectStore, args: unknown[], request: IDBRequest) {
    if (method === 'sets') checkTarget(store, args, request);
    if ((method === 'clears' || method === 'deletes') && store.name === 'records' &&
        store.transaction.db.name === 'codex-browser-host' &&
        (method === 'clears' || args[0] === 'codex.browser.persistedAtomState')) pause('reset');
  }
  function stop() {
    try { release(); } finally { unlock(); }
    channel?.close();
  }
  function checkPage() {
    if (location.href !== draftPolicy.url) pause('navigation');
    if (!navigator.onLine) pause('offline');
  }
  function comparable() {
    return schemaKnown && (pilot.state === 'off' ||
      (pilot.state === 'active' && !pilot.pending && lastRun > 0 && committedRun === lastRun));
  }
  return { stop, checkPage, coordinate, pause, activate, onRequest, storageError, comparable };
}
