import type { Entry } from './ranking.ts';
import { day } from './history.ts';

const amount = (r: Entry) => r.item.detail!.dbCompletedBytes + r.item.detail!.localCompletedBytes;
const usable = ({ item: i }: Entry) => i.version === 3 && i.detail && !i.partial && !i.detail.limited &&
  !i.detail.completedUnknown && i.detail.completed + i.failures === i.calls && !Object.keys(i.open).length;

function median(rows: Entry[]) {
  const a = rows.map(amount).sort((a, b) => a - b);
  const n = a.length;
  return n ? (a[Math.floor(n / 2)]! + a[Math.floor((n - 1) / 2)]!) / 2 : null;
}

// One validated v3 record per origin and local date. Never treat missing dates as zero.
export function activity(all: Iterable<Entry>, host: string, dates: string[]) {
  const current: Entry[] = [], prior: Entry[] = [], peers: Entry[] = [];
  const hostname = new URL(host).hostname;
  const first = new Date(dates[0] + 'T12:00:00');
  const start = day(-dates.length, first);
  const retained = start >= day(-29);
  for (const r of all) {
    if (r.item.version !== 3) continue;
    if (dates.includes(r.date)) {
      if (r.host === host) current.push(r);
      else if (new URL(r.host).hostname === hostname) peers.push(r);
    } else if (retained && r.host === host && r.date >= start && r.date < dates[0]! && usable(r)) prior.push(r);
  }
  const valid = current.filter(usable);
  const total = valid.reduce((n, r) => n + amount(r), 0);
  const combined = peers.reduce((n, r) => n + amount(r), total);
  const middle = median(valid);
  const previous = valid.length >= 2 && prior.length >= 2 ? median(prior) : null;
  const above = previous == null ? null : valid.filter(r => amount(r) > previous).length;
  const share = combined && valid.length === current.length && peers.every(usable) ? total / combined : null;
  const patterns = valid.length * 2 < current.length ? [] : classify(valid, valid.length === current.length);
  return { count: current.length, measured: valid.length, average: valid.length ? total / valid.length : null,
    middle, previous, above, share, patterns, pattern: patterns[0] ?? 'uncertain' };
}

// Co-occurrence in daily aggregates cannot prove that the same key, retry or idle call caused a write.
function classify(rows: Entry[], complete: boolean) {
  let calls = 0, failures = 0, same = 0, large = 0, repeated = 0, idle = 0;
  for (const { item } of rows) {
    const t = item.detail!;
    calls += t.calls;
    failures += t.failures;
    same += t.unchanged;
    if (t.dbCompletedBytes + t.localCompletedBytes >= 262144) {
      large++;
      if (item.insight?.repeats) repeated++;
    }
    if ((item.insight?.idle ?? 0) >= 10) idle++;
  }
  const patterns = [];
  if (failures >= 3 && failures * 10 >= calls) patterns.push('errors');
  if (same >= 3 && same * 2 >= calls) patterns.push('same');
  if (repeated >= 2) patterns.push('burst');
  if (idle >= 2) patterns.push('idle');
  if (complete && large === 1 && rows.length >= 2) patterns.push('once');
  return patterns;
}
