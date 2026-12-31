import { pressure, type Timing } from './adaptive.ts';
import { counts, traffic } from './counters.ts';
import type { Snapshot, Command } from './observer.ts';
import type { Factory, PolicyHandle } from './registry.ts';
import { createHooks } from '../observers/hooks.ts';
import { createMeter } from '../observers/estimator.ts';
import { installDatabase } from '../observers/indexeddb.ts';
import { installWeb } from '../observers/web-storage.ts';
import { lifecycle } from './lifecycle.ts';

declare const __IDB_ONLY__: boolean;
declare const __NO_POLICY__: boolean;
const noop = () => {};
const passive: PolicyHandle = {
  activate: noop, coordinate: noop, stop: noop, checkPage: noop, comparable: () => false,
  pause: noop, storageError: (_, fallback) => fallback ?? 'storage', onRequest: noop,
};

export default function observe(host: string, command: Command, approval?: string | null,
  protocol = 'https:', automatic = false, summaryEvent?: string | null, light = false, token?: string | null, adaptive = false, limit = 1000): Snapshot | null {
  if (!['https:', 'http:'].includes(protocol) || location.protocol !== protocol ||
      location.host !== host || window !== window.top) return null;
  Reflect.get(window, Symbol.for('save-my-ssd.observer.v6'))?.(true);
  const slot = Symbol.for('save-my-ssd.observer.v7');
  const scope = window as Window & { [slot]?: (stop: boolean, disable?: boolean) => Snapshot };
  const load = !__NO_POLICY__ && token ? Reflect.get(window, token) : undefined;
  if (token) Reflect.deleteProperty(window, token);
  const existing = scope[slot];
  if (existing) return existing(command === 'stop', command === 'disable');
  if (command !== 'start' && command !== 'compare') return null;
  if (['v2','v3','v4','v5','v6'].some(v => Reflect.has(scope, Symbol.for('save-my-ssd.observer.' + v)))) throw Error('Reload after update');

  const policy: { create: Factory; timing?: Timing; route?: string; enable: boolean } =
    (load && load(approval)) ?? { create: () => passive, enable: false };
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
  const clock = performance;
  const now = () => Math.floor(clock.now());
  const started = now();
  const gate = !__NO_POLICY__ && adaptive && automatic && light && policy.enable ? pressure(now, limit, policy.timing) : undefined;
  // The control uses identical size sampling, but never takes a timer lock.
  if (gate && summaryEvent && limit === -1) stats.pilot.state = 'off';
  const registry = createHooks(stats, gate);
  const meter = createMeter(stats, now, started);
  const draft = policy.create(stats, registry, now);
  const session = lifecycle(stats, registry, meter, draft, now, started, slot, policy.route, summaryEvent);
  try {
    if (__IDB_ONLY__ || !draft.webKey || !gate || summaryEvent) installDatabase(stats, registry, meter, draft, now, session.log, gate);
    if (gate && !summaryEvent) stats.pilot.targetOnly = true;
    if (!stats.pilot.targetOnly || !__IDB_ONLY__ && draft.webKey) installWeb(stats, registry, meter, draft, now, session.log);
    if (!registry.hooks.length) return null;
    if (gate && !limit) draft.pause('ineffective');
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
