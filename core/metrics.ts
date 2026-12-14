import type { Counts, Snapshot } from './observer.ts';

export const stores = ['indexedDB', 'localStorage', 'sessionStorage'] as const;
const fields = ['sets', 'adds', 'deletes', 'clears', 'succeeded', 'failed', 'compared', 'duplicates'] as const;
export function calls(row: Counts) {
  return row.sets + row.adds + row.deletes + row.clears;
}

function counter(n: unknown): n is number {
  return typeof n === 'number' && Number.isInteger(n) && n >= 0 && n <= 1e12;
}

// MAIN is page-controlled. Accept only a fixed-size set of scalar statistics.
export function isSnapshot(data: unknown): data is Snapshot {
  if (!data || typeof data !== 'object' || Object.keys(data).length !== 8) return false;
  const s = data as Snapshot;
  if (typeof s.running !== 'boolean' || typeof s.compare !== 'boolean' ||
      typeof s.intact !== 'boolean' || !counter(s.committed) || !counter(s.aborted)) return false;
  return stores.every(store => {
    const row = s[store];
    if (!row || typeof row !== 'object' || Object.keys(row).length !== fields.length ||
        !fields.every(key => counter(row[key]))) return false;
    if (row.duplicates > row.compared || row.compared > row.sets ||
        (!s.compare && row.compared > 0)) return false;
    const finished = row.succeeded + row.failed;
    return store === 'indexedDB'
      ? finished <= calls(row) && row.compared === 0 && s.committed + s.aborted <= calls(row)
      : finished === calls(row) && row.adds === 0;
  });
}
