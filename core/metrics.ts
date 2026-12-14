import type { Counts, Snapshot, Traffic } from './observer.ts';
import { reasons } from './safety.ts';

export const stores = ['indexedDB', 'localStorage', 'sessionStorage'] as const;
const fields = ['sets', 'adds', 'deletes', 'clears', 'succeeded', 'failed', 'compared', 'duplicates'] as const;
export const trafficSum = (s: Snapshot, key: keyof Traffic) => stores.reduce((n,k) => n + s.traffic[k][key], 0);
export function calls(row: Counts) {
  return row.sets + row.adds + row.deletes + row.clears;
}

function counter(n: unknown): n is number {
  return typeof n === 'number' && Number.isInteger(n) && n >= 0 && n <= 1e12;
}

// MAIN is page-controlled. Accept only a fixed-size set of scalar statistics.
export function isSnapshot(data: unknown): data is Snapshot {
  if (!data || typeof data !== 'object' || Object.keys(data).length !== (Object.hasOwn(data, 'simulation') ? 15 : 14)) return false;
  const s = data as Snapshot;
  if (typeof s.light !== 'boolean' || (s.light && s.compare)) return false;
  const bg = s.background;
  if (typeof s.automatic !== 'boolean' || !bg || typeof bg !== 'object' || Object.keys(bg).length !== 3 ||
      !counter(bg.writes) || !counter(bg.bytes) || !counter(bg.idle) || bg.idle > bg.writes) return false;
  const pilot = s.pilot;
  if (!pilot || typeof pilot !== 'object' || Object.keys(pilot).length !== 6 ||
      typeof pilot.confirmed !== 'boolean' || (pilot.confirmed && (!pilot.adjusted || pilot.writes < 2)) ||
      !['off', 'waiting', 'active', 'paused'].includes(pilot.state) ||
      !counter(pilot.adjusted) || !counter(pilot.writes) ||
      (pilot.state === 'off' && pilot.adjusted !== 0)) return false;
  if (!counter(pilot.pending) || pilot.pending > Math.min(2, pilot.adjusted) ||
      (pilot.pending && (!s.running || pilot.state !== 'active')) ||
      (pilot.state === 'paused' ? typeof pilot.reason !== 'string' || !reasons.includes(pilot.reason)
        : pilot.reason !== null)) return false;
  if (pilot.writes > s.indexedDB?.sets || (pilot.state === 'active' && !pilot.writes)) return false;
  if (!counter(s.elapsedMs) || !s.traffic || typeof s.traffic !== 'object' ||
      Object.keys(s.traffic).length !== stores.length) return false;
  if (typeof s.running !== 'boolean' || typeof s.compare !== 'boolean' ||
      typeof s.intact !== 'boolean' || !counter(s.committed) || !counter(s.aborted)) return false;
  const valid = stores.every(store => {
    const row = s[store];
    if (!row || typeof row !== 'object' || Object.keys(row).length !== fields.length ||
        !fields.every(key => counter(row[key]))) return false;
    if (row.duplicates > row.compared || row.compared > row.sets ||
        (!s.compare && row.compared > 0)) return false;
    const finished = row.succeeded + row.failed;
    if (!validTraffic(s.traffic[store], row, store === 'indexedDB', s.elapsedMs)) return false;
    if (s.light && s.traffic[store].repeats) return false;
    return store === 'indexedDB'
      ? finished <= calls(row) && row.compared === 0 && s.committed + s.aborted <= calls(row)
      : finished === calls(row) && row.adds === 0;
  });
  if (!valid) return false;
  if (Object.hasOwn(s, 'simulation')) {
    const v = s.simulation;
    if (s.light || !Array.isArray(v) || v.length !== 8 || Object.keys(v).length !== 8 ||
        !Array.from(v).every(n => Number.isSafeInteger(n) && n >= 0)) return false;
    const sum = (key: keyof Traffic) => trafficSum(s, key);
    if (v[0] > sum('candidates') || sum('candidates') > v[2] || v[2] > v[4] || v[4] > sum('repeats') ||
        v[1] > sum('candidateBytes') || sum('candidateBytes') > v[3] || v[3] > v[5] || v[5] > sum('bytes') ||
        v[6] * 262144 > sum('candidateBytes') || v[7] > Math.min(sum('idle'), sum('repeats')) ||
        [0,2,4].some(i => !v[i] && v[i+1])) return false;
  }
  return bg.writes <= stores.reduce((n, k) => n + s[k].sets + s[k].adds, 0) &&
    bg.bytes <= trafficSum(s, 'bytes') &&
    bg.idle <= trafficSum(s, 'idle');
}

function validTraffic(t: Traffic, row: Counts, db: boolean, elapsed: number) {
  const fields = ['bytes', 'completedBytes', 'exact', 'sampled', 'unknown', 'idle', 'repeats', 'gapMs',
    'candidates', 'candidateBytes'] as const;
  if (!t || typeof t !== 'object' || Object.keys(t).length !== fields.length ||
      !fields.every(k => counter(t[k]))) return false;
  const measured = t.exact + t.sampled;
  const writes = measured + t.unknown;
  return t.completedBytes <= t.bytes && (row.succeeded > 0 || !t.completedBytes) && writes <= row.sets + row.adds && writes >= row.sets + row.adds - row.failed &&
    (db || writes <= row.succeeded) && (measured > 0 || t.bytes === 0) &&
    t.idle <= writes && t.repeats <= Math.max(0, Math.min(row.sets, row.succeeded) - 1) &&
    t.gapMs <= elapsed * t.repeats && t.candidates <= t.repeats &&
    t.candidates <= Math.max(0, measured - 1) && t.candidateBytes <= t.bytes &&
    (t.candidates > 0 || t.candidateBytes === 0);
}
