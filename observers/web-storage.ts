import type { Snapshot } from '../core/observer.ts';
import type { DraftRuntime } from '../adapters/chatgpt-runtime.ts';
import { apply, type Call, type Hooks, type Method } from './hooks.ts';
import type { Meter } from './estimator.ts';

export function installWeb(stats: Snapshot, { hook }: Hooks, { measure, record, fingerprint }: Meter,
  { pause, storageError }: DraftRuntime, now: () => number) {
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
          if (method === 'sets') {
            const at = now();
            const bytes = measure(area, args[1], at, true);
            if (!stats.light) record(area, equal ? undefined : fingerprint(args[0]), at, bytes);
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

  if (!local && !session) return;
  const proto = Storage.prototype;
  hook(proto, 'setItem', web('sets'));
  hook(proto, 'removeItem', web('deletes'));
  hook(proto, 'clear', web('clears'));
}
