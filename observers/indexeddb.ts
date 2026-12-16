import type { Pressure } from '../core/adaptive.ts';
import type { Journal, Segment } from '../core/journal.ts';
import type { Snapshot } from '../core/observer.ts';
import type { PolicyHandle } from '../core/registry.ts';
import { apply, type Call, type Hooks, type Method } from './hooks.ts';
import type { Meter, Point } from './estimator.ts';

export function installDatabase(stats: Snapshot, { hook }: Hooks, { measure, record, fingerprint, lightTime, quiet }: Meter,
  { pause, storageError, isTarget, onRequest }: PolicyHandle, now: () => number, log: Journal, gate?: Pressure) {

  const detailed = !stats.light;
  // Only counts are held per live transaction. A request success alone is not a commit.
  type Part = { total: number; errors: number; bytes: number; unknown: number; target?: Part };
  type Batch = { total: number; parts: Map<Segment | undefined, Part>; point?: Point };
  const transactions = new WeakMap<IDBTransaction, Batch>();
  const other = new WeakSet<IDBTransaction>();
  function track(request: IDBRequest, segment: Segment | undefined, bytes: number, unknown: number, target: boolean, point?: Point) {
    const tx = request.transaction;
    if (!tx) return;
    let group = transactions.get(tx);
    if (!group) {
      const batch: Batch = { total: +other.has(tx), parts: new Map(), point };
      group = batch;
      transactions.set(tx, batch);
      const requested = gate ? now() : 0;
      const revision = gate && !quiet(requested) ? gate.revision : undefined;
      // Keep this block-local even when the serialized MAIN script runs
      // without module strict mode (Annex B function hoisting).
      const finish = (committed: boolean) => {
        const area = stats.traffic.indexedDB;
        if (committed) stats.committed++;
        else stats.aborted++;
        for (const [s, part] of batch.parts) {
          const success = committed ? part.total - part.errors : 0;
          const size = committed ? part.bytes : 0;
          stats.indexedDB.succeeded += success;
          stats.indexedDB.failed += part.total - success;
          area.completedBytes += size;
          if (target && gate && revision !== undefined && batch.total === 1 && success && stats.running && !quiet(now())) {
            gate.completed(unknown ? undefined : bytes, revision, now()-requested);
            if (revision === gate.revision && !stats.pilot.pending && gate.settled(stats.pilot.adjusted)) pause('ineffective');
          }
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
            const d = s.target, p = part.target;
            if (d && p) {
              const ok = committed ? p.total - p.errors : 0;
              d.writes += ok;
              d.failed += p.total - ok;
              if (committed) { d.targetBytes += p.bytes; d.missing += p.unknown; }
            }
            log.settle(s);
          }
        }
      };
      tx.addEventListener('complete', () => finish(true), { once: true });
      tx.addEventListener('abort', () => finish(false), { once: true });
    }
    group.total++;
    let part = group.parts.get(segment);
    if (!part) {
      part = { total: 0, errors: 0, bytes: 0, unknown: 0 };
      group.parts.set(segment, part);
    }
    const draft = target && segment?.target && (part.target ??= { total: 0, errors: 0, bytes: 0, unknown: 0 });
    function count(p: Part) {
      p.total++;
      p.bytes += bytes;
      p.unknown += unknown;
    }
    count(part);
    if (draft) count(draft);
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
    function fail(p: Part) { p.errors++; p.bytes -= bytes; p.unknown -= unknown; }
    request.addEventListener('error', () => { fail(part); if (draft) fail(draft); }, { once: true });
    return group;
  }

  function database(method: Method): Call {
    return (target, receiver, args) => {
      let draft = false;
      try { draft = !!isTarget?.(method, receiver as IDBObjectStore, args); }
      catch { stats.intact = false; pause('changed'); }
      if (stats.pilot.targetOnly && !draft) {
        const request: IDBRequest = apply(target, receiver, args);
        try {
          const tx = request.transaction!;
          const group = transactions.get(tx);
          if (group) group.total++;
          else other.add(tx);
          onRequest(false, method, receiver as IDBObjectStore, args, request);
        } catch { stats.intact = false; pause('changed'); }
        return request;
      }
      const segment = log.begin?.();
      const t = segment?.totals;
      if (t) { t.calls++; t.indexedDB++; }
      stats.indexedDB[method]++;
      if (draft && segment?.target) segment.target.requests++;
      let request: IDBRequest;
      try {
        request = apply(target, receiver, args);
      } catch (error) {
        stats.indexedDB.failed++;
        if (draft && segment?.target) segment.target.failed++;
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
          ? measure(stats.traffic.indexedDB, args[0], at, false, draft && !!gate) : undefined;
        const unknown = Number(sized && bytes === undefined);
        if (segment && t) {
          t.unknown += unknown;
          t.bytes += bytes ?? 0;
          t.dbBytes += bytes ?? 0;
          segment.idle += stats.traffic.indexedDB.idle - idle;
        }
        const batch = track(request, segment, bytes ?? 0, unknown, draft, detailed && method === 'sets' && !quiet(at) ? { at, bytes } : undefined);
        onRequest(draft, method, receiver as IDBObjectStore, args, request, batch);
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
