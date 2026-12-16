// One sample per completed, single-request target transaction. Unknown
// sizes need stronger frequency evidence. Never retain a key or payload.
export function pressure(now: () => number, limit = 1000) {
  let start = -Infinity, large = -Infinity, unknown = 0, until = -Infinity;
  let gap = 0, last = -Infinity, deadline = Infinity, streak = 0;
  let floor = 0, previous = 0, single = 0;
  return {
    reset() {
      floor = ++this.revision;
      single = 0;
      start = last = large = -Infinity;
      deadline = Infinity;
      streak = until = unknown = 0;
    },
    revision: 0,
    input(e: InputEvent) {
      this.revision++;
      const at = now();
      deadline = Math.min(deadline, at + 3000);
      if (e.isComposing || e.inputType !== 'insertText') {
        last = -Infinity;
        streak = 0;
        return;
      }
      gap = at - last;
      streak = gap <= 800 ? streak + 1 : 1;
      last = at;
    },
    // The site's native debounce may still cancel a timer. Only limit
    // the extra time we add, never revive a cancelled save.
    delay() {
      const at = now();
      if (streak < 2 || at - last > 100 || !this.ready(at)) return 250;
      const tier = streak >= 3 && gap <= 750 && at - large <= 10000 ? 1000 : 500;
      return Math.max(250, Math.min(tier, limit, deadline - at));
    },
    completed(bytes?: number, revision?: number) {
      if (revision !== undefined && revision < floor) return;
      if (revision === this.revision) deadline = Infinity;
      const at = now();
      if (at - start > 3000) { start = at; unknown = 0; }
      if (bytes !== undefined && bytes < 65536) {
        large = -Infinity;
        until = unknown = 0;
      }
      if (bytes === undefined && ++unknown >= 5) until = at + 10000;
      if (bytes !== undefined && bytes >= 65536) {
        if (at - large <= 3000) until = at + 10000;
        large = at;
      }
    },
    // Count consecutive, individually completed adjustments. Multiple
    // adjustments per commit may be beneficial and break the streak.
    merged() { single = 0; },
    settled(adjusted: number) {
      if (previous === adjusted) return false;
      single = adjusted === previous + 1 ? single + 1 : 0;
      previous = adjusted;
      if (single >= 20) limit = 500;
      return single >= 40;
    },
    ready: (at = now()) => at < until,
  };
}
export type Pressure = ReturnType<typeof pressure>;
