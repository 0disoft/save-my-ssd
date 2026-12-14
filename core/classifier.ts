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
  const patterns = [];
  if (stores.reduce((n,k) => n + stats[k].failed, 0) >= 3) patterns.push('errors');
  if (stats.localStorage.duplicates + stats.sessionStorage.duplicates >= 3) patterns.push('same');
  if (v ? v[6] : candidateBytes >= 262144) patterns.push('burst');
  if (v && v[7] >= 3) patterns.push('idle');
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

const byteFormat = new Intl.NumberFormat('ko-KR', { maximumFractionDigits: 1 });

export function size(bytes: number) {
  const units = ['B', 'KiB', 'MiB', 'GiB', 'TiB'];
  let unit = 0;
  while (bytes >= 1024 && unit < units.length - 1) { bytes /= 1024; unit++; }
  return byteFormat.format(bytes) + ' ' + units[unit];
}
