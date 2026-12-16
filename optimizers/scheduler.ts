import type { Snapshot } from '../core/observer.ts';
import type { PauseReason } from '../core/safety.ts';
import { apply, type Hooks, type Method } from '../observers/hooks.ts';

type Match = (method: Method, store: IDBObjectStore, args: unknown[]) => boolean;
type Timer = (stack: string, callback: string) => boolean | 'scheduler' | 'assets';

// For reviewed debounced editors only. The application owns the callback,
// persistence and cancellation. The adapter supplies its exact storage contract.
export function createScheduler(stats: Snapshot, { hooks, hook, gate }: Hooks, now: () => number,
  route: string, matchTimer: Timer, isTarget: Match, validRecord: (store: IDBObjectStore, value: unknown) => boolean,
  resets: Match, nativeMs = 250, delayMs = 1000) {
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
    if (!(nativeMs > 0 && nativeMs < delayMs && delayMs <= 1000) ||
        (gate && (nativeMs !== 250 || delayMs !== 1000))) return pause('scheduler');
    const first = hooks.length;
    const pending = new Map<number, (cancelled?: boolean) => void>();
    const clear = window.clearTimeout, set = window.setTimeout;
    const cancel = clear.bind(window);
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
          event.target.isContentEditable && event.target.getAttribute('role') === 'textbox') {
        inputAt = now();
        if (gate) sync();
      }
    }
    function flush() {
      for (const [id, run] of [...pending]) {
        cancel(id);
        // A site delete/clear supersedes the previous draft. Replaying
        // that callback after reset could restore a different account's text.
        if (pilot.reason === 'reset') {
          pending.delete(id);
          pilot.pending = pending.size;
          continue;
        }
        try { run(); } catch { pause('callback'); }
      }
    }
    function leave() {
      inputAt = -Infinity;
      if (location.href !== route) pause('navigation');
      else flush();
    }
    function enter(e: KeyboardEvent) { if (e.key === 'Enter' && !e.isComposing) flush(); }
    release = () => {
      release = () => {};
      listeners.abort();
      confirmed(lastRun);
      confirmed = () => {};
      detach();
      flush();
    };
    function detach() {
      for (const hook of hooks.splice(first)) {
        try { hook.undo(); } catch { stats.intact = false; }
      }
    }
    window.addEventListener('beforeinput', input, options);
    window.addEventListener('input', input, options);
    window.addEventListener('keydown', enter, options);
    for (const name of ['beforeunload', 'blur', 'visibilitychange', 'pointerdown', 'popstate', 'hashchange']) {
      window.addEventListener(name, leave, options);
    }
    window.addEventListener('offline', () => pause('offline'), options);
    document.addEventListener('freeze', () => pause('lifecycle'), options);
    window.addEventListener('pageshow', event => { if (event.persisted) pause('lifecycle'); }, options);
    // The Navigation API covers pushState/replaceState without wrapping the site's history.
    const navigation = (window as Window & { navigation?: EventTarget }).navigation;
    if (!navigation) return pause('navigation');
    navigation.addEventListener('navigate', () => pause('navigation'), options);
    navigation.addEventListener('currententrychange', leave, options);
    // Adaptive mode only needs timer hooks during a pressure window.
    // Recheck on input, never poll or replace a newly installed site hook.
    function sync() {
      if (gate && !gate.ready()) {
        if (!pending.size) detach();
        return;
      }
      if (hooks.length !== first) return;
      if (clear !== window.clearTimeout || set !== window.setTimeout) return pause('changed');
      try { install(); } catch { pause('scheduler'); }
    }
    sync();
    function install() {
      hook(window, 'clearTimeout', (target, receiver, args) => {
        if (typeof args[0] === 'number') pending.get(args[0])?.(true);
        return apply(target, receiver, args);
      });
      hook(window, 'setTimeout', (target, receiver, args) => {
        const [fn, delay] = args;
        const original = () => apply(target, receiver, args);
        if (!stats.running || pilot.state === 'paused' || delay !== nativeMs ||
            typeof fn !== 'function' || args.length !== 2) return original();
        const wait = gate?.delay() ?? delayMs;
        if (wait <= nativeMs) return original();
        let match = false;
        try {
          if (location.href !== route) pause('navigation');
          else if (!navigator.onLine) pause('offline');
          else if (!stats.intact || !hooks.every(h => h.intact())) pause('changed');
          else if (ownsLock && now() - inputAt <= 100 && document.visibilityState === 'visible' &&
              document.activeElement?.getAttribute('role') === 'textbox') {
            const result = matchTimer(new Error().stack ?? '', Function.prototype.toString.call(fn));
            if (result === true) match = true;
            else if (result) pause(result);
          }
        } catch { pause('scheduler'); }
        if (!match || pilot.state !== 'active') return original();
        if (pending.size >= 2) { pause('scheduler'); return original(); }
        const started = now();
        const run = (cancelled = false) => {
          if (!pending.delete(id)) return;
          pilot.pending = pending.size;
          // Only cancellations in the extra delay window could have avoided
          // a native callback. Never count flushes or overdue timers.
          if (cancelled) {
            const elapsed = now() - started;
            if (elapsed >= nativeMs && elapsed < wait && location.href === route) {
              pilot.merges = (pilot.merges ?? 0) + 1;
              gate?.merged();
            }
            return;
          }
          // A delayed callback must never read a different conversation's editor.
          if (location.href !== route) return pause('navigation');
          lastRun++;
          try { apply(fn, window, []); } catch (error) { pause('callback'); throw error; }
          if (stats.running && pilot.state === 'active' && watchdog === undefined) {
            watchdog = scheduleTimeout(() => pause('timeout'), 5000);
          }
        };
        const id: number = apply(target, receiver, [run, wait]);
        pending.set(id, run);
        pilot.pending = pending.size;
        pilot.adjusted++;
        return id;
      });
    }
  }

  function checkTarget(store: IDBObjectStore, args: unknown[], request: IDBRequest) {
    if ((!stats.light || pilot.state !== 'off') && !validRecord(store, args[0])) {
      schemaKnown = false;
      pause('schema');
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
  function onRequest(target: boolean, method: Method, store: IDBObjectStore, args: unknown[], request: IDBRequest) {
    if (target) checkTarget(store, args, request);
    if (resets(method, store, args)) pause('reset');
  }
  function stop() {
    try { release(); } finally { unlock(); }
    channel?.close();
  }
  function checkPage() {
    if (location.href !== route) pause('navigation');
    if (!navigator.onLine) pause('offline');
  }
  function comparable() {
    return schemaKnown && (pilot.state === 'off' ||
      (pilot.state === 'active' && !pilot.pending && lastRun > 0 && committedRun === lastRun));
  }
  return { stop, checkPage, coordinate, pause, activate, isTarget, onRequest, storageError, comparable };
}
