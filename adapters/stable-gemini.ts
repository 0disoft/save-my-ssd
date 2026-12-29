import { createLiveGemini as create } from './live-gemini.ts';
import type { Factory } from '../core/registry.ts';

// A synchronous owner read cannot wait for the extra debounce interval.
// Leave the experiment and its consent path unchanged until promotion.
export function guardDraftRead(factory: Factory): Factory {
  return (stats, hooks, now) => {
    const runtime = factory(stats, hooks, now);
    const match = runtime.webKey;
    if (typeof match !== 'function') throw Error('Expected Gemini draft matcher');
    let owner: unknown;
    return {
      ...runtime,
      webKey(key) {
        if (!match(key)) return false;
        owner = key;
        return true;
      },
      activate() {
        const local = window.localStorage;
        hooks.hook(Storage.prototype, 'getItem', (target, receiver, args) => {
          if (receiver === local && typeof owner === 'string' && args[0] === owner && stats.pilot.pending)
            runtime.pause('lifecycle');
          return Reflect.apply(target, receiver, args);
        });
        runtime.activate();
      },
    };
  };
}

export const createLiveGemini = guardDraftRead(create);
