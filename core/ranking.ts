import { readDaily, type Daily } from './daily.ts';
import { dailyPrefix, day } from './history.ts';

export type Entry = { host: string; date: string; item: Daily };
export type Sort = 'bytes' | 'hour' | 'repeat' | 'idle';
export function entry(key: string, value: unknown, origins: Map<string, string>): Entry | null {
  if (!key.startsWith(dailyPrefix)) return null;
  const date = key.slice(dailyPrefix.length, dailyPrefix.length + 10);
  const host = origins.get(key.slice(dailyPrefix.length + 11));
  const item = readDaily(value);
  return item?.version === 3 && host ? { host, date, item } : null;
}

export function rank(entries: Iterable<Entry>, days: string[], query: string, sort: Sort) {
  const hosts = new Map<string, { bytes: number; ms: number; legacy: number; detailed: number;
    repeats: number; idle: number; measured: number }>();
  const selected = new Set(days);
  const search = query.toLowerCase().trim();
  const rows: Entry[] = [];
  const oldest = day(-29);
  for (const row of entries) {
    const { date, host, item } = row;
    if (date < oldest || !selected.has(date) || !host.includes(search)) continue;
    rows.push(row);
    const h = hosts.get(host) ?? { bytes: 0, ms: 0, legacy: 0, detailed: 0, repeats: 0, idle: 0, measured: 0 };
    h.bytes += (item.detail?.dbCompletedBytes ?? 0) + (item.detail?.localCompletedBytes ?? 0);
    h.ms += item.detail?.durationMs ?? 0;
    h.legacy += item.legacySessions;
    h.detailed += item.insight?.detailedCalls ?? 0;
    h.repeats += item.insight?.repeats ?? 0;
    h.idle += item.insight?.idle ?? 0;
    h.measured += item.insight?.sessions ?? 0;
    hosts.set(host, h);
  }
  const ranking = Array.from(hosts, ([host, h]) => {
    const value = sort === 'bytes' ? h.bytes :
      sort === 'hour' ? !h.legacy && h.ms >= 60000 ? h.bytes * 3600000 / h.ms : null :
      sort === 'idle' ? h.measured ? h.idle : null :
      h.detailed ? h.repeats * 100 / h.detailed : null;
    return { host, value };
  });
  ranking.sort((a, b) => (b.value ?? -1) - (a.value ?? -1) || a.host.localeCompare(b.host));
  rows.sort((a, b) => b.date.localeCompare(a.date) || a.host.localeCompare(b.host));
  return { rows, ranking };
}
