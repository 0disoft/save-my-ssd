import type { Totals } from './daily.ts';
import type { Snapshot, Traffic } from './observer.ts';

export type Target = { requests: number; writes: number; failed: number; targetBytes: number; missing: number };
export type Segment = { target?: Target; totals: Totals; idle: number; date: string; index: number;
  recordPair(area: Traffic, repeats: number, candidateBytes: number): void;
  start: number; end: number; previous: string; sequence: number; adjusted: number };
export type Journal = ReturnType<typeof journal>;

// The request owns its segment, even when its transaction finishes tomorrow.
export function journal(stats: Snapshot, event: string | null | undefined, now: () => number, started: number, targeted = false) {
  let current: Segment | undefined;
  let midnight = 0, next = 0, offset = 0;
  let wall = Date.now(), clock = started;
  const pending = new Set<Segment>();
  // A candidate is the previous write. Both requests must belong to this
  // segment, even when an IndexedDB completion arrives after rotation.
  const previous = new Map<Traffic, number>();
  function recordPair(this: Segment, area: Traffic, repeats: number, candidateBytes: number) {
    if (previous.get(area) === this.index) {
      this.totals.repeats += area.repeats - repeats;
      this.totals.candidateBytes += area.candidateBytes - candidateBytes;
    }
    previous.set(area, this.index);
  }
  function emit(payload: string) {
    window.dispatchEvent(new CustomEvent(event!, { detail: payload }));
  }
  function send(s: Segment, final: boolean, inputs = 0) {
    const t = s.totals;
    if (!t.calls) return;
    const signature = JSON.stringify([t, s.idle]);
    if (!final && signature === s.previous) return;
    s.previous = signature;
    const settled = t.completed + t.failures === t.calls;
    const extra = final ? { idle: s.idle, inputs: settled && !s.index ? inputs : 0,
      writes: 0, ...s.target } : {};
    const data = { ...t, durationMs: Math.max(0, (s.end || now()) - s.start), ...extra,
      date: s.date, segment: s.index, sequence: ++s.sequence };
    emit((final ? 'F' : 'C') + JSON.stringify(data));
  }
  function update(s: Segment) {
    const t = s.totals;
    t.adjusted = stats.pilot.adjusted - s.adjusted;
    t.paused = Number(stats.pilot.state === 'paused');
    if (!stats.intact) t.limited = 1;
  }
  function rotate() {
    const stamp = Date.now();
    const elapsed = now();
    const local = new Date(stamp);
    const jump = Math.abs(stamp - wall - (elapsed - clock)) > 60000 ||
      (current && offset !== local.getTimezoneOffset());
    if (current && stamp >= midnight && stamp < next && !jump) return current;
    const index = current ? current.index + 1 : 0;
    if (current) {
      update(current);
      if (jump) current.totals.limited = 1;
      current.end = jump ? elapsed : Math.max(current.start, elapsed - (stamp - next));
      const t = current.totals;
      const done = t.completed + t.failures === t.calls;
      send(current, done);
      if (!done) pending.add(current);
    }
    offset = local.getTimezoneOffset();
    wall = stamp;
    clock = elapsed;
    midnight = local.setHours(0, 0, 0, 0);
    // A skipped midnight can make today's first local time 01:00.
    local.setDate(local.getDate() + 1);
    next = local.setHours(0, 0, 0, 0);
    const d = new Date(midnight - new Date(midnight).getTimezoneOffset() * 60000);
    current = { recordPair, target: targeted ? { requests: 0, writes: 0, failed: 0, targetBytes: 0, missing: 0 } : undefined,
      date: d.toISOString().slice(0, 10), index, sequence: 0, idle: 0, end: 0, previous: '',
      start: Math.max(index ? (jump ? elapsed : 0) : started, elapsed - (stamp - midnight)),
      adjusted: index ? stats.pilot.adjusted : 0,
      totals: { calls: 0, bytes: 0, failures: 0, unknown: 0, durationMs: 0, completed: 0,
        indexedDB: 0, localStorage: 0, sessionStorage: 0, dbBytes: 0, localBytes: 0, sessionBytes: 0,
        dbCompletedBytes: 0, localCompletedBytes: 0, unchanged: 0, equalityUnknown: 0, completedUnknown: 0,
        repeats: 0, candidateBytes: 0, adjusted: 0, pilotSessions: Number(stats.pilot.state !== 'off'),
        paused: 0, limited: Number(!!jump), lightSessions: Number(stats.light) } };
    return current;
  }
  function settle(s: Segment) {
    if (pending.has(s) && s.totals.completed + s.totals.failures === s.totals.calls) {
      pending.delete(s);
      send(s, true);
    }
  }
  function report(final: boolean, inputs: number) {
    if (!event) return;
    if (current) {
      const s = rotate();
      update(s);
      send(s, final, inputs);
    }
    if (final) {
      for (const s of pending) send(s, true);
      pending.clear();
      emit('X');
    }
  }
  function begin() {
    try { return rotate(); } catch { stats.intact = false; }
  }
  return { begin: event ? begin : undefined, settle, report };
}
