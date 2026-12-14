import type { Totals } from './daily.ts';
import { grant, type OptimizationPolicy } from './registry.ts';

type Sample = { sessions: number; inputs: number; writes: number; ms: number; bytes: number; unknown: number };
type Pair = { monitor?: Sample; adjusted?: Sample };
export type Insight = {
  idle: number; detailedCalls: number; repeats: number; sessions: number;
  groups: Record<string, Pair>;
};
export type Extra = { inputs: number; writes: number; idle: number };

export function validExtra(value: unknown, t: Totals): value is Extra {
  if (!value || typeof value !== 'object' || Object.keys(value).length !== 3) return false;
  const e = value as Extra;
  return [e.inputs, e.writes, e.idle].every(n => Number.isSafeInteger(n) && n >= 0 && n <= 3e12)
    && e.idle <= t.calls && e.writes <= t.indexedDB;
}

function add(a: Sample | undefined, b: Sample): Sample {
  return { sessions: (a?.sessions ?? 0) + b.sessions, inputs: (a?.inputs ?? 0) + b.inputs,
    writes: (a?.writes ?? 0) + b.writes, ms: (a?.ms ?? 0) + b.ms,
    bytes: (a?.bytes ?? 0) + b.bytes, unknown: (a?.unknown ?? 0) + b.unknown };
}

// Fixed strata keep no per-session input history. Only accepted final reports count.
export function include(old: Insight | undefined, t: Totals, e: Extra, policy?: OptimizationPolicy): Insight {
  const result: Insight = {
    idle: (old?.idle ?? 0) + e.idle, sessions: (old?.sessions ?? 0) + 1,
    detailedCalls: (old?.detailedCalls ?? 0) + (t.lightSessions ? 0 : t.calls),
    repeats: (old?.repeats ?? 0) + t.repeats, groups: { ...old?.groups },
  };
  if (!policy || t.lightSessions || t.limited || t.paused || t.failures || !e.writes ||
      t.durationMs < 10000 || e.inputs < 10 || Boolean(t.pilotSessions) !== Boolean(t.adjusted)) return result;
  const duration = Math.floor(Math.log2(t.durationMs / 10000));
  const rate = Math.floor(Math.log2(e.inputs * 60000 / t.durationMs));
  if (duration > 11 || rate < 0 || rate > 10) return result;
  const key = grant(policy) + '/' + duration + '/' + rate;
  const mode = t.adjusted ? 'adjusted' : 'monitor';
  const pair = { ...result.groups[key] };
  pair[mode] = add(pair[mode], { sessions: 1, inputs: e.inputs, writes: e.writes, ms: t.durationMs,
    bytes: t.dbCompletedBytes, unknown: t.completedUnknown });
  result.groups[key] = pair;
  return result;
}

export function compare(rows: Insight[], policy: OptimizationPolicy) {
  const groups = new Map<string, Pair>();
  for (const row of rows) {
    for (const [key, pair] of Object.entries(row.groups)) {
      if (!key.startsWith(grant(policy) + '/') || !pair) continue;
      const group = groups.get(key) ?? {};
      for (const mode of ['monitor', 'adjusted'] as const) {
        const item = pair[mode];
        if (item && [item.ms, item.inputs, item.writes, item.sessions, item.unknown, item.bytes]
          .every(n => Number.isSafeInteger(n) && n >= 0) && item.sessions && item.ms && item.writes) {
          group[mode] = add(group[mode], item);
        }
      }
      groups.set(key, group);
    }
  }
  let monitor = 0, adjusted = 0, matched = 0;
  let beforeBytes = 0, afterBytes = 0, unknown = 0;
  let beforeWrites = 0, afterWrites = 0;
  for (const { monitor: a, adjusted: b } of groups.values()) {
    if (!a || !b || !a.inputs || !b.inputs) continue;
    const weight = Math.min(a.sessions, b.sessions);
    matched += weight;
    monitor += weight * a.writes / a.inputs;
    adjusted += weight * b.writes / b.inputs;
    beforeBytes += weight * a.bytes / a.ms;
    afterBytes += weight * b.bytes / b.ms;
    unknown += a.unknown + b.unknown;
    beforeWrites += a.writes;
    afterWrites += b.writes;
  }
  if (matched < 3 || !monitor) return { matched, result: null };
  return { matched, result: { monitor: monitor / matched, adjusted: adjusted / matched,
    beforeWrites, afterWrites,
    perMinute: unknown ? null : [beforeBytes * 60000 / matched, afterBytes * 60000 / matched] as const,
    difference: (adjusted / monitor - 1) * 100 } };
}
