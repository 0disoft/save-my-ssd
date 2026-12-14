import { stores } from './metrics.ts';
import type { Snapshot } from './observer.ts';

export function classify(stats: Snapshot) {
  const rows = stores.map(key => stats.traffic[key]);
  const sum = (key: keyof typeof rows[number]) => rows.reduce((total, row) => total + row[key], 0);
  const bytes = sum('bytes');
  const repeats = sum('repeats');
  const candidates = sum('candidates');
  const candidateBytes = sum('candidateBytes');
  const idle = sum('idle');
  const exact = sum('exact');
  const sampled = sum('sampled');
  const unknown = sum('unknown');
  const submitted = exact + sampled + unknown;
  return {
    coverage: submitted ? Math.floor(100 * (exact + sampled) / submitted) : null,
    bytes, repeats, candidates, candidateBytes, idle, exact, sampled, unknown,
    meanGap: repeats ? Math.round(sum('gapMs') / repeats) : null,
    // Avoid extrapolating a very short burst into an hourly estimate.
    hourlyBytes: stats.elapsedMs >= 60000 && exact + sampled
      ? Math.round(bytes * 3600000 / stats.elapsedMs) : null,
    pattern: candidateBytes >= 262144 ? '대용량 연속 저장'
      : candidates ? '연속 저장' : idle ? '유휴 중 저장' : repeats ? '반복 저장' : '패턴 미검출',
  };
}

const byteFormat = new Intl.NumberFormat('ko-KR', { maximumFractionDigits: 1 });

export function size(bytes: number) {
  const units = ['B', 'KiB', 'MiB', 'GiB', 'TiB'];
  let unit = 0;
  while (bytes >= 1024 && unit < units.length - 1) { bytes /= 1024; unit++; }
  return byteFormat.format(bytes) + ' ' + units[unit];
}
