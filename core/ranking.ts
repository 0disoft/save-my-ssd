import { readDaily, type Daily } from './daily.ts';
import { dailyPrefix, day } from './history.ts';

export type Entry = { key: string; host: string; date: string; item: Daily };
export type Sort = 'bytes' | 'hour' | 'repeat' | 'idle';
export function entry(key: string, value: unknown, origins: Map<string, string>): Entry | null {
  if (!key.startsWith(dailyPrefix)) return null;
  const date = key.slice(dailyPrefix.length, dailyPrefix.length + 10);
  const host = origins.get(key.slice(dailyPrefix.length + 11));
  const item = readDaily(value);
  return item?.version === 3 && host ? { key, host, date, item } : null;
}

// Keep one bucket per exact origin. Only its aggregate expires on a daily change.
export class HistoryIndex {
  buckets = new Map<string, Map<string, Entry>>();
  cache = new Map<string, { rows: Entry[]; value: number | null }>();
  range = '';

  update(host: string, date: string, row?: Entry) {
    const bucket = this.buckets.get(host) ?? new Map<string, Entry>();
    if (row) bucket.set(date, row);
    else bucket.delete(date);
    if (bucket.size) this.buckets.set(host, bucket);
    else this.buckets.delete(host);
    this.cache.delete(host);
  }

  *peers(origin: string) {
    const host = new URL(origin).hostname;
    for (const [key, rows] of this.buckets) {
      if (new URL(key).hostname === host) yield* rows.values();
    }
  }

  select(days: string[], query: string, sort: Sort) {
    const range = days.join() + sort;
    if (range !== this.range) {
      this.cache.clear();
      this.range = range;
    }
    const search = query.toLowerCase().trim();
    const ranking = [];
    const daily = new Map(days.map(date => [date, [] as Entry[]]));
    for (const host of [...this.buckets.keys()].sort((a, b) => a.localeCompare(b))) {
      if (!host.includes(search)) continue;
      let summary = this.cache.get(host);
      if (!summary) {
        const rows = [...this.buckets.get(host)!.values()].filter(r => daily.has(r.date));
        summary = { rows, value: score(rows, sort) };
        this.cache.set(host, summary);
      }
      if (!summary.rows.length) continue;
      ranking.push({ host, value: summary.value });
      for (const row of summary.rows) daily.get(row.date)!.push(row);
    }
    ranking.sort((a, b) => (b.value ?? -1) - (a.value ?? -1));
    const rows: Entry[] = [];
    for (const date of [...days].reverse()) rows.push(...daily.get(date)!);
    return { rows, ranking };
  }
}

function score(rows: Entry[], sort: Sort) {
  const h = { bytes: 0, ms: 0, legacy: 0, detailed: 0, repeats: 0, idle: 0, measured: 0 };
  for (const { item } of rows) {
    h.bytes += (item.detail?.dbCompletedBytes ?? 0) + (item.detail?.localCompletedBytes ?? 0);
    h.ms += item.detail?.durationMs ?? 0;
    h.legacy += item.legacySessions;
    h.detailed += item.insight?.detailedCalls ?? 0;
    h.repeats += item.insight?.repeats ?? 0;
    h.idle += item.insight?.idle ?? 0;
    h.measured += item.insight?.sessions ?? 0;
  }
  return sort === 'bytes' ? h.bytes :
    sort === 'hour' ? !h.legacy && h.ms >= 60000 ? h.bytes * 3600000 / h.ms : null :
    sort === 'idle' ? h.measured ? h.idle : null :
    h.detailed ? h.repeats * 100 / h.detailed : null;
}

export function rank(entries: Iterable<Entry>, days: string[], query: string, sort: Sort) {
  const index = new HistoryIndex();
  for (const row of entries) index.update(row.host, row.date, row);
  return index.select([...new Set(days)].sort().filter(d => d >= day(-29)), query, sort);
}
