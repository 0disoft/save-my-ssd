import { patterns as detect } from './patterns.ts';
import { large, inactive } from './simulation.ts';
import { stores, trafficSum } from './metrics.ts';
import type { Snapshot } from './observer.ts';

export function classify(stats: Snapshot) {
  const sum = (key: keyof Snapshot['traffic']['indexedDB']) => trafficSum(stats, key);
  const bytes = sum('bytes');
  const repeats = sum('repeats');
  const candidates = sum('candidates');
  const candidateBytes = sum('candidateBytes');
  const idle = sum('idle');
  const exact = sum('exact');
  const sampled = sum('sampled');
  const unknown = sum('unknown');
  const v = stats.simulation;
  const patterns = detect(stores.reduce((n,k) => n + stats[k].failed, 0),
    stats.localStorage.duplicates + stats.sessionStorage.duplicates, v?.[large] ?? 0, v?.[inactive] ?? 0);
  const submitted = exact + sampled + unknown;
  return {
    coverage: submitted ? Math.floor(100 * (exact + sampled) / submitted) : null,
    bytes, repeats, candidates, candidateBytes, idle, exact, sampled, unknown,
    meanGap: repeats ? Math.round(sum('gapMs') / repeats) : null,
    // Avoid extrapolating a very short burst into an hourly estimate.
    hourlyBytes: stats.elapsedMs >= 60000 && exact + sampled
      ? Math.round(bytes * 3600000 / stats.elapsedMs) : null,
    patterns, pattern: patterns[0] ?? (candidates ? 'series' : idle ? 'inactive' : repeats ? 'repeat' : 'none'),
  };
}

// Discovery is read-only. The registry remains the only authority for
// scheduling. Exclude sessionStorage and incomplete samples.
export function candidate(stats: Snapshot, complete: boolean) {
  if (!complete || !stats.automatic || stats.light || stats.compare || stats.pilot.state !== 'off') return;
  let best, peak = 0;
  for (const key of ['indexedDB','localStorage'] as const) {
    const { candidates, candidateBytes } = stats.traffic[key];
    if (candidates >= 3 && candidateBytes >= 262144 && candidateBytes >= candidates * 65536 && candidateBytes > peak) {
      best = key;
      peak = candidateBytes;
    }
  }
  return best;
}

// Only suggest controls the current tab can actually use. Never grant
// a permission, stop an observation or start a comparison on a user's behalf.
export function nextStep(stats: Snapshot, pattern: string, eligible: boolean,
  complete: boolean, total: number, automaticControls: boolean) {
  if (pattern === 'errors') return pattern;
  const { pilot, traffic } = stats;
  if (pilot.state === 'paused' || stats.light && pilot.state !== 'off') return;
  if (!complete || stats.light) return 'detail';
  if (pattern === 'same' || pattern === 'idle') return pattern;
  if (eligible && pilot.state === 'off' && pilot.writes >= 3) return 'timing';
  if (pattern === 'burst') return pattern;
  if (!stats.compare && traffic.localStorage.repeats + traffic.sessionStorage.repeats >= 3) return 'compare';
  if (stats.simulation && pattern === 'series') return 'series';
  if (automaticControls && stats.automatic && stats.elapsedMs >= 300000 && total <= 5 &&
      pilot.state === 'off' && !pilot.writes && !stats.compare) return 'light';
}

const byteFormat = new Intl.NumberFormat('ko-KR', { maximumFractionDigits: 1 });

export function size(bytes: number) {
  const units = ['B', 'KiB', 'MiB', 'GiB', 'TiB'];
  let unit = 0;
  while (bytes >= 1024 && unit < units.length - 1) { bytes /= 1024; unit++; }
  return byteFormat.format(bytes) + ' ' + units[unit];
}
