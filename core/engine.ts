import type { Snapshot, Command, Counts, Traffic } from './observer.ts';
import type { Factory, PolicyHandle } from './registry.ts';
import { createHooks } from '../observers/hooks.ts';
import { createMeter } from '../observers/estimator.ts';
import { installDatabase } from '../observers/indexeddb.ts';
import { installWeb } from '../observers/web-storage.ts';
import { lifecycle } from './lifecycle.ts';

const noop = () => {};
const passive: PolicyHandle = {
  activate: noop, coordinate: noop, stop: noop, checkPage: noop, comparable: () => false,
  pause: noop, storageError: (_, fallback) => fallback ?? 'storage', onRequest: noop,
};

export default function observe(host: string, command: Command, approval?: string | null,
  protocol = 'https:', automatic = false, summaryEvent?: string | null, light = false, token?: string | null): Snapshot | null {
  if (!['https:', 'http:'].includes(protocol) || location.protocol !== protocol ||
      location.host !== host || window !== window.top) return null;
  Reflect.get(window, Symbol.for('save-my-ssd.observer.v6'))?.(true);
  const slot = Symbol.for('save-my-ssd.observer.v7');
  const scope = window as Window & { [slot]?: (stop: boolean, disable?: boolean) => Snapshot };
  const load = token && Reflect.get(window, token);
  if (token) Reflect.deleteProperty(window, token);
  const existing = scope[slot];
  if (existing) return existing(command === 'stop', command === 'disable');
  if (command !== 'start' && command !== 'compare') return null;
  if (['v2','v3','v4','v5','v6'].some(v => Reflect.has(scope, Symbol.for('save-my-ssd.observer.' + v)))) throw Error('Reload after update');

  const policy: { create: Factory; route?: string; enable: boolean } =
    (load && load(approval)) ?? { create: () => passive, enable: false };
  const counts = (): Counts => ({ sets: 0, adds: 0, deletes: 0, clears: 0,
    succeeded: 0, failed: 0, compared: 0, duplicates: 0 });
  const traffic = (): Traffic => ({ bytes: 0, completedBytes: 0, exact: 0, sampled: 0, unknown: 0, idle: 0,
    repeats: 0, gapMs: 0, candidates: 0, candidateBytes: 0 });
  const stats: Snapshot = {
    light: light && command !== 'compare',
    automatic, background: { writes: 0, bytes: 0, idle: 0 },
    pilot: { state: policy.enable ? 'waiting' : 'off',
      confirmed: false, writes: 0, adjusted: 0, reason: null, pending: 0 },
    elapsedMs: 0,
    traffic: { indexedDB: traffic(), localStorage: traffic(), sessionStorage: traffic() },
    running: true, compare: command === 'compare', intact: true,
    indexedDB: counts(), localStorage: counts(), sessionStorage: counts(),
    committed: 0, aborted: 0,
  };
  const now = () => Math.floor(performance.now());
  const started = now();
  const registry = createHooks(stats);
  const meter = createMeter(stats, now, started);
  const draft = policy.create(stats, registry, now);
  const session = lifecycle(stats, registry, meter, draft, now, started, slot, policy.route, summaryEvent);
  try {
    installDatabase(stats, registry, meter, draft, now, session.log);
    installWeb(stats, registry, meter, draft, now, session.log);
    if (!registry.hooks.length) return null;
    if (stats.pilot.state === 'waiting') {
      try { draft.activate(); } catch { draft.pause('scheduler'); }
    }
    session.start();
    draft.coordinate();
    return session.snapshot(false);
  } catch (error) {
    session.stop();
    throw error;
  }
}
