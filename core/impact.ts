import type { Target } from './journal.ts';
import type { Totals } from './daily.ts';
import { serviceEffects } from './catalog.ts';
import { grant, type OptimizationPolicy } from './registry.ts';

type Sample = { sessions: number; inputs: number; writes: number; ms: number; bytes: number; unknown: number };
type Pair = { assigned?: Sample; control?: Sample; monitor?: Sample; adjusted?: Sample; adaptive?: Sample };
type Outcome = { calls: number; failed: number; pending: number; segments: number; paused: number };
type TargetOutcome = Outcome & { bytes: number; missing: number; other: number; incomplete: number };
export type Insight = {
  targets?: Record<string, TargetOutcome>;
  // Optional extensions evolve independently of the v3 totals and receipt schema.
  extensions?: Record<string, unknown>;
  outcomes?: Record<string, Outcome>;
  idle: number; detailedCalls: number; repeats: number; sessions: number;
  groups: Record<string, Pair>;
};
export type Extra = { inputs: number; idle: number; writes: number } & Partial<Target>;

export function validExtra(value: unknown, t: Totals, web=false): value is Extra {
  const calls=web?t.localStorage:t.indexedDB;
  if (!value || typeof value !== 'object') return false;
  const e = value as Extra & Target;
  const { inputs, idle, writes, requests, failed, targetBytes, missing } = e;
  const detailed = requests !== undefined;
  const fields = detailed ? [inputs, idle, writes, requests, failed, targetBytes, missing] : [inputs, idle, writes];
  const pending = requests - writes - failed;
  return Object.keys(value).length === fields.length && fields.every(n => Number.isSafeInteger(n) && n >= 0 && n <= 3e12)
    && idle <= t.calls && writes <= calls && (!detailed || requests <= calls &&
      writes <= t.completed && failed <= t.failures && pending >= 0 && pending <= t.calls - t.completed - t.failures &&
      missing <= Math.min(writes, t.completedUnknown) && targetBytes <= (web?t.localCompletedBytes:t.dbCompletedBytes) &&
      (!targetBytes || writes > missing));
}

function sum<T extends Record<string, number>>(a: T | undefined, b: T): T {
  return Object.fromEntries(Object.keys(b).map(k => [k, (a?.[k] ?? 0) + b[k]!])) as T;
}

export function validOutcome(o: Outcome) {
  return o && Object.keys(o).length === 5 && [o.calls, o.failed, o.pending, o.segments, o.paused].every(n => Number.isSafeInteger(n) && n >= 0)
    && o.calls >= o.segments && o.segments > 0 && o.segments >= o.paused && o.failed + o.pending <= o.calls;
}

export function validTarget(o: TargetOutcome) {
  return o && Object.keys(o).length === 9 &&
    [o.calls, o.failed, o.pending, o.segments, o.paused, o.bytes, o.missing, o.other, o.incomplete]
      .every(n => Number.isSafeInteger(n) && n >= 0) && o.segments > 0 && o.paused <= o.segments &&
    o.incomplete <= o.segments && o.failed + o.pending + o.missing <= o.calls;
}

export const cohort = (policy: OptimizationPolicy, cycle = '') => grant(policy) + '@' + cycle;

// Fixed strata keep no per-session input history. Only accepted final reports count.
export function include(old: Insight | undefined, t: Totals, e: Extra, policy?: OptimizationPolicy, cycle = ''): Insight {
  const result: Insight = {
    ...old, idle: (old?.idle ?? 0) + e.idle, sessions: (old?.sessions ?? 0) + 1,
    detailedCalls: (old?.detailedCalls ?? 0) + (t.lightSessions ? 0 : t.calls),
    repeats: (old?.repeats ?? 0) + t.repeats, groups: { ...old?.groups },
  };
  // Keep failed and paused runs out of the efficacy groups but in the same final storage update.
  const control = t.lightSessions && !t.pilotSessions;
  if (!policy || e.requests === undefined || control && !e.inputs) return result;
  const prefix = cohort(policy, cycle) + '/';
  // /0 and /1 predate the split. Keep these for shared safety checks only.
  const slot = prefix + (control ? 5 : t.pilotSessions ? t.lightSessions ? 3 : 2 : 4);
  const outcome = { calls: e.requests, failed: e.failed!, pending: e.requests - e.writes - e.failed!,
    bytes: e.targetBytes!, missing: e.missing!, other: t.failures - e.failed!,
    incomplete: Number(!!t.limited || t.calls !== t.completed + t.failures || !!t.adjusted && !e.inputs && !t.paused),
    segments: 1, paused: t.paused };
  if (!validTarget(outcome)) return result;
  result.targets = { ...old?.targets, [slot]: sum(old?.targets?.[slot], outcome) };
  if (t.completed !== t.calls || t.limited || t.paused || t.failures || !e.writes ||
      t.durationMs < 10000 || e.inputs < 10 || !t.lightSessions && Boolean(t.pilotSessions) !== Boolean(t.adjusted)) return result;
  const duration = Math.floor(Math.log2(t.durationMs / 10000));
  const rate = Math.floor(Math.log2(e.inputs * 60000 / t.durationMs));
  if (duration > 11 || rate < 0 || rate > 10) return result;
  const key = prefix + 'v/' + duration + '/' + rate;
  const mode = control ? 'control' : t.lightSessions ? 'adaptive' : t.adjusted ? 'adjusted' : 'monitor';
  const pair = { ...result.groups[key] };
  const sample = { sessions: 1, inputs: e.inputs, writes: e.writes, ms: t.durationMs,
    bytes: outcome.bytes, unknown: outcome.missing };
  if (mode === 'adaptive') pair.assigned = sum(pair.assigned,sample);
  if (mode !== 'adaptive' || t.adjusted) pair[mode] = sum(pair[mode],sample);
  result.groups[key] = pair;
  return result;
}

// Assess finalized segments only. Pauses alone (including user stops) aren't errors.
export function regression(row: Insight, approval: string) {
  function combine(...slots: number[]) {
    let total: TargetOutcome | undefined;
    for (const i of slots) {
      const part = row.targets?.[approval + '/' + i];
      if (part && validTarget(part)) total = sum(total, part);
    }
    return total;
  }
  const a = combine(0,4,5), b = combine(1,2,3);
  return !!(a && b && validTarget(a) && validTarget(b) && a.calls >= 20 && b.calls >= 20 &&
    !a.pending && !b.pending && b.failed >= 2 &&
    100 * (b.failed * a.calls - a.failed * b.calls) >= a.calls * b.calls);
}

export function compare(rows: Insight[], policy: OptimizationPolicy, cycle = '', incomplete = false, adaptive = false) {
  const assess = (control:boolean) => evaluate(rows,policy,cycle,incomplete,adaptive,control);
  if (!adaptive) return assess(false);
  const trial = assess(true);
  if (trial.reliable) return trial;
  const fallback = assess(false);
  return fallback.reliable || fallback.matched > trial.matched ? fallback : trial;
}

function evaluate(rows:Insight[], policy:OptimizationPolicy, cycle:string, incomplete:boolean, adaptive:boolean, control:boolean) {
  const prefix = cohort(policy, cycle) + '/';
  const slots = [prefix + (control ? 5 : 4), prefix + (adaptive ? 3 : 2)];
  const outcomes: (TargetOutcome | undefined)[] = [];
  let covered = 0, lower = 0, days = 0, warnings = 0, peak = 0, consistent = 0;
  let monitor = 0, adjusted = 0, matched = 0;
  let beforeBytes = 0, afterBytes = 0, unknown = 0;
  let beforeWrites = 0, afterWrites = 0;
  const daily: number[] = [];
  for (const row of rows) {
    for (const i of [0, 1]) {
      const o = row.targets?.[slots[i]!];
      if (o && validTarget(o)) outcomes[i] = sum(outcomes[i], o);
    }
    if (regression(row, cohort(policy, cycle))) warnings++;
    const start = matched;
    const before = monitor, after = adjusted;
    for (const [key, pair] of Object.entries(row.groups)) {
      if (!key.startsWith(prefix + 'v/') || !/^(?:[0-9]|1[01])\/(?:[0-9]|10)$/.test(key.slice(prefix.length + 2))) continue;
      const a = control ? pair?.control : pair?.monitor, b = control ? pair?.assigned : adaptive ? pair?.adaptive : pair?.adjusted;
      if (!a || !b || ![a, b].every(item => item.inputs && item.sessions && item.ms && item.writes &&
        [item.ms, item.inputs, item.writes, item.sessions, item.unknown, item.bytes]
          .every(n => Number.isSafeInteger(n) && n >= 0))) continue;
      const weight = Math.min(a.sessions, b.sessions);
      matched += weight;
      // Count represented sessions in matched strata. Holdouts are intentionally 1:4.
      covered += control ? a.sessions + b.sessions : 2 * weight;
      if (b.writes / b.inputs < a.writes / a.inputs) consistent += weight;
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
      peak = Math.max(peak, matched - start);
      for (const i of [0, 1]) {
        const o = row.targets?.[slots[i]!];
        if (!o || !validTarget(o) || o.segments < matched - start) incomplete = true;
      }
      const change = (adjusted - after) / (monitor - before) - 1;
      daily.push(change);
      if (change < -1e-12) lower++;
    }
  }
  const count = (outcomes[0]?.segments ?? 0) + (outcomes[1]?.segments ?? 0);
  const coverage = count ? Math.min(1,covered / count) : 0;
  const sparse = incomplete || coverage < .5 || peak * 2 > matched || matched < 10 || days < 3;
  const uncertain = unknown || outcomes.some(o => o?.failed || o?.pending || o?.incomplete || o?.other || o?.missing);
  // Count and byte reductions are independent. Grant revisions separate
  // transaction samples from synchronous returns and older cohorts.
  const required = serviceEffects && policy.benefit;
  const effective = adjusted <= monitor * (required ? 1-required/100 : .8) + 1e-12 &&
    (!required || beforeBytes>0 && afterBytes<=beforeBytes*(1-required/100)+1e-9);
  const verdict = warnings ? 'warning' : sparse ? 'insufficient' :
    uncertain || consistent * 2 <= matched || lower * 2 <= days || !effective
      ? 'unclear' : 'effective';
  // Only narrow the approved ceiling. Require agreement across days to stop.
  const limit = warnings ? 0 : sparse ? policy.ceiling ?? 1000 :
    serviceEffects && required && uncertain ? 500 :
    uncertain || effective ? policy.ceiling ?? 1000 :
    adjusted > monitor * .95 + 1e-12 && daily.filter(n => n > -.05 + 1e-12).length * 2 > days ? 0 : 500;
  return { reliable: !sparse && !uncertain, control, limit, daily, coverage, peak, consistent, matched, days, lower, outcomes, verdict, warnings, result: matched < 3 || !monitor ? null : { monitor: monitor / matched, adjusted: adjusted / matched,
    beforeWrites, afterWrites,
    perMinute: unknown ? null : [beforeBytes / matched, afterBytes / matched] as const,
    difference: (adjusted / monitor - 1) * 100 } };
}
