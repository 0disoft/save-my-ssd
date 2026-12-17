import type { PauseReason } from '../core/safety.ts';

export function storageError(error: unknown, fallback: PauseReason = 'storage'): PauseReason {
  if (error instanceof DOMException) {
    if (error.name === 'QuotaExceededError') return 'quota';
    if (error.name === 'SecurityError' || error.name === 'NotAllowedError') return 'denied';
    if (error.name === 'AbortError') return 'aborted';
  }
  return fallback;
}

// Never let a transaction that started before a delayed callback confirm it.
export function confirmation(timeout: () => void) {
  const clear = window.clearTimeout.bind(window);
  const schedule = window.setTimeout.bind(window);
  const pending = new Map<number,number>();
  return {
    arm(run:number) { pending.set(run,schedule(()=>{if(pending.delete(run))timeout()},5000)); },
    settle(run:number) {
      const timer=pending.get(run);
      if (timer === undefined) return false;
      clear(timer);
      return pending.delete(run);
    },
    idle:()=>!pending.size,
    cancel() {
      for (const timer of pending.values()) clear(timer);
      pending.clear();
    }
  };
}
