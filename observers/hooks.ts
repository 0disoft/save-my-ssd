import type { Snapshot } from '../core/observer.ts';

export type Method = 'sets' | 'adds' | 'deletes' | 'clears';
export type Call = (target: Function, receiver: unknown, args: unknown[]) => unknown;
export const apply = Reflect.apply;
export function createHooks(stats: Snapshot) {
  const hooks: { intact: () => boolean; undo: () => void }[] = [];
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
  return { hook, hooks };
}
export type Hooks = ReturnType<typeof createHooks>;
