import { validOutcome, validTarget, type Insight } from './impact.ts';
const openLimit = 16;
const closedLimit = 32;

// Only the first four counters existed in v0.9. Never interpret missing detail as zero.
const base = ['calls', 'bytes', 'failures', 'unknown'] as const;
const oldFields = [...base, 'durationMs', 'indexedDB', 'localStorage', 'sessionStorage',
  'dbBytes', 'localBytes', 'sessionBytes', 'repeats', 'candidateBytes', 'adjusted',
  'pilotSessions', 'paused', 'limited', 'lightSessions'] as const;
export const fields = [...oldFields, 'completed', 'dbCompletedBytes', 'localCompletedBytes',
  'unchanged', 'equalityUnknown', 'completedUnknown'] as const;
type Base = Record<typeof base[number], number>;
export type Totals = Record<typeof fields[number], number>;
type Legacy = Base & { sessions: number };
export type Daily = Legacy & {
  insight?: Insight;
  version: 2 | 3;
  legacySessions: number;
  partial: number;
  detail: Totals | null;
  open: Record<string, Totals>;
  closed: string[];
};

const counter = (n: number) => Number.isSafeInteger(n) && n >= 0;
export const sessionId = (id: unknown): id is string =>
  typeof id === 'string' && /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/.test(id);

function validBase(r: Base) {
  return base.every(k => counter(r[k])) && r.calls > 0 && r.failures <= r.calls && r.unknown <= r.calls;
}

export function validTotals(value: unknown, sessions = 1, version = 3): value is Totals {
  const keys = version === 3 ? fields : oldFields;
  if (!value || typeof value !== 'object' || Object.keys(value).length !== keys.length) return false;
  const r = value as Totals;
  return validBase(r) && keys.every(k => counter(r[k]) && r[k] <= 3e12 * sessions) &&
    (version === 2 || (r.completed + r.failures <= r.calls && r.completedUnknown <= Math.min(r.completed, r.unknown) &&
      r.dbCompletedBytes <= r.dbBytes && r.localCompletedBytes <= r.localBytes &&
      (r.completed > 0 || !r.dbCompletedBytes && !r.localCompletedBytes) &&
      r.unchanged + r.equalityUnknown <= Math.min(r.completed, r.localStorage + r.sessionStorage))) &&
    r.indexedDB + r.localStorage + r.sessionStorage === r.calls &&
    r.dbBytes + r.localBytes + r.sessionBytes === r.bytes &&
    r.repeats <= r.calls && r.candidateBytes <= r.bytes &&
    (r.lightSessions < sessions || (!r.repeats && !r.candidateBytes)) &&
    (version === 2 ? r.lightSessions + r.pilotSessions : Math.max(r.lightSessions, r.pilotSessions)) <= sessions && r.paused <= r.pilotSessions && r.limited <= sessions;
}

export function readDaily(value: unknown): Daily | null {
  if (!value || typeof value !== 'object') return null;
  let r = value as Daily;
  // v0.10 measured every session in detail, including its saved checkpoints.
  if (r.version === 2 && r.detail && !Object.hasOwn(r.detail, 'lightSessions') && r.open) {
    const upgrade = (old: Totals) => ({ ...old, lightSessions: 0 });
    r = { ...r, detail: upgrade(r.detail),
      open: Object.fromEntries(Object.entries(r.open).map(([id, old]) => [id, upgrade(old)])) };
  }
  if (!validBase(r) || !counter(r.sessions) || !r.sessions || r.sessions > r.calls) return null;
  if (!('version' in value) && Object.keys(value).length === 5) {
    return { ...r, version: 2, legacySessions: r.sessions, partial: 0, detail: null, open: {}, closed: [] };
  }
  if ((r.version !== 2 && r.version !== 3) || Object.keys(r).length !== (r.insight ? 12 : 11) || !counter(r.legacySessions) || !counter(r.partial) ||
      r.legacySessions > r.sessions || !Array.isArray(r.closed) || r.closed.length > closedLimit || !r.closed.every(sessionId) ||
      !r.open || typeof r.open !== 'object' || Array.isArray(r.open)) return null;
  if (r.insight && (!r.insight.groups || typeof r.insight.groups !== 'object' ||
      ![r.insight.sessions, r.insight.idle, r.insight.detailedCalls, r.insight.repeats].every(counter) ||
      r.insight.sessions > r.sessions || r.insight.repeats > r.insight.detailedCalls ||
      r.insight.idle > r.calls || r.insight.detailedCalls > r.calls)) return null;
  const targets = r.insight?.targets;
  if (targets !== undefined && (!targets || typeof targets !== 'object' || Array.isArray(targets) ||
      !Object.values(targets).every(validTarget))) return null;
  const outcomes = r.insight?.outcomes;
  if (outcomes !== undefined && (!outcomes || typeof outcomes !== 'object' || Array.isArray(outcomes) ||
      !Object.values(outcomes).every(validOutcome))) return null;
  if (r.version === 3 && r.legacySessions) return null;
  const measured = r.sessions - r.legacySessions;
  if (measured ? !validTotals(r.detail, measured, r.version) || base.some(k => r.detail![k] > r[k]) : r.detail !== null) return null;
  if (Object.keys(r.open).length > openLimit || Object.keys(r.open).length + r.partial > measured ||
      Object.entries(r.open).some(([id, row]) => !sessionId(id) || !validTotals(row, 1, r.version))) return null;
  return r;
}

// Only IDs with a confirmed session mapping can be classified after restart.
// Unknown versions stay opaque; never interpret old checkpoints as lost.
export function tracked(row: Daily) {
  const ext = row.insight?.extensions?.checkpoints as { version: number; ids: string[] } | undefined;
  if (ext?.version === 1 && Array.isArray(ext.ids) && ext.ids.length <= openLimit &&
      ext.ids.every(sessionId) && new Set(ext.ids).size === ext.ids.length)
    return ext.ids.filter(id => Object.hasOwn(row.open, id));
}

export function markCheckpoint(row: Daily, id: string, live: boolean) {
  const ext = row.insight?.extensions;
  const ids = tracked(row);
  if (!ids && (ext?.checkpoints !== undefined || !live)) return;
  const next = new Set(ids);
  if (live) next.add(id);
  else next.delete(id);
  const extensions = { ...ext };
  if (next.size) extensions.checkpoints = { version: 1, ids: [...next] };
  else delete extensions.checkpoints;
  row.insight = { idle: 0, detailedCalls: 0, repeats: 0, sessions: 0, groups: {}, ...row.insight, extensions };
}

// Updating the cumulative counters and their receipt in one storage key survives worker restarts.
export function mergeDaily(value: unknown, id: string, totals: Totals, final: boolean, acknowledged = false) {
  const version = Object.hasOwn(totals, 'completed') ? 3 : 2;
  if (!validTotals(totals, 1, version)) return null;
  const keys = version === 3 ? fields : oldFields;
  const previous = readDaily(value);
  if (previous && previous.version !== version) return null;
  if (value !== undefined && !previous) return null;
  const row: Daily = previous ?? { version, calls: 0, bytes: 0, failures: 0, unknown: 0,
    sessions: 0, legacySessions: 0, partial: 0, detail: null, open: {}, closed: [] };
  if (row.closed.includes(id)) return null;
  const last = row.open[id];
  if (acknowledged && !last) return null;
  if (last && (keys.some(k => totals[k] < last[k]) ||
      (!final && keys.every(k => k === 'durationMs' || totals[k] === last[k])))) return null;
  const detail = { ...totals };
  for (const k of keys) detail[k] += (row.detail?.[k] ?? 0) - (last?.[k] ?? 0);
  const next = { ...row, detail, open: { ...row.open }, sessions: row.sessions + (last ? 0 : 1) };
  for (const k of base) next[k] += totals[k] - (last?.[k] ?? 0);
  if (final) {
    delete next.open[id];
    next.closed = [...row.closed.slice(1 - closedLimit), id];
  } else {
    // Bound the per-host journal even if every teardown loses its final message.
    // Fold old checkpoints into the incomplete count, preserving their totals.
    const open = Object.keys(next.open);
    if (!last && open.length >= openLimit) {
      const oldest = open[0]!;
      delete next.open[oldest];
      next.partial++;
      next.closed = [...row.closed.slice(1 - closedLimit), oldest];
    }
    delete next.open[id];
    next.open[id] = { ...totals };
  }
  return readDaily(next);
}
