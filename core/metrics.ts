import { short, medium, long, large, inactive, intervals } from './simulation.ts';
import { largeBytes } from './patterns.ts';
import type { Counts, Snapshot, Traffic } from './observer.ts';
import { counts, traffic } from './counters.ts';
import { reasons } from './safety.ts';

export const stores = ['indexedDB', 'localStorage', 'sessionStorage'] as const;
const fields = Object.keys(counts()) as (keyof Counts)[];
const trafficFields = Object.keys(traffic()) as (keyof Traffic)[];
export const trafficSum = (s: Snapshot, key: keyof Traffic) => stores.reduce((n,k) => n + s.traffic[k][key], 0);
export function calls(row: Counts) {
  return row.sets + row.adds + row.deletes + row.clears;
}

function counter(n: unknown): n is number {
  return typeof n === 'number' && Number.isInteger(n) && n >= 0 && n <= 1e12;
}

function counters<T extends object>(data: T, keys: readonly (keyof T)[]) {
  return data && Object.keys(data).length === keys.length && keys.every(k => counter(data[k]));
}

// MAIN is page-controlled. Accept only a fixed-size set of scalar statistics.
export function isSnapshot(data: unknown, web=false): data is Snapshot {
  if (!data || typeof data !== 'object' || Object.keys(data).length !== (Object.hasOwn(data, 'simulation') ? 15 : 14)) return false;
  const s = data as Snapshot;
  if (typeof s.light !== 'boolean' || (s.light && s.compare)) return false;
  const bg = s.background;
  if (typeof s.automatic !== 'boolean' || !counters(bg, ['writes','bytes','idle']) || bg.idle > bg.writes) return false;
  const pilot = s.pilot;
  if (!pilot || typeof pilot !== 'object' || Object.keys(pilot).length !== 6 + +(pilot.merges !== undefined) + +(pilot.targetOnly === true) ||
      pilot.targetOnly !== undefined && (!s.light || !s.automatic || pilot.targetOnly !== true) ||
      pilot.merges !== undefined && (!counter(pilot.merges) || pilot.merges > pilot.adjusted) ||
      typeof pilot.confirmed !== 'boolean' || (pilot.confirmed && (!pilot.adjusted || pilot.writes < 2)) ||
      !['off', 'waiting', 'active', 'paused'].includes(pilot.state) ||
      !counter(pilot.adjusted) || !counter(pilot.writes) ||
      (pilot.state === 'off' && pilot.adjusted !== 0)) return false;
  if (!counter(pilot.pending) || pilot.pending > Math.min(2, pilot.adjusted) ||
      (pilot.pending && (!s.running || pilot.state !== 'active')) ||
      (pilot.state === 'paused' ? typeof pilot.reason !== 'string' || !reasons.includes(pilot.reason)
        : pilot.reason !== null)) return false;
  if (pilot.writes > (web?s.localStorage:s.indexedDB)?.sets || (pilot.state === 'active' && !pilot.writes)) return false;
  if (!counter(s.elapsedMs) || !s.traffic || typeof s.traffic !== 'object' ||
      Object.keys(s.traffic).length !== stores.length) return false;
  if (typeof s.running !== 'boolean' || typeof s.compare !== 'boolean' ||
      typeof s.intact !== 'boolean' || !counter(s.committed) || !counter(s.aborted)) return false;
  const valid = stores.every(store => {
    const row = s[store];
    if (!counters(row, fields)) return false;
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
    if (v[short] > sum('candidates') || sum('candidates') > v[medium] || v[medium] > v[long] || v[long] > sum('repeats') ||
        v[short + 1]! > sum('candidateBytes') || sum('candidateBytes') > v[medium + 1]! || v[medium + 1]! > v[long + 1]! || v[long + 1]! > sum('bytes') ||
        v[large] * largeBytes > sum('candidateBytes') || v[inactive] > Math.min(sum('idle'), sum('repeats')) ||
        intervals.some(i => !v[i] && v[i+1])) return false;
  }
  return bg.writes <= stores.reduce((n, k) => n + s[k].sets + s[k].adds, 0) &&
    bg.bytes <= trafficSum(s, 'bytes') &&
    bg.idle <= trafficSum(s, 'idle');
}

function validTraffic(t: Traffic, row: Counts, db: boolean, elapsed: number) {
  if (!counters(t, trafficFields)) return false;
  const measured = t.exact + t.sampled;
  const writes = measured + t.unknown;
  return t.completedBytes <= t.bytes && (row.succeeded > 0 || !t.completedBytes) && writes <= row.sets + row.adds && writes >= row.sets + row.adds - row.failed &&
    (db || writes <= row.succeeded) && (measured > 0 || t.bytes === 0) &&
    t.idle <= writes && t.repeats <= Math.max(0, Math.min(row.sets, row.succeeded) - 1) &&
    t.gapMs <= elapsed * t.repeats && t.candidates <= t.repeats &&
    t.candidates <= Math.max(0, measured - 1) && t.candidateBytes <= t.bytes &&
    (t.candidates > 0 || t.candidateBytes === 0);
}
