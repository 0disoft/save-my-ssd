import type { Snapshot, Counts } from './observer.ts';
import type { DraftRuntime } from '../adapters/chatgpt-runtime.ts';
import type { Meter } from '../observers/estimator.ts';
import type { Hooks } from '../observers/hooks.ts';

export function lifecycle(stats: Snapshot, { hooks }: Hooks, meter: Meter, draft: DraftRuntime,
  now: () => number, started: number, slot: symbol, summaryEvent?: string | null) {
  const { pilot, automatic } = stats;
  const { pause } = draft;
  let lastReport = '';
  let inputs = 0;
  let comparable = location.href === 'https://chatgpt.com/' && !stats.light && !stats.compare;
  function input(event: Event) {
    if (event.isTrusted && event.target instanceof HTMLElement && event.target.isContentEditable &&
        event.target.getAttribute('role') === 'textbox') inputs++;
  }
  function moved() { comparable = false; }
  function report(final: boolean) {
    if (!summaryEvent) return;
    const count = (r: Counts) => r.sets + r.adds + r.deletes + r.clears;
    const rows = [stats.indexedDB, stats.localStorage, stats.sessionStorage];
    const calls = rows.reduce((n, r) => n + count(r), 0);
    if (!calls) {
      if (final) window.dispatchEvent(new CustomEvent(summaryEvent, { detail: 'F' }));
      return;
    }
    const traffic = Object.values(stats.traffic);
    const totals = {
      calls, failures: rows.reduce((n, r) => n + r.failed, 0),
      bytes: traffic.reduce((n, r) => n + r.bytes, 0),
      unknown: traffic.reduce((n, r) => n + r.unknown, 0),
      indexedDB: count(stats.indexedDB), localStorage: count(stats.localStorage),
      sessionStorage: count(stats.sessionStorage),
      dbBytes: stats.traffic.indexedDB.bytes, localBytes: stats.traffic.localStorage.bytes,
      sessionBytes: stats.traffic.sessionStorage.bytes,
      repeats: traffic.reduce((n, r) => n + r.repeats, 0),
      candidateBytes: traffic.reduce((n, r) => n + r.candidateBytes, 0),
      lightSessions: Number(stats.light), adjusted: pilot.adjusted, pilotSessions: Number(pilot.state !== 'off'),
      paused: Number(pilot.state === 'paused'), limited: Number(!stats.intact),
    };
    if (!final) {
      const signature = JSON.stringify(totals);
      if (signature === lastReport) return;
      lastReport = signature;
    }
    const db = stats.indexedDB;
    const settled = count(db) === db.succeeded + db.failed;
    const extra = final ? { idle: traffic.reduce((n, r) => n + r.idle, 0),
      inputs: settled && comparable && location.href === 'https://chatgpt.com/' ? inputs : 0,
      writes: pilot.writes } : {};
    const detail = (final ? 'F' : 'C') + JSON.stringify({ ...totals, ...extra, durationMs: now() - started });
    window.dispatchEvent(new CustomEvent(summaryEvent, { detail }));
  }
  function checkpoint() { report(false); }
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
    window.removeEventListener('pagehide', stop, true);
    window.removeEventListener('save-my-ssd:stop-auto-v6', stop, true);
    window.removeEventListener('beforeunload', checkpoint, true);
    document.removeEventListener('visibilitychange', hidden, true);
    navigation?.removeEventListener('navigate', checkpoint, true);
    report(true);
  }
  function snapshot(end: boolean, disable = false): Snapshot {
    if (!hooks.every(hook => hook.intact())) stats.intact = false;
    if (!stats.intact) pause('changed');
    draft.checkPage();
    if (disable) pause('manual');
    if (end) stop();
    stats.elapsedMs = now() - started;
    return { ...stats, background: { ...stats.background }, pilot: { ...pilot }, traffic: { indexedDB: { ...stats.traffic.indexedDB },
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
    window.addEventListener('pagehide', stop, { once: true, capture: true });
    if (automatic) window.addEventListener('save-my-ssd:stop-auto-v6', stop, { once: true, capture: true });
  }
  return { start, snapshot, stop };
}
