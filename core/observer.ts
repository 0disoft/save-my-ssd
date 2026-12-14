import type { DraftRule } from '../adapters/chatgpt.ts';
import type { PauseReason } from './safety.ts';
export type Command = 'read' | 'start' | 'compare' | 'stop' | 'disable';
export type Pilot = { state: 'off' | 'waiting' | 'active' | 'paused'; writes: number; adjusted: number;
  reason: PauseReason | null; pending: number };
export type Counts = { sets: number; adds: number; deletes: number; clears: number;
  succeeded: number; failed: number; compared: number; duplicates: number };
export type Traffic = {
  bytes: number; exact: number; sampled: number; unknown: number; idle: number;
  repeats: number; gapMs: number; candidates: number; candidateBytes: number;
};
export type Snapshot = {
  automatic: boolean;
  background: { writes: number; bytes: number; idle: number };
  pilot: Pilot;
  elapsedMs: number;
  traffic: Record<'indexedDB' | 'localStorage' | 'sessionStorage', Traffic>;
  running: boolean;
  compare: boolean;
  intact: boolean;
  indexedDB: Counts;
  localStorage: Counts;
  sessionStorage: Counts;
  committed: number;
  aborted: number;
};

// Send only a small control function for an already installed observer.
export function control(host: string, command: 'read' | 'stop' | 'disable', protocol: string): Snapshot | null {
  if (window !== top || location.host !== host || location.protocol !== protocol) return null;
  const current = Reflect.get(window, Symbol.for('save-my-ssd.observer.v6'));
  return typeof current === 'function' ? current(command === 'stop', command === 'disable') : null;
}

// This whole function runs in MAIN via scripting.executeScript. Keep it self-contained.
// No runtime messaging, storage writes, request payload copies or periodic tasks.
export function observe(host: string, command: Command, rule?: DraftRule | null,
  protocol = 'https:', automatic = false, summaryEvent?: string | null): Snapshot | null {
  if (!['https:', 'http:'].includes(protocol) || location.protocol !== protocol ||
      location.host !== host || window !== window.top) return null;
  const slot = Symbol.for('save-my-ssd.observer.v6');
  const scope = window as Window & { [slot]?: (stop: boolean, disable?: boolean) => Snapshot };
  const existing = scope[slot];
  if (existing) return existing(command === 'stop', command === 'disable');
  if (command !== 'start' && command !== 'compare') return null;
  if (['v2','v3','v4','v5'].some(v => Reflect.has(scope, Symbol.for('save-my-ssd.observer.' + v)))) throw Error('Reload after update');

  const counts = (): Counts => ({ sets: 0, adds: 0, deletes: 0, clears: 0,
    succeeded: 0, failed: 0, compared: 0, duplicates: 0 });
  const traffic = (): Traffic => ({ bytes: 0, exact: 0, sampled: 0, unknown: 0, idle: 0,
    repeats: 0, gapMs: 0, candidates: 0, candidateBytes: 0 });
  const stats: Snapshot = {
    automatic, background: { writes: 0, bytes: 0, idle: 0 },
    pilot: { state: rule && location.href === 'https://chatgpt.com/' ? 'waiting' : 'off',
      writes: 0, adjusted: 0, reason: null, pending: 0 },
    elapsedMs: 0,
    traffic: { indexedDB: traffic(), localStorage: traffic(), sessionStorage: traffic() },
    running: true, compare: command === 'compare', intact: true,
    indexedDB: counts(), localStorage: counts(), sessionStorage: counts(),
    committed: 0, aborted: 0,
  };
  const hooks: { intact: () => boolean; undo: () => void }[] = [];
  const apply = Reflect.apply;
  const now = () => Math.floor(performance.now());
  const started = now();
  let lastInput = started;
  const events = ['keydown', 'pointerdown', 'input', 'wheel'];
  function activity() { lastInput = now(); }

  // Count UTF-8 bytes directly. Sample long strings without allocating a second copy.
  function utf8(value: string) {
    const length = value.length;
    const samples = Math.min(length, 256);
    let bytes = 0;
    const runs = length <= samples ? 1 : 8;
    const width = samples / runs;
    for (let run = 0; run < runs; run++) {
      const start = Math.floor(run * (length - width) / 7);
      for (let at = start; at < start + width; at++) {
        const c = value.charCodeAt(at);
        if (c < 128) bytes++;
        else if (c < 2048) bytes += 2;
        else if (((c & 0xfc00) === 0xd800 && (value.charCodeAt(at + 1) & 0xfc00) === 0xdc00) ||
                 ((c & 0xfc00) === 0xdc00 && (value.charCodeAt(at - 1) & 0xfc00) === 0xd800)) bytes += 2;
        else bytes += 3;
      }
    }
    return samples === length ? bytes : Math.round(bytes * length / samples);
  }

  // Only inspect successfully submitted values. Never invoke accessors or toJSON.
  const nativeSize = (proto: object, key: string) => Object.getOwnPropertyDescriptor(proto, key)?.get;
  const blobSize = nativeSize(Blob.prototype, 'size');
  const bufferSize = nativeSize(ArrayBuffer.prototype, 'byteLength');
  const viewSize = nativeSize(DataView.prototype, 'byteLength');
  const typedSize = nativeSize(Object.getPrototypeOf(Uint8Array.prototype), 'byteLength');
  function estimate(value: unknown, budget = { left: 32 }, depth = 0): number | undefined {
    if (--budget.left < 0 || depth > 4) return;
    if (typeof value === 'string') return utf8(value);
    if (typeof value === 'number') return 8;
    if (value === null || typeof value === 'boolean') return 1;
    if (typeof value !== 'object') return;
    if (value instanceof Blob) return blobSize?.call(value);
    if (value instanceof ArrayBuffer) return bufferSize?.call(value);
    if (ArrayBuffer.isView(value)) return (value instanceof DataView ? viewSize : typedSize)?.call(value);
    if (Array.isArray(value)) {
      const n = Math.min(4, value.length);
      if (!n) return 0;
      let sum = 0;
      for (let i = 0; i < n; i++) {
        const at = Math.round(i * (value.length - 1) / Math.max(1, n - 1));
        const item = Object.getOwnPropertyDescriptor(value, at);
        if (!item || !('value' in item)) return;
        const bytes = estimate(item.value, budget, depth + 1);
        if (bytes === undefined) return;
        sum += bytes;
      }
      return Math.round(sum * value.length / n);
    }
    const proto = Object.getPrototypeOf(value);
    if (proto !== Object.prototype && proto !== null) return;
    let total = 0;
    let visited = 0;
    for (const key in value) {
      if (++visited > 16 || !Object.hasOwn(value, key)) return;
      const desc = Object.getOwnPropertyDescriptor(value, key);
      if (!desc || !('value' in desc)) return;
      const part = estimate(desc.value, budget, depth + 1);
      if (part === undefined) return;
      total += part + utf8(key);
    }
    return total;
  }

  function measure(row: Traffic, value: unknown, at: number, web = false) {
    if (at - lastInput >= 30000) row.idle++;
    const hidden = document.visibilityState === 'hidden';
    if (hidden) {
      stats.background.writes++;
      if (at - lastInput >= 30000) stats.background.idle++;
    }
    let bytes: number | undefined;
    try {
      if (typeof value === 'string') bytes = utf8(value);
      else if (!web) bytes = estimate(value);
    } catch { /* unsupported payload */ }
    if (bytes === undefined || !Number.isSafeInteger(bytes) || bytes < 0 || bytes > 1e12 - row.bytes) {
      row.unknown++;
      return;
    }
    row.bytes += bytes;
    if (hidden) stats.background.bytes += bytes;
    if ((typeof value === 'string' && value.length <= 256) || value instanceof Blob ||
        value instanceof ArrayBuffer || ArrayBuffer.isView(value)) row.exact++;
    else row.sampled++;
    return bytes;
  }

  // One ephemeral fingerprint per storage area. No keys or payloads leave the call.
  function fingerprint(part: unknown, hash = 2166136261) {
    if (typeof part !== 'number' && typeof part !== 'string') return;
    const text = String(part);
    if (text.length > 512) return;
    hash = Math.imul(hash ^ (typeof part === 'number' ? 513 : text.length), 16777619);
    for (let i = 0; i < text.length; i++) hash = Math.imul(hash ^ text.charCodeAt(i), 16777619);
    return hash;
  }
  type Point = { at: number; bytes?: number; id?: number };
  const previous = new Map<Traffic, Point>();
  for (const row of Object.values(stats.traffic)) previous.set(row, { at: 0 });
  function record(row: Traffic, id?: number, at = 0, bytes?: number) {
    const prior = previous.get(row);
    if (!prior) return;
    if (id !== undefined && prior.id === id && at >= prior.at) {
      const gap = at - prior.at;
      row.repeats++;
      row.gapMs += gap;
      if (gap <= 300 && prior.bytes !== undefined && bytes !== undefined) {
        row.candidates++;
        row.candidateBytes += prior.bytes;
      }
    }
    prior.id = id;
    prior.at = at;
    prior.bytes = bytes;
  }
  type Method = 'sets' | 'adds' | 'deletes' | 'clears';
  type Call = (target: Function, receiver: unknown, args: unknown[]) => unknown;

  function hook(proto: object, key: string, call: Call) {
    const desc = Object.getOwnPropertyDescriptor(proto, key);
    if (!desc || typeof desc.value !== 'function') throw Error('Unavailable method');
    const wrapped = new Proxy(desc.value, {
      apply(target, receiver, args) {
        return stats.running ? call(target, receiver, args) : apply(target, receiver, args);
      },
    });
    const intact = () => Object.getOwnPropertyDescriptor(proto, key)?.value === wrapped;
    Object.defineProperty(proto, key, { ...desc, value: wrapped });
    hooks.push({ intact, undo() { if (intact()) Object.defineProperty(proto, key, desc); } });
  }

  // The site folds subsequent edits into its own pending record. Never delay IDB calls.
  const pilot = stats.pilot;
  let release = () => {};
  let unlock = () => {};
  let ownsLock = false;
  let channel: BroadcastChannel | undefined;
  let lastRun = 0;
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
    if (location.origin !== 'https://chatgpt.com') return;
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
  function installScheduler(schedule: DraftRule) {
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
      if (location.href !== 'https://chatgpt.com/') pause('navigation');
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
        if (location.href !== 'https://chatgpt.com/') pause('navigation');
        else if (!navigator.onLine) pause('offline');
        else if (!stats.intact || !hooks.every(h => h.intact())) pause('changed');
        else if (ownsLock && now() - inputAt <= 100 && document.visibilityState === 'visible' &&
            document.activeElement?.getAttribute('role') === 'textbox') {
          const stack = new Error().stack ?? '';
          const frames = stack.split('\n');
          const i = frames.findIndex(f => f.includes(schedule.scheduler + ')'));
          match = i > 0 && !!frames[i + 1]?.includes(schedule.update + ')') &&
            !!frames[i + 2]?.includes(schedule.draft + ')') &&
            schedule.callers.some(c => frames[i + 3]?.includes(c + ')')) &&
            Function.prototype.toString.call(fn) === schedule.callback;
          // Changed asset hashes also invalidate the reviewed draft stack.
          if (!match && (stack.includes(schedule.draft) || stack.includes(schedule.scheduler) ||
              (stack.includes(schedule.assetBase) && Function.prototype.toString.call(fn) === schedule.callback))) {
            pause('scheduler');
          }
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
    if (location.origin !== 'https://chatgpt.com' || args[1] !== 'codex.browser.persistedAtomState' ||
        store.transaction.db.name !== 'codex-browser-host' || store.name !== 'records') return;
    const value = args[0];
    if (pilot.state !== 'off') {
      const valid = ['composer-prompt-drafts-v2', 'chatgpt-conversation-prompt-drafts-v2'].every(key => {
        const field = value && typeof value === 'object' && Object.getOwnPropertyDescriptor(value, key)?.value;
        return field && typeof field === 'object' && !Array.isArray(field);
      });
      if (!valid || store.transaction.db.version !== 1 || store.transaction.mode !== 'readwrite') pause('schema');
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
      confirmed(generation);
      if (ownsLock && pilot.state === 'waiting') pilot.state = 'active';
    }, { once: true });
    const tx = store.transaction;
    tx.addEventListener('abort', () => pause(storageError(tx.error, 'aborted')), { once: true });
  }

  // Only counts are held per live transaction. A request success alone is not a commit.
  type Batch = { total: number; errors: number; point?: Point };
  const transactions = new WeakMap<IDBTransaction, Batch>();
  function track(request: IDBRequest, point?: Point) {
    const tx = request.transaction;
    if (!tx) return;
    let group = transactions.get(tx);
    if (!group) {
      const batch: Batch = { total: 0, errors: 0, point };
      group = batch;
      transactions.set(tx, batch);
      tx.addEventListener('complete', () => {
        stats.committed++;
        stats.indexedDB.succeeded += batch.total - batch.errors;
        stats.indexedDB.failed += batch.errors;
        const last = batch.total === 1 && !batch.errors ? batch.point : undefined;
        record(stats.traffic.indexedDB, last?.id, last?.at, last?.bytes);
      }, { once: true });
      tx.addEventListener('abort', () => {
        stats.aborted++;
        stats.indexedDB.failed += batch.total;
        record(stats.traffic.indexedDB);
      }, { once: true });
    }
    group.total++;
    if (point && group.total === 1) {
      request.addEventListener('success', () => {
        try {
          const store = request.source as IDBObjectStore;
          const db = fingerprint(tx.db.name);
          const area = db === undefined ? undefined : fingerprint(store.name, db);
          if (area !== undefined) point.id = fingerprint(request.result, area);
        } catch { /* no usable key */ }
      }, { once: true });
    }
    // A site may preventDefault on a request error and still commit the transaction.
    const batch = group;
    request.addEventListener('error', () => { batch.errors++; }, { once: true });
  }

  function database(method: Method): Call {
    return (target, receiver, args) => {
      stats.indexedDB[method]++;
      let request: IDBRequest;
      try {
        request = apply(target, receiver, args);
      } catch (error) {
        stats.indexedDB.failed++;
        pause(storageError(error));
        record(stats.traffic.indexedDB);
        throw error;
      }
      try {
        const at = now();
        const bytes = method === 'sets' || method === 'adds'
          ? measure(stats.traffic.indexedDB, args[0], at) : undefined;
        track(request, method === 'sets' ? { at, bytes } : undefined);
        const store = receiver as IDBObjectStore;
        if (method === 'sets') checkTarget(store, args, request);
        if ((method === 'clears' || method === 'deletes') && store.name === 'records' &&
            store.transaction.db.name === 'codex-browser-host' &&
            (method === 'clears' || args[0] === 'codex.browser.persistedAtomState')) pause('reset');
      } catch { stats.intact = false; pause('changed'); }
      return request;
    };
  }

  function storage(key: 'localStorage' | 'sessionStorage') {
    try { return window[key]; } catch { return undefined; }
  }
  const local = storage('localStorage');
  const session = storage('sessionStorage');
  const getItem = window.Storage?.prototype.getItem;
  function web(method: Method): Call {
    return (target, receiver, args) => {
      const row = local && receiver === local ? stats.localStorage
        : session && receiver === session ? stats.sessionStorage : undefined;
      if (!row) return apply(target, receiver, args);
      const area = row === stats.localStorage ? stats.traffic.localStorage : stats.traffic.sessionStorage;
      row[method]++;
      let equal: boolean | undefined;
      // Do not coerce objects a second time or read existing values in normal mode.
      if (stats.compare && method === 'sets' &&
          typeof args[0] === 'string' && typeof args[1] === 'string') {
        try { equal = apply(getItem, receiver, [args[0]]) === args[1]; } catch { /* skip comparison */ }
      }
      try {
        const result = apply(target, receiver, args);
        row.succeeded++;
        if (equal !== undefined) row.compared++;
        if (equal) row.duplicates++;
        try {
          const at = now();
          if (method === 'sets') {
            const bytes = measure(area, args[1], at, true);
            record(area, equal ? undefined : fingerprint(args[0]), at, bytes);
          } else record(area);
        } catch { stats.intact = false; pause('changed'); }
        return result;
      } catch (error) {
        row.failed++;
        pause(storageError(error));
        record(area);
        throw error;
      }
    };
  }

  let lastReport = '';
  function report(final: boolean) {
    if (!summaryEvent) return;
    const count = (r: Counts) => r.sets + r.adds + r.deletes + r.clears;
    const rows = [stats.indexedDB, stats.localStorage, stats.sessionStorage];
    const calls = rows.reduce((n, r) => n + count(r), 0);
    if (!calls) {
      if (final) window.dispatchEvent(new CustomEvent(summaryEvent, { detail: 'F' }));
      return;
    }
    const traffic = Object.values(stats.traffic);
    const totals = {
      calls, failures: rows.reduce((n, r) => n + r.failed, 0),
      bytes: traffic.reduce((n, r) => n + r.bytes, 0),
      unknown: traffic.reduce((n, r) => n + r.unknown, 0),
      indexedDB: count(stats.indexedDB), localStorage: count(stats.localStorage),
      sessionStorage: count(stats.sessionStorage),
      dbBytes: stats.traffic.indexedDB.bytes, localBytes: stats.traffic.localStorage.bytes,
      sessionBytes: stats.traffic.sessionStorage.bytes,
      repeats: traffic.reduce((n, r) => n + r.repeats, 0),
      candidateBytes: traffic.reduce((n, r) => n + r.candidateBytes, 0),
      adjusted: pilot.adjusted, pilotSessions: Number(pilot.state !== 'off'),
      paused: Number(pilot.state === 'paused'), limited: Number(!stats.intact),
    };
    if (!final) {
      const signature = JSON.stringify(totals);
      if (signature === lastReport) return;
      lastReport = signature;
    }
    const detail = (final ? 'F' : 'C') + JSON.stringify({ ...totals, durationMs: now() - started });
    window.dispatchEvent(new CustomEvent(summaryEvent, { detail }));
  }
  function checkpoint() { report(false); }
  function hidden() { if (document.visibilityState === 'hidden') checkpoint(); }
  const navigation = (window as Window & { navigation?: EventTarget }).navigation;
  function stop() {
    if (!stats.running) return;
    stats.running = false;
    try { release(); } finally { unlock(); }
    channel?.close();
    previous.clear();
    for (const name of events) window.removeEventListener(name, activity, true);
    for (const hook of hooks) {
      try { hook.undo(); } catch { stats.intact = false; }
    }
    if (scope[slot] === snapshot) delete scope[slot];
    window.removeEventListener('pagehide', stop, true);
    window.removeEventListener('save-my-ssd:stop-auto-v6', stop, true);
    window.removeEventListener('beforeunload', checkpoint, true);
    document.removeEventListener('visibilitychange', hidden, true);
    navigation?.removeEventListener('navigate', checkpoint, true);
    report(true);
  }
  function snapshot(end: boolean, disable = false): Snapshot {
    if (!hooks.every(hook => hook.intact())) stats.intact = false;
    if (!stats.intact) pause('changed');
    if (location.href !== 'https://chatgpt.com/') pause('navigation');
    if (!navigator.onLine) pause('offline');
    if (disable) pause('manual');
    if (end) stop();
    stats.elapsedMs = now() - started;
    return { ...stats, background: { ...stats.background }, pilot: { ...pilot }, traffic: { indexedDB: { ...stats.traffic.indexedDB },
      localStorage: { ...stats.traffic.localStorage }, sessionStorage: { ...stats.traffic.sessionStorage } },
      indexedDB: { ...stats.indexedDB },
      localStorage: { ...stats.localStorage }, sessionStorage: { ...stats.sessionStorage } };
  }
  try {
    if (window.IDBObjectStore) {
      const proto = IDBObjectStore.prototype;
      hook(proto, 'put', database('sets'));
      hook(proto, 'add', database('adds'));
      hook(proto, 'delete', database('deletes'));
      hook(proto, 'clear', database('clears'));
    }
    if (local || session) {
      const proto = Storage.prototype;
      hook(proto, 'setItem', web('sets'));
      hook(proto, 'removeItem', web('deletes'));
      hook(proto, 'clear', web('clears'));
    }
    if (!hooks.length) return null;
    if (rule && pilot.state === 'waiting') {
      try { installScheduler(rule); } catch { pause('scheduler'); }
    }
    Object.defineProperty(scope, slot, { value: snapshot, configurable: true });
    for (const name of events) window.addEventListener(name, activity, { capture: true, passive: true });
    if (summaryEvent) {
      window.addEventListener('beforeunload', checkpoint, true);
      document.addEventListener('visibilitychange', hidden, true);
      navigation?.addEventListener('navigate', checkpoint, true);
    }
    window.addEventListener('pagehide', stop, { once: true, capture: true });
    if (automatic) window.addEventListener('save-my-ssd:stop-auto-v6', stop, { once: true, capture: true });
    coordinate();
    return snapshot(false);
  } catch (error) {
    stop();
    throw error;
  }
}
