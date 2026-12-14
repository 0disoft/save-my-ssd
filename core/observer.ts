export type Command = 'read' | 'start' | 'compare' | 'stop';
export type Counts = { sets: number; adds: number; deletes: number; clears: number;
  succeeded: number; failed: number; compared: number; duplicates: number };
export type Traffic = {
  bytes: number; exact: number; sampled: number; unknown: number; idle: number;
  repeats: number; gapMs: number; candidates: number; candidateBytes: number;
};
export type Snapshot = {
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

// This whole function runs in MAIN via scripting.executeScript. Keep it self-contained.
// No runtime messaging, storage writes, request payload copies or periodic tasks.
export function observe(host: string, command: Command): Snapshot | null {
  if (location.protocol !== 'https:' || location.host !== host || window !== window.top) return null;
  const slot = Symbol.for('save-my-ssd.observer.v3');
  const scope = window as Window & { [slot]?: (stop: boolean) => Snapshot };
  const existing = scope[slot];
  if (existing) return existing(command === 'stop');
  if (command !== 'start' && command !== 'compare') return null;
  if (Reflect.has(scope, Symbol.for('save-my-ssd.observer.v2'))) throw Error('Reload after update');

  const counts = (): Counts => ({ sets: 0, adds: 0, deletes: 0, clears: 0,
    succeeded: 0, failed: 0, compared: 0, duplicates: 0 });
  const traffic = (): Traffic => ({ bytes: 0, exact: 0, sampled: 0, unknown: 0, idle: 0,
    repeats: 0, gapMs: 0, candidates: 0, candidateBytes: 0 });
  const stats: Snapshot = {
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
    for (let i = 0; i < samples; i++) {
      // Eight short runs avoid sampling just one character of a periodic string.
      const at = length <= samples ? i : Math.floor((i >> 5) * (length - 32) / 7) + (i % 32);
      const c = value.charCodeAt(at);
      if (c < 128) bytes++;
      else if (c < 2048) bytes += 2;
      else if (((c & 0xfc00) === 0xd800 && (value.charCodeAt(at + 1) & 0xfc00) === 0xdc00) ||
               ((c & 0xfc00) === 0xdc00 && (value.charCodeAt(at - 1) & 0xfc00) === 0xd800)) bytes += 2;
      else bytes += 3;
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
    let bytes: number | undefined;
    try {
      if (!web || typeof value === 'string') bytes = estimate(value);
    } catch { /* unsupported payload */ }
    if (bytes === undefined || !Number.isSafeInteger(bytes) || bytes < 0 || bytes > 1e12 - row.bytes) {
      row.unknown++;
      return;
    }
    row.bytes += bytes;
    if ((typeof value === 'string' && value.length <= 256) || value instanceof Blob ||
        value instanceof ArrayBuffer || ArrayBuffer.isView(value)) row.exact++;
    else row.sampled++;
    return bytes;
  }

  // One ephemeral fingerprint per storage area. No keys or payloads leave the call.
  function fingerprint(...parts: unknown[]) {
    let hash = 2166136261;
    for (const part of parts) {
      if (typeof part !== 'number' && typeof part !== 'string') return;
      const text = String(part);
      if (text.length > 512) return;
      hash = Math.imul(hash ^ (typeof part === 'number' ? 513 : text.length), 16777619);
      for (let i = 0; i < text.length; i++) hash = Math.imul(hash ^ text.charCodeAt(i), 16777619);
    }
    return hash;
  }
  type Point = { at: number; bytes?: number; id?: number };
  const previous = new Map<Traffic, Point>();
  function record(row: Traffic, point?: Point) {
    const prior = previous.get(row);
    if (point?.id === undefined) { previous.delete(row); return; }
    if (prior?.id === point.id && point.at >= prior.at) {
      const gap = point.at - prior.at;
      row.repeats++;
      row.gapMs += gap;
      if (gap <= 300 && prior.bytes !== undefined && point.bytes !== undefined) {
        row.candidates++;
        row.candidateBytes += prior.bytes;
      }
    }
    previous.set(row, point);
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
        record(stats.traffic.indexedDB, batch.total === 1 && !batch.errors ? batch.point : undefined);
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
          point.id = fingerprint(tx.db.name, store.name, request.result);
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
        record(stats.traffic.indexedDB);
        throw error;
      }
      try {
        const at = now();
        const bytes = method === 'sets' || method === 'adds'
          ? measure(stats.traffic.indexedDB, args[0], at) : undefined;
        track(request, method === 'sets' ? { at, bytes } : undefined);
      } catch { stats.intact = false; }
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
            record(area, equal ? undefined : { at, bytes, id: fingerprint(args[0]) });
          } else record(area);
        } catch { stats.intact = false; }
        return result;
      } catch (error) {
        row.failed++;
        record(area);
        throw error;
      }
    };
  }

  function stop() {
    stats.running = false;
    previous.clear();
    for (const name of events) window.removeEventListener(name, activity, true);
    for (const hook of hooks) {
      try { hook.undo(); } catch { stats.intact = false; }
    }
    if (scope[slot] === snapshot) delete scope[slot];
    window.removeEventListener('pagehide', stop);
  }
  function snapshot(end: boolean): Snapshot {
    if (!hooks.every(hook => hook.intact())) stats.intact = false;
    if (end) stop();
    stats.elapsedMs = now() - started;
    return { ...stats, traffic: { indexedDB: { ...stats.traffic.indexedDB },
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
    Object.defineProperty(scope, slot, { value: snapshot, configurable: true });
    for (const name of events) window.addEventListener(name, activity, { capture: true, passive: true });
    window.addEventListener('pagehide', stop, { once: true });
    return snapshot(false);
  } catch (error) {
    stop();
    throw error;
  }
}
