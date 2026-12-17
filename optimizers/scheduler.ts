import { coordination } from './coordination.ts';
import { storageError, confirmation } from './confirmation.ts';
import { watchEditor } from './lifecycle.ts';
import type { Snapshot } from '../core/observer.ts';
import type { PauseReason } from '../core/safety.ts';
import { apply, type Hooks, type Method } from '../observers/hooks.ts';

declare const __HAS_PAIRS__: boolean;
declare const __IDB_ONLY__: boolean;
type Match = (method: Method, store: IDBObjectStore, args: unknown[]) => boolean;
type Timer = (stack: string, callback: string) => boolean | 'scheduler' | 'assets';

// For reviewed debounced editors only. The application owns the callback,
// persistence and cancellation. The adapter supplies its exact storage contract.
export function createScheduler(stats: Snapshot, { hooks, hook, gate }: Hooks, now: () => number,
  options: {route:string; matchTimer:Timer; nativeMs:number; delayMs:number} & (
    {webKey:NonNullable<import('../core/registry').PolicyHandle['webKey']>; database?:never} |
    {webKey?:never; database:{isTarget:Match;validRecord:(store:IDBObjectStore,value:unknown)=>boolean;
      resets:Match;links?:ReturnType<typeof import("./receipts").receipts>}}
  )) {
  const {route,matchTimer,nativeMs,delayMs,webKey,database}=options;
  const links=typeof __HAS_PAIRS__==='undefined' || __HAS_PAIRS__ ? database?.links : undefined;
  // The site folds subsequent edits into its own pending record. Never delay IDB calls.
  const pilot = stats.pilot;
  let release = () => {};
  const lock = coordination(stats, pause);
  let lastRun = 0, executing = 0;
  const watchdog = confirmation(() => pause('timeout'));
  let schemaKnown = true;


  function pause(reason: PauseReason) {
    if (pilot.state === 'off' || pilot.state === 'paused') return;
    pilot.state = 'paused';
    pilot.reason = reason;
    try { release(); } finally { lock.release(); }
  }

  function activate() {
    const paired=typeof __HAS_PAIRS__!=='undefined' && __HAS_PAIRS__ && gate?.paired;
    if (!(nativeMs > 0 && nativeMs < delayMs && delayMs <= (paired ? 1300 : 1000)) ||
        (gate && (nativeMs !== gate.native || delayMs !== gate.maximum))) return pause('scheduler');
    const first = hooks.length;
    const pending = new Map<number, (cancelled?: boolean) => void>();
    const clear = window.clearTimeout, set = window.setTimeout;
    const cancel = clear.bind(window);
    const listeners = new AbortController();
    const options = { capture: true, signal: listeners.signal };
    let editor: HTMLElement | undefined;
    let inputAt = -Infinity;
    // Only two synchronous ChatGPT lanes may share the extended window.
    let alarm=0;
    // An unmatched lane gets 250 ms. A pair gets 500 ms of quiet time.
    // The original timer IDs enforce the hard cap, even under constant input.
    function arm() {
      if(alarm)cancel(alarm);
      alarm=pending.size && apply(set,window,[flush,nativeMs*pending.size]);
    }
    function input(event: Event) {
      if (!event.isTrusted) return;
      if (event.target instanceof HTMLTextAreaElement && event.target.id === 'mobile-composer-prompt') return pause('editor');
      if (event.target instanceof HTMLElement &&
          event.target.isContentEditable && event.target.getAttribute('role') === 'textbox') {
        editor = event.target;
        inputAt = now();
        if(paired && pending.size===2 && event.type==='input')arm();
        if (gate) sync();
      }
    }
    function flush() {
      if (paired && alarm) { cancel(alarm);alarm=0; }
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
      else {
        flush();
        if (gate && document.visibilityState === 'hidden') detach();
      }
    }
    function enter(e: KeyboardEvent) { if (e.key === 'Enter' && !e.isComposing) flush(); }
    release = () => {
      release = () => {};
      listeners.abort();
      watchdog.cancel();
      detach();
      flush();
    };
    function detach() {
      for (const hook of hooks.splice(first)) {
        try { hook.undo(); } catch { stats.intact = false; }
      }
    }
    if (!watchEditor(options, input, leave, enter, pause)) return pause('navigation');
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
          else if (lock.held() && now() - inputAt <= 100 && document.visibilityState === 'visible' &&
              document.activeElement === editor) {
            const result = matchTimer(new Error().stack ?? '', Function.prototype.toString.call(fn));
            if (result === true) match = true;
            else if (result) pause(result);
          }
        } catch { pause('scheduler'); }
        if (!match || pilot.state !== 'active') return original();
        if (pending.size >= 2) { pause('scheduler'); return original(); }
        const owner = editor;
        const started = now();
        const run = (cancelled = false) => {
          if (!pending.delete(id)) return;
          pilot.pending = pending.size;
          // Only cancellations in the extra delay window could have avoided
          // a native callback. Never count flushes or overdue timers.
          if (cancelled) {
            if(paired)arm();
            const elapsed = now() - started;
            if (elapsed >= nativeMs && elapsed < wait && location.href === route) {
              pilot.merges = (pilot.merges ?? 0) + 1;
              gate?.merged();
            }
            return;
          }
          // A delayed callback must never read a different conversation's editor.
          if (location.href !== route) return pause('navigation');
          if (!owner?.isConnected || editor !== owner) return pause('editor');
          executing = ++lastRun;
          pilot.confirmed = false;
          if (stats.running && pilot.state === 'active') watchdog.arm(lastRun);
          try {
            if (links) links.invoke(()=>apply(fn,window,[]),executing,()=>pause('callback'));
            else apply(fn, window, []);
          } catch (error) { pause('callback'); throw error; } finally { executing = 0; }
        };
        const id: number = apply(target, receiver, [paired?flush:run, wait]);
        pending.set(id, run);
        if(paired)arm();
        pilot.pending = pending.size;
        pilot.adjusted++;
        return id;
      });
    }
  }

  function checkTarget(store: IDBObjectStore, args: unknown[], request: IDBRequest, batch?: { total: number }) {
    if ((!stats.light || gate || pilot.state !== 'off') && !database?.validRecord(store, args[0])) {
      schemaKnown = false;
      pause('schema');
    }
    links?.observe(request);
    const current = executing;
    let failed = false;
    request.addEventListener('error', () => {
      failed = true;
      pause(storageError(request.error));
    }, { once: true });
    store.transaction.addEventListener('complete', () => {
      if (failed || !stats.running) return;
      pilot.writes++;
      const receipt=links?.take(request);
      const generation=links ? receipt?.run : current;
      if (batch?.total !== 1) return;
      // A post-callback write is liveness only, never proof of causation.
      if (generation && watchdog.settle(generation) && !receipt?.observed && pilot.state === 'active')
        pilot.confirmed = watchdog.idle();
      lock.ready();
    }, { once: true });
    const tx = store.transaction;
    tx.addEventListener('abort', () => pause(storageError(tx.error, 'aborted')), { once: true });
  }
  function onRequest(target: boolean, method: Method, store: IDBObjectStore, args: unknown[], request: IDBRequest, batch?: { total: number }) {
    if (target) checkTarget(store, args, request, batch);
    if (database?.resets(method, store, args)) pause('reset');
  }
  function stop() {
    try { release(); } finally { lock.release(); }
    lock.close();
  }
  function checkPage() {
    if (location.href !== route) pause('navigation');
    if (!navigator.onLine) pause('offline');
  }
  function comparable() {
    return schemaKnown && (pilot.state === 'off' ||
      (pilot.state === 'active' && !pilot.pending && (lastRun > 0 || !!gate && !pilot.adjusted) && watchdog.idle()));
  }
  return { webKey, webCommit:typeof __IDB_ONLY__!=='undefined' && __IDB_ONLY__ ? undefined : webKey ? (bytes?:number)=>{
    pilot.writes++;
    gate?.completed(bytes,gate.revision);
    if (gate?.settled(pilot.adjusted)) pause('ineffective');
    if(watchdog.settle(executing)) pilot.confirmed=watchdog.idle();
    lock.ready();
  } : undefined, stop, checkPage, coordinate: lock.coordinate, pause, activate, isTarget:database?.isTarget, onRequest, storageError, comparable };
}
