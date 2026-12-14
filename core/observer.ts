export type Command = 'read' | 'start' | 'compare' | 'stop';
export type Counts = { sets: number; adds: number; deletes: number; clears: number;
  succeeded: number; failed: number; compared: number; duplicates: number };
export type Snapshot = {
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
  const slot = Symbol.for('save-my-ssd.observer.v2');
  const scope = window as Window & { [slot]?: (stop: boolean) => Snapshot };
  const existing = scope[slot];
  if (existing) return existing(command === 'stop');
  if (command !== 'start' && command !== 'compare') return null;

  const counts = (): Counts => ({ sets: 0, adds: 0, deletes: 0, clears: 0,
    succeeded: 0, failed: 0, compared: 0, duplicates: 0 });
  const stats: Snapshot = {
    running: true, compare: command === 'compare', intact: true,
    indexedDB: counts(), localStorage: counts(), sessionStorage: counts(),
    committed: 0, aborted: 0,
  };
  const hooks: { intact: () => boolean; undo: () => void }[] = [];
  const apply = Reflect.apply;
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
  const transactions = new WeakMap<IDBTransaction, { total: number; errors: number }>();
  function track(request: IDBRequest) {
    const tx = request.transaction;
    if (!tx) return;
    let group = transactions.get(tx);
    if (!group) {
      const batch = { total: 0, errors: 0 };
      group = batch;
      transactions.set(tx, batch);
      tx.addEventListener('complete', () => {
        stats.committed++;
        stats.indexedDB.succeeded += batch.total - batch.errors;
        stats.indexedDB.failed += batch.errors;
      }, { once: true });
      tx.addEventListener('abort', () => {
        stats.aborted++;
        stats.indexedDB.failed += batch.total;
      }, { once: true });
    }
    group.total++;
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
        throw error;
      }
      try { track(request); } catch { stats.intact = false; }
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
        return result;
      } catch (error) {
        row.failed++;
        throw error;
      }
    };
  }

  function stop() {
    stats.running = false;
    for (const hook of hooks) {
      try { hook.undo(); } catch { stats.intact = false; }
    }
    if (scope[slot] === snapshot) delete scope[slot];
    window.removeEventListener('pagehide', stop);
  }
  function snapshot(end: boolean): Snapshot {
    if (!hooks.every(hook => hook.intact())) stats.intact = false;
    if (end) stop();
    return { ...stats, indexedDB: { ...stats.indexedDB },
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
    window.addEventListener('pagehide', stop, { once: true });
    return snapshot(false);
  } catch (error) {
    stop();
    throw error;
  }
}
