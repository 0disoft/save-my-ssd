// The order is also the display priority. Daily inputs count qualifying
// days, while tab inputs count individual events.
export const largeBytes = 262144;
export function patterns(failed: number, same: number, burst: number, idle: number,
  daily?: { calls: number; once: boolean }) {
  const found = [];
  if (failed >= 3 && (!daily || failed * 10 >= daily.calls)) found.push('errors');
  if (same >= 3 && (!daily || same * 2 >= daily.calls)) found.push('same');
  if (burst >= (daily ? 2 : 1)) found.push('burst');
  if (idle >= (daily ? 2 : 3)) found.push('idle');
  if (daily?.once) found.push('once');
  return found;
}
