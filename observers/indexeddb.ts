import type { Journal, Segment } from '../core/journal.ts';
import type { Snapshot } from '../core/observer.ts';
import type { PolicyHandle } from '../core/registry.ts';
import { apply, type Call, type Hooks, type Method } from './hooks.ts';
import type { Meter, Point } from './estimator.ts';

export function installDatabase(stats: Snapshot, { hook }: Hooks, { measure, record, fingerprint, lightTime }: Meter,
  { pause, storageError, onRequest }: PolicyHandle, now: () => number, log: Journal) {

  const detailed = !stats.light;
  // Only counts are held per live transaction. A request success alone is not a commit.
  type Part = { total: number; errors: number; bytes: number; unknown: number };
  type Batch = { total: number; parts: Map<Segment | undefined, Part>; point?: Point };
  const transactions = new WeakMap<IDBTransaction, Batch>();
  function track(request: IDBRequest, segment: Segment | undefined, bytes: number, unknown: number, point?: Point) {
    const tx = request.transaction;
    if (!tx) return;
    let group = transactions.get(tx);
    if (!group) {
      const batch: Batch = { total: 0, parts: new Map(), point };
      group = batch;
      transactions.set(tx, batch);
      function finish(committed: boolean) {
        const area = stats.traffic.indexedDB;
        if (committed) stats.committed++;
        else stats.aborted++;
        for (const [s, part] of batch.parts) {
          const success = committed ? part.total - part.errors : 0;
          const size = committed ? part.bytes : 0;
          stats.indexedDB.succeeded += success;
          stats.indexedDB.failed += part.total - success;
          area.completedBytes += size;
          const last = batch.total === 1 && success ? batch.point : undefined;
          const { repeats, candidateBytes } = area;
          if (detailed) record(area, last?.id, last?.at, last?.bytes);
          if (s) {
            const t = s.totals;
            t.completed += success;
            t.failures += part.total - success;
            t.dbCompletedBytes += size;
            if (committed) t.completedUnknown += part.unknown;
            t.repeats += area.repeats - repeats;
            t.candidateBytes += area.candidateBytes - candidateBytes;
            log.settle(s);
          }
        }
      }
      tx.addEventListener('complete', () => finish(true), { once: true });
      tx.addEventListener('abort', () => finish(false), { once: true });
    }
    group.total++;
    let part = group.parts.get(segment);
    if (!part) {
      part = { total: 0, errors: 0, bytes: 0, unknown: 0 };
      group.parts.set(segment, part);
    }
    part.total++;
    part.bytes += bytes;
    part.unknown += unknown;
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
    request.addEventListener('error', () => { part.errors++; part.bytes -= bytes; part.unknown -= unknown; }, { once: true });
  }

  function database(method: Method): Call {
    return (target, receiver, args) => {
      const segment = log.begin?.();
      const t = segment?.totals;
      if (t) { t.calls++; t.indexedDB++; }
      stats.indexedDB[method]++;
      let request: IDBRequest;
      try {
        request = apply(target, receiver, args);
      } catch (error) {
        stats.indexedDB.failed++;
        if (t && segment) { t.failures++; log.settle(segment); }
        pause(storageError(error));
        record(stats.traffic.indexedDB);
        throw error;
      }
      try {
        const at = detailed ? now() : lightTime();
        const idle = stats.traffic.indexedDB.idle;
        const sized = method === 'sets' || method === 'adds';
        const bytes = sized
          ? measure(stats.traffic.indexedDB, args[0], at) : undefined;
        const unknown = Number(sized && bytes === undefined);
        if (segment && t) {
          t.unknown += unknown;
          t.bytes += bytes ?? 0;
          t.dbBytes += bytes ?? 0;
          segment.idle += stats.traffic.indexedDB.idle - idle;
        }
        track(request, segment, bytes ?? 0, unknown, detailed && method === 'sets' ? { at, bytes } : undefined);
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
