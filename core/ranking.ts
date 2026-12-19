import { readDaily, type Daily } from './daily.ts';
import { dailyPrefix, dateLength, day, retentionDays, scopeOffset } from './history-schema.ts';

export type Entry = { key: string; host: string; date: string; item: Daily };
export type Sort = 'bytes' | 'hour' | 'repeat' | 'idle';
export function entry(key: string, value: unknown, origins: Map<string, string>): Entry | null {
  if (!key.startsWith(dailyPrefix)) return null;
  const date = key.slice(dailyPrefix.length, dailyPrefix.length + dateLength);
  const host = origins.get(key.slice(dailyPrefix.length + scopeOffset));
  const item = readDaily(value);
  return item?.version === 3 && host ? { key, host, date, item } : null;
}

// Keep one bucket per exact origin. Only its aggregate expires on a daily change.
export class HistoryIndex {
  buckets = new Map<string, Map<string, Entry>>();
  cache = new Map<string, { rows: Entry[]; value: number | null }>();
  #details: { rows?: Entry[] } = {};
  #range = '';
  #search = '';
  #chart = new Map<string, number>();
  #changed = new Set<string>();
  #sorted: { host: string; value: number | null }[] = [];
  #calls = 0;
  #bytes = 0;
  #failures = 0;

  #count(row: Entry | undefined, sign: number) {
    if (!row || !this.#chart.has(row.date) || !row.host.includes(this.#search)) return;
    const { item, date } = row;
    const bytes = sign * ((item.detail?.dbCompletedBytes ?? 0) + (item.detail?.localCompletedBytes ?? 0));
    this.#chart.set(date, this.#chart.get(date)! + bytes);
    this.#bytes += bytes;
    this.#calls += sign * (item.calls ?? 0);
    this.#failures += sign * (item.failures ?? 0);
  }

  update(host: string, date: string, row?: Entry) {
    const bucket = this.buckets.get(host) ?? new Map<string, Entry>();
    this.#count(bucket.get(date), -1);
    this.#count(row, 1);
    this.#changed.add(host);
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

  select(days: string[], query: string, sort: Sort, ordered = true) {
    const range = days.join() + sort, search = query.toLowerCase().trim();
    const reset = range !== this.#range || search !== this.#search;
    if (reset) {
      if (range !== this.#range) this.cache.clear();
      this.#range = range;
      this.#search = search;
      this.#calls = this.#bytes = this.#failures = 0;
      this.#chart = new Map(days.map(d => [d, 0]));
      this.#changed = new Set(this.buckets.keys());
    }

    if (reset || this.#changed.size) {
      const ranking = reset ? [] : this.#sorted.filter(r => !this.#changed.has(r.host));
      for (const host of this.#changed) {
        const bucket = this.buckets.get(host);
        if (!bucket || !host.includes(search)) continue;
        let summary = this.cache.get(host);
        if (!summary) {
          const rows = [...bucket.values()].filter(r => this.#chart.has(r.date));
          summary = { rows, value: score(rows, sort) };
          this.cache.set(host, summary);
        }
        if (reset) for (const row of summary.rows) this.#count(row, 1);
        if (summary.rows.length) ranking.push({ host, value: summary.value });
      }
      this.#changed.clear();
      this.#details = {};
      this.#sorted = ranking.sort((a, b) => (b.value ?? -1) - (a.value ?? -1) || a.host.localeCompare(b.host));
    }

    // Detail rows are needed only for an expanded report.
    const ranking = this.#sorted, details = this.#details;
    const groups = ranking.map(r => this.cache.get(r.host)!.rows);
    return { ranking, values: [...this.#chart.values()], calls: this.#calls, bytes: this.#bytes, failures: this.#failures,
      get rows() {
        if (!ordered) return groups.flat();
        // Reuse the ordering across pages, keeping each caller's array independent.
        details.rows ??= groups.flat().sort((a, b) => b.date.localeCompare(a.date) || a.host.localeCompare(b.host));
        return details.rows.slice();
      },
    };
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
  return index.select([...new Set(days)].sort().filter(d => d >= day(1 - retentionDays)), query, sort);
}
