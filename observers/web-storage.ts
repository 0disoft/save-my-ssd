import type { Journal } from '../core/journal.ts';
import type { Snapshot } from '../core/observer.ts';
import type { PolicyHandle } from '../core/registry.ts';
import { apply, type Call, type Hooks, type Method } from './hooks.ts';
import type { Meter } from './estimator.ts';

declare const __IDB_ONLY__: boolean;
export function installWeb(stats: Snapshot, { hook, replace, gate }: Hooks, { measure, record, fingerprint, lightTime, stringSet }: Meter,
  { pause, storageError, webKey, webCommit }: PolicyHandle, now: () => number, log: Journal) {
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
      const matched = !__IDB_ONLY__ && webKey && receiver===local && (method==='clears'||(typeof webKey==='string'?args[0]===webKey:webKey(args[0])));
      if(!__IDB_ONLY__ && stats.pilot.targetOnly && !matched) return apply(target,receiver,args);
      const segment = log.begin?.();
      const draft = !__IDB_ONLY__ && matched && method==='sets' && segment?.target;
      if(draft) draft.requests++;
      const t = segment?.totals;
      if (t) { t.calls++; if (row === stats.localStorage) t.localStorage++; else t.sessionStorage++; }
      row[method]++;
      let equal: boolean | undefined;
      // Do not coerce objects a second time or read existing values in normal mode.
      if (stats.compare && method === 'sets' &&
          typeof args[0] === 'string' && typeof args[1] === 'string') {
        try { equal = apply(getItem, receiver, [args[0]]) === args[1]; } catch { /* skip comparison */ }
      }
      const clock = !__IDB_ONLY__ && matched && method==='sets' && gate && 'sync' in gate && typeof gate.sync==='function' ? gate.sync : undefined;
      const start=clock ? now() : 0;
      try {
        const result = apply(target, receiver, args);
        const elapsed=clock ? now()-start : 0;
        row.succeeded++;
        if (t) t.completed++;
        if (matched && method!=='sets') pause('reset');
        if (equal !== undefined) row.compared++;
        if (equal) row.duplicates++;
        try {
          if (method === 'sets') {
            const { idle, repeats, candidateBytes } = area;
            let bytes;
            if (!stats.compare && typeof args[1] === 'string') bytes = stringSet(area, args[0], args[1]);
            else {
              const at = stats.light ? lightTime() : now();
              bytes = measure(area, args[1], at, true);
              if (!equal) area.completedBytes += bytes ?? 0;
              if (!stats.light) record(area, equal ? undefined : fingerprint(args[0]), at, bytes);
            }
            if (!__IDB_ONLY__ && matched) {
              if(draft){
                draft.writes++;
                if(bytes===undefined)draft.missing++;
                else if(!equal)draft.targetBytes+=bytes;
              }
              if(typeof args[1]!=='string') pause('schema');
              else { webCommit?.(bytes); clock?.(elapsed); }
            }
            if (t && segment) {
              if (bytes === undefined) { t.unknown++; t.completedUnknown++; }
              t.bytes += bytes ?? 0;
              if (row === stats.localStorage) {
                t.localBytes += bytes ?? 0;
                if (!equal) t.localCompletedBytes += bytes ?? 0;
              } else t.sessionBytes += bytes ?? 0;
              if (equal) t.unchanged++;
              if (equal === undefined) t.equalityUnknown++;
              segment.recordPair(area, repeats, candidateBytes);
              segment.idle += area.idle - idle;
            }
          } else record(area);
        } catch { stats.intact = false; pause('changed'); }
        return result;
      } catch (error) {
        row.failed++;
        if(draft)draft.failed++;
        if (t) t.failures++;
        pause(storageError(error));
        record(area);
        throw error;
      } finally { if (segment) log.settle(segment); }
    };
  }

  if (!local && !session) return;
  const proto = Storage.prototype;
  // A plain method avoids the Proxy argument array on every setItem.
  // Forward unusual arities untouched, including missing-argument errors.
  const set = web('sets');
  if (!__IDB_ONLY__ && webKey || stats.compare || log.begin) hook(proto, 'setItem', set);
  else replace(proto, 'setItem', target => {
    // Bind once per storage area, retaining exact forwarding for other receivers.
    const bind = (store: Storage | undefined, name: 'localStorage' | 'sessionStorage') => ({
      put: target.bind(store), row: stats[name], area: stats.traffic[name],
    });
    const localWrite = bind(local, 'localStorage'), sessionWrite = bind(session, 'sessionStorage');
    return ({
      setItem(this: Storage, key: unknown, value: unknown) {
        if (!stats.running) return apply(target, this, arguments);
        if (arguments.length !== 2 || typeof value !== 'string')
          return set(target, this, Array.from(arguments));
        const write = this === local ? localWrite : this === session ? sessionWrite : null;
        if (!write) return apply(target, this, arguments);
        const { row, put, area } = write;
        row.sets++;
        let result;
        try { result = put(key, value); }
        catch (error) {
          row.failed++;
          record(area);
          pause(storageError(error));
          throw error;
        }
        row.succeeded++;
        try { stringSet(area, key, value); }
        catch { stats.intact = false; pause('changed'); }
        return result;
      },
    }).setItem;
  });
  hook(proto, 'removeItem', web('deletes'));
  hook(proto, 'clear', web('clears'));
}
