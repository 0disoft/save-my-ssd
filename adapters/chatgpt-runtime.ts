import type { Snapshot } from '../core/observer.ts';
import { draftUrl, matchDraft } from './chatgpt.ts';
import { createScheduler } from '../optimizers/scheduler.ts';
import type { Hooks, Method } from '../observers/hooks.ts';

export function createDraftRuntime(stats: Snapshot, hooks: Hooks, now: () => number,
  route: string = draftUrl, matchTimer: (stack: string, callback: string) => ReturnType<typeof matchDraft> = matchDraft,
  validScope?: (drafts: object) => boolean, links?: import('../optimizers/receipts').Links, delayMs=1000) {
  const records=(store:IDBObjectStore)=>store.name==='records' && store.transaction.db.name==='codex-browser-host';
  function isTarget(method: Method, store: IDBObjectStore, args: unknown[]) {
    return method === 'sets' && args[1] === 'codex.browser.persistedAtomState' &&
      records(store);
  }
  function validRecord(store: IDBObjectStore, value: unknown) {
    const record = (v: unknown) => !!v && typeof v === 'object' &&
      (Object.getPrototypeOf(v) === Object.prototype || Object.getPrototypeOf(v) === null);
    const valid = record(value) && ['composer-prompt-drafts-v2', 'chatgpt-conversation-prompt-drafts-v2'].every(key => {
      const field = Object.getOwnPropertyDescriptor(value, key)?.value;
      return record(field) && (!validScope || key !== 'chatgpt-conversation-prompt-drafts-v2' || validScope(field));
    });
    return valid && store.transaction.db.version === 1 && store.transaction.mode === 'readwrite';
  }
  function resets(method: Method, store: IDBObjectStore, args: unknown[]) {
    return (method === 'clears' || method === 'deletes') && records(store) &&
      (method === 'clears' || args[0] === 'codex.browser.persistedAtomState' ||
        args[0] instanceof IDBKeyRange && args[0].includes('codex.browser.persistedAtomState'));
  }
  return createScheduler(stats, hooks, now, {
    route, matchTimer, nativeMs:250, delayMs, database:{isTarget, validRecord, resets, links}
  });
}
