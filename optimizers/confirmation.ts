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
  let timer: number | undefined;
  return {
    arm() { timer ??= schedule(timeout,5000); },
    cancel() {
      if (timer !== undefined) clear(timer);
      timer = undefined;
    }
  };
}
