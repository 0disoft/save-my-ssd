import { journal } from './journal.ts';
import type { Snapshot } from './observer.ts';
import type { PolicyHandle } from '../core/registry.ts';
import type { Meter } from '../observers/estimator.ts';
import type { Hooks } from '../observers/hooks.ts';

export function lifecycle(stats: Snapshot, { hooks }: Hooks, meter: Meter, draft: PolicyHandle,
  now: () => number, started: number, slot: symbol, route: string | undefined, summaryEvent?: string | null) {
  const { pilot, automatic } = stats;
  const { pause } = draft;
  const log = journal(stats, summaryEvent, now, started, !!route);
  let inputs = 0;
  let comparable = !!route && !stats.light && !stats.compare;
  function input(event: Event) {
    if (event.isTrusted && event.target instanceof HTMLElement && event.target.isContentEditable &&
        event.target.getAttribute('role') === 'textbox') inputs++;
  }
  function lock() { pause('locked'); }
  function moved() { comparable = false; }
  function checkpoint() { log.report(false, 0); }
  function hidden() { if (document.visibilityState === 'hidden') checkpoint(); }
  const navigation = (window as Window & { navigation?: EventTarget }).navigation;
  function stop() {
    if (!stats.running) return;
    comparable = comparable && draft.comparable();
    stats.running = false;
    if (!hooks.every(hook => hook.intact())) stats.intact = false;
    window.removeEventListener('input', input, true);
    navigation?.removeEventListener('currententrychange', moved, true);
    draft.stop();
    meter.stop();
    for (const hook of hooks) {
      try { hook.undo(); } catch { stats.intact = false; }
    }
    if (Reflect.get(window, slot) === snapshot) Reflect.deleteProperty(window, slot);
    window.removeEventListener('save-my-ssd:lock', lock, true);
    window.removeEventListener('pagehide', stop, true);
    window.removeEventListener('save-my-ssd:stop-auto-v7', stop, true);
    window.removeEventListener('beforeunload', checkpoint, true);
    document.removeEventListener('visibilitychange', hidden, true);
    navigation?.removeEventListener('navigate', checkpoint, true);
    log.report(true, comparable && location.href === route ? inputs : 0);
  }
  function snapshot(end: boolean, disable = false): Snapshot {
    if (!hooks.every(hook => hook.intact())) stats.intact = false;
    if (!stats.intact) pause('changed');
    draft.checkPage();
    if (disable) pause('manual');
    if (end) stop();
    stats.elapsedMs = now() - started;
    return { ...stats, ...stats.simulation && { simulation: [...stats.simulation] }, background: { ...stats.background }, pilot: { ...pilot }, traffic: { indexedDB: { ...stats.traffic.indexedDB },
      localStorage: { ...stats.traffic.localStorage }, sessionStorage: { ...stats.traffic.sessionStorage } },
      indexedDB: { ...stats.indexedDB },
      localStorage: { ...stats.localStorage }, sessionStorage: { ...stats.sessionStorage } };
  }
  function start() {
    Object.defineProperty(window, slot, { value: snapshot, configurable: true });
    meter.start();
    if (summaryEvent) {
      if (comparable) {
        window.addEventListener('input', input, true);
        navigation?.addEventListener('currententrychange', moved, true);
      }
      window.addEventListener('beforeunload', checkpoint, true);
      document.addEventListener('visibilitychange', hidden, true);
      navigation?.addEventListener('navigate', checkpoint, true);
    }
    if (!automatic) window.addEventListener('save-my-ssd:lock', lock, true);
    window.addEventListener('pagehide', stop, { once: true, capture: true });
    if (automatic) window.addEventListener('save-my-ssd:stop-auto-v7', stop, { once: true, capture: true });
  }
  return { start, snapshot, stop, log };
}
