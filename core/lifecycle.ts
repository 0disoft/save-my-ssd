declare const __STAGED_JOURNAL__: boolean;
import { journal, type Journal } from './journal.ts';
import type { Snapshot } from './observer.ts';
import type { PolicyHandle } from '../core/registry.ts';
import type { Meter } from '../observers/estimator.ts';
import type { Hooks } from '../observers/hooks.ts';

export function lifecycle(stats: Snapshot, { hooks, gate }: Hooks, meter: Meter, draft: PolicyHandle,
  now: () => number, started: number, slot: symbol, route: string | undefined, summaryEvent?: string | null) {
  const listeners = new AbortController();
  const options = { capture: true, signal: listeners.signal };
  const { pilot, automatic } = stats;
  const { pause } = draft;
  // A missing stage (e.g. navigation) aborts startup before installing hooks.
  const staged = typeof __STAGED_JOURNAL__ !== 'undefined' && __STAGED_JOURNAL__;
  const create = staged && summaryEvent ? Reflect.get(window,summaryEvent) : staged ? undefined : journal;
  if (staged && summaryEvent) Reflect.deleteProperty(window,summaryEvent);
  const log:Journal = summaryEvent ? create(stats, summaryEvent, now, started, !!route)
    : {begin:undefined,settle(){},report(){}};
  let inputs = 0;
  let comparable = !!route && (!stats.light || !!gate) && !stats.compare;
  let prepared: EventTarget | null=null, kind='', at=0;
  function input(event: Event) {
    if (event.isTrusted && event.target instanceof HTMLElement && event.target.isContentEditable &&
        event.target.getAttribute('role') === 'textbox') {
      if(event.type==='beforeinput'){
        prepared=event.target;
        kind=(event as InputEvent).inputType;
        at=event.timeStamp;
        gate?.input(event as InputEvent);
        queueMicrotask(()=>{
          if(event.defaultPrevented && prepared===event.target && at===event.timeStamp){prepared=null;gate?.reset();}
        });
      } else {
        inputs++;
        if(prepared!==event.target || kind!==(event as InputEvent).inputType ||
          event.timeStamp-at>100)gate?.input(event as InputEvent);
        prepared=null;
      }
    }
  }
  function lock() { pause('locked'); }
  function moved() { comparable = false; }
  function checkpoint() { log.report(false, 0); }
  function hidden() {
    prepared=null;
    gate?.reset();
    if (document.visibilityState === 'hidden') checkpoint();
    else {
      draft.checkPage();
      if (!hooks.every(h => h.intact())) pause('changed');
    }
  }
  const navigation = (window as Window & { navigation?: EventTarget }).navigation;
  function preventRestart() {
    if (automatic) window.dispatchEvent(new Event('save-my-ssd:no-restart'));
  }
  function stop() {
    if (!stats.running) return;
    comparable = comparable && draft.comparable();
    stats.running = false;
    if (!hooks.every(hook => hook.intact())) stats.intact = false;
    if (!stats.intact || pilot.reason && pilot.reason !== 'navigation') preventRestart();
    listeners.abort();
    draft.stop();
    meter.stop();
    for (const hook of hooks) {
      try { hook.undo(); } catch { stats.intact = false; }
    }
    if (Reflect.get(window, slot) === snapshot) Reflect.deleteProperty(window, slot);
    log.report(true, comparable && location.href === route ? inputs : 0);
  }
  function snapshot(end: boolean, disable = false): Snapshot {
    if (!hooks.every(hook => hook.intact())) stats.intact = false;
    if (!stats.intact) pause('changed');
    draft.checkPage();
    if (end || disable) preventRestart();
    if (disable) pause('manual');
    if (end) stop();
    stats.elapsedMs = now() - started;
    return structuredClone(stats);
  }
  function start() {
    Object.defineProperty(window, slot, { value: snapshot, configurable: true });
    meter.start();
    if (gate || summaryEvent && comparable) window.addEventListener('input', input, options);
    if (gate) window.addEventListener('beforeinput',input,options);
    if (summaryEvent || gate) document.addEventListener('visibilitychange', hidden, options);
    if (summaryEvent) {
      if (comparable) {
        navigation?.addEventListener('currententrychange', moved, options);
      }
      window.addEventListener('beforeunload', checkpoint, options);
      navigation?.addEventListener('navigate', checkpoint, options);
    }
    if (!automatic) window.addEventListener('save-my-ssd:lock', lock, options);
    window.addEventListener('pagehide', stop, options);
    if (automatic) {
      window.addEventListener('save-my-ssd:stop-auto-v7', stop, options);
      window.addEventListener('save-my-ssd:disable', () => pause('manual'), options);
    }
  }
  return { start, snapshot, stop, log };
}
