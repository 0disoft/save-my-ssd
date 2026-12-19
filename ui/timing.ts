import type { Snapshot } from '../core/observer';

// The scheduler may still have a receipt for a previous edit.
export function timingLabel({ running, intact, pilot }: Pick<Snapshot, 'running' | 'intact' | 'pilot'>) {
  if (!running || !intact || pilot.state === 'paused' || pilot.state === 'off') return;
  if (pilot.state === 'waiting') return 'checking';
  if (pilot.pending) return 'timing';
  if (!pilot.adjusted) return 'native';
  return pilot.confirmed ? 'confirmed' : 'waiting';
}
