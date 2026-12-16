import type { Snapshot } from '../core/observer.ts';
import type { PauseReason } from '../core/safety.ts';

export function coordination(stats: Snapshot, pause: (reason: PauseReason) => void) {
  const pilot = stats.pilot;
  let unlock = () => {};
  let ownsLock = false, ready = false;
  function activate() {
    if (ownsLock && ready && pilot.state === 'waiting') pilot.state = 'active';
  }
  let channel: BroadcastChannel | undefined;
  // A Web Lock excludes racing pilots. Presence messages also protect an
  // observation-only tab. Messages can only cause a fallback, never activation.
  function coordinate() {
    try {
      channel = new BroadcastChannel('save-my-ssd.draft.v5');
      channel.onmessage = ({ data }) => {
        if (!stats.running || (data !== 'hello' && data !== 'present')) return;
        if (data === 'hello') channel?.postMessage('present');
        pause('conflict');
      };
      channel.onmessageerror = () => pause('coordination');
      channel.postMessage('hello');
      if (pilot.state !== 'waiting') return;
      void navigator.locks.request('save-my-ssd.draft.v5', { ifAvailable: true }, lock => {
        if (!stats.running || pilot.state !== 'waiting') return;
        if (!lock) return pause('conflict');
        ownsLock = true;
        activate();
        return new Promise<void>(resolve => { unlock = resolve; });
      }).catch(() => pause('coordination'));
    } catch { pause('coordination'); }
  }
  return { coordinate, held: () => ownsLock, ready() { ready = true; activate(); },
    release() { ownsLock = false; unlock(); }, close: () => channel?.close() };
}
