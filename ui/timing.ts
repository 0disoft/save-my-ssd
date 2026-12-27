import type { Snapshot } from '../core/observer';

// The scheduler may still have a receipt for a previous edit.
export function timingLabel({ running, intact, pilot }: Pick<Snapshot, 'running' | 'intact' | 'pilot'>) {
  if (!running || !intact || pilot.state === 'paused' || pilot.state === 'off') return;
  if (pilot.state === 'waiting') return 'checking';
  if (pilot.pending) return 'timing';
  if (!pilot.adjusted) return 'native';
  return pilot.confirmed ? 'confirmed' : 'waiting';
}

type Selection = 'select-rule' | 'saved' | 'check-access' | 'resume-site' | 'draft-scope' | 'unsupported' | false | undefined;

// A manual session can be active even when no automatic grant is saved.
// The live phase and safety reason already have dedicated, visible fields.
export function timingNotice(selection: Selection, locked: boolean, missingApi: boolean,
  stats?: Pick<Snapshot, 'running' | 'pilot'> | null) {
  if (locked) return stats?.pilot.reason === 'locked' ? undefined : 'locked';
  if (selection === 'resume-site' || selection === 'check-access') return selection;
  if (stats?.pilot.reason) return;
  if (missingApi) return 'missing-api';
  if (selection !== 'saved' && selection !== 'select-rule') return selection || undefined;
  if (stats?.running && stats.pilot.state !== 'off') return;
  if (selection !== 'saved') return selection;
  if (stats) return 'nextVisit';
}
