import type { Totals } from './daily.ts';
import { grant, type OptimizationPolicy } from './registry.ts';

type Sample = { sessions: number; inputs: number; writes: number; ms: number; bytes: number; unknown: number };
type Pair = { monitor?: Sample; adjusted?: Sample };
type Outcome = { calls: number; failed: number; pending: number; segments: number; paused: number };
export type Insight = {
  // Optional extensions evolve independently of the v3 totals and receipt schema.
  extensions?: Record<string, unknown>;
  outcomes?: Record<string, Outcome>;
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

function merge(a: Outcome | undefined, b: Outcome) {
  return { calls: (a?.calls ?? 0) + b.calls, failed: (a?.failed ?? 0) + b.failed,
    pending: (a?.pending ?? 0) + b.pending, segments: (a?.segments ?? 0) + b.segments,
    paused: (a?.paused ?? 0) + b.paused };
}

export function validOutcome(o: Outcome) {
  return o && Object.keys(o).length === 5 && [o.calls, o.failed, o.pending, o.segments, o.paused].every(n => Number.isSafeInteger(n) && n >= 0)
    && o.calls >= o.segments && o.segments > 0 && o.segments >= o.paused && o.failed + o.pending <= o.calls;
}

// Fixed strata keep no per-session input history. Only accepted final reports count.
export function include(old: Insight | undefined, t: Totals, e: Extra, policy?: OptimizationPolicy): Insight {
  const result: Insight = {
    idle: (old?.idle ?? 0) + e.idle, sessions: (old?.sessions ?? 0) + 1,
    detailedCalls: (old?.detailedCalls ?? 0) + (t.lightSessions ? 0 : t.calls),
    ...old?.extensions && { extensions: old.extensions },
    ...old?.outcomes && { outcomes: old.outcomes },
    repeats: (old?.repeats ?? 0) + t.repeats, groups: { ...old?.groups },
  };
  // Keep failed and paused runs out of the efficacy groups but in the same final storage update.
  if (policy && (!t.lightSessions || t.pilotSessions)) {
    const key = grant(policy) + '/' + t.pilotSessions;
    const outcome = { calls: t.calls, failed: t.failures, pending: t.calls - t.completed - t.failures,
      segments: 1, paused: t.paused };
    if (validOutcome(outcome)) result.outcomes = { ...old?.outcomes, [key]: merge(old?.outcomes?.[key], outcome) };
  }
  if (!policy || t.completed !== t.calls || t.lightSessions || t.limited || t.paused || t.failures || !e.writes ||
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

// Assess finalized segments only. Pauses alone (including user stops) aren't errors.
export function regression(row: Insight, approval: string) {
  const a = row.outcomes?.[approval + '/0'], b = row.outcomes?.[approval + '/1'];
  return !!(a && b && validOutcome(a) && validOutcome(b) && a.calls >= 20 && b.calls >= 20 &&
    !a.pending && !b.pending && b.failed >= 2 &&
    100 * (b.failed * a.calls - a.failed * b.calls) >= a.calls * b.calls);
}

export function compare(rows: Insight[], policy: OptimizationPolicy) {
  const prefix = grant(policy) + '/';
  const outcomes: (Outcome | undefined)[] = [];
  let lower = 0, days = 0, warnings = 0, incomplete = false;
  let monitor = 0, adjusted = 0, matched = 0;
  let beforeBytes = 0, afterBytes = 0, unknown = 0;
  let beforeWrites = 0, afterWrites = 0;
  for (const row of rows) {
    for (const i of [0, 1]) {
      const o = row.outcomes?.[prefix + i];
      if (o && validOutcome(o)) outcomes[i] = merge(outcomes[i], o);
    }
    if (regression(row, grant(policy))) warnings++;
    const start = matched;
    let delta = 0;
    for (const [key, pair] of Object.entries(row.groups)) {
      if (!key.startsWith(prefix) || !/^(?:[0-9]|1[01])\/(?:[0-9]|10)$/.test(key.slice(prefix.length))) continue;
      const a = pair?.monitor, b = pair?.adjusted;
      if (!a || !b || ![a, b].every(item => item.inputs && item.sessions && item.ms && item.writes &&
        [item.ms, item.inputs, item.writes, item.sessions, item.unknown, item.bytes]
          .every(n => Number.isSafeInteger(n) && n >= 0))) continue;
      const weight = Math.min(a.sessions, b.sessions);
      matched += weight;
      delta += weight * (b.writes / b.inputs - a.writes / a.inputs);
      monitor += weight * a.writes / a.inputs;
      adjusted += weight * b.writes / b.inputs;
      beforeBytes += weight * a.bytes * 60000 / a.ms;
      afterBytes += weight * b.bytes * 60000 / b.ms;
      unknown += a.unknown + b.unknown;
      beforeWrites += a.writes;
      afterWrites += b.writes;
    }
    if (matched > start) {
      days++;
      for (const i of [0, 1]) {
        const o = row.outcomes?.[prefix + i];
        if (!o || !validOutcome(o) || o.segments < matched - start) incomplete = true;
      }
      if (delta < 0) lower++;
    }
  }
  const verdict = warnings ? 'warning' : incomplete || matched < 10 || days < 3 ? 'insufficient' :
    outcomes.some(o => o?.failed || o?.pending) || lower * 2 <= days || adjusted > monitor * 0.8 + 1e-12
      ? 'unclear' : 'effective';
  return { matched, days, lower, outcomes, verdict, warnings, result: matched < 3 || !monitor ? null : { monitor: monitor / matched, adjusted: adjusted / matched,
    beforeWrites, afterWrites,
    perMinute: unknown ? null : [beforeBytes / matched, afterBytes / matched] as const,
    difference: (adjusted / monitor - 1) * 100 } };
}
