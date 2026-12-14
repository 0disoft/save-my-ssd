import type { Pressure } from '../core/adaptive.ts';
import type { Snapshot } from '../core/observer.ts';

export type Method = 'sets' | 'adds' | 'deletes' | 'clears';
export type Call = (target: Function, receiver: unknown, args: unknown[]) => unknown;
export const apply = Reflect.apply;
export function createHooks(stats: Snapshot, gate?: Pressure) {
  const hooks: { intact: () => boolean; undo: () => void }[] = [];
  function replace(proto: object, key: string, wrap: (target: Function) => Function) {
    const desc = Object.getOwnPropertyDescriptor(proto, key);
    if (!desc || typeof desc.value !== 'function') throw Error('Unavailable method');
    const wrapped = wrap(desc.value);
    const intact = () => Object.getOwnPropertyDescriptor(proto, key)?.value === wrapped;
    Object.defineProperty(proto, key, { ...desc, value: wrapped });
    hooks.push({ intact, undo() { if (intact()) Object.defineProperty(proto, key, desc); } });
  }
  function hook(proto: object, key: string, call: Call) {
    // Adaptive mode only narrows eligibility. The reviewed adapter still
    // enforces exact caller, recent trusted input, lock and route checks.
    if (gate && key === 'setTimeout') {
      const schedule = call;
      call = (fn, self, args) => args[1] === 250 && gate.ready()
        ? schedule(fn, self, args) : apply(fn, self, args);
    }
    replace(proto, key, original => new Proxy(original, {
      apply(target, receiver, args) {
        return stats.running ? call(target, receiver, args) : apply(target, receiver, args);
      },
    }));
  }
  return { hook, hooks, replace };
}
export type Hooks = ReturnType<typeof createHooks>;
