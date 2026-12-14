import type { Snapshot } from '../core/observer.ts';
import type { DraftRuntime } from '../adapters/chatgpt-runtime.ts';
import { apply, type Call, type Hooks, type Method } from './hooks.ts';
import type { Meter, Point } from './estimator.ts';

export function installDatabase(stats: Snapshot, { hook }: Hooks, { measure, record, fingerprint }: Meter,
  { pause, storageError, onRequest }: DraftRuntime, now: () => number) {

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
        track(request, !stats.light && method === 'sets' ? { at, bytes } : undefined);
        onRequest(method, receiver as IDBObjectStore, args, request);
      } catch { stats.intact = false; pause('changed'); }
      return request;
    };
  }

  if (!window.IDBObjectStore) return;
  const proto = IDBObjectStore.prototype;
  hook(proto, 'put', database('sets'));
  hook(proto, 'add', database('adds'));
  hook(proto, 'delete', database('deletes'));
  hook(proto, 'clear', database('clears'));
}
