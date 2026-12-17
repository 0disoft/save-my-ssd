// One sample per completed, single-request target transaction. Unknown
// sizes need stronger frequency evidence. Never retain a key or payload.
declare const __DRAFT_TRIAL__:boolean;
export type Timing = readonly [native:number, medium:number, maximum:number, deadline:number, minimumBytes:number,
  sampleMs?:number, unknownCount?:number, softenAfter?:number, holdMs?:number];
export function pressure(now: () => number, limit = 1000,
  [native,medium,maximum,windowMs,minimum,sample=3000,unknownCount=5,soften=20,hold=10000]: Timing = [250,500,1000,3000,65536]) {
  let start = -Infinity, large = -Infinity, unknown = 0, until = -Infinity;
  let burst=false;
  let rapid = 0, gap = 0, last = -Infinity, deadline = Infinity, streak = 0;
  let cadence = 0, latency = 0;
  let floor = 0, previous = 0, single = 0;
  return {
    reset() {
      burst=false;
      floor = ++this.revision;
      cadence = latency = single = 0;
      start = last = large = -Infinity;
      deadline = Infinity;
      rapid = streak = until = unknown = 0;
    },
    native, maximum, revision: 0,
    ...(typeof __DRAFT_TRIAL__==='undefined'||__DRAFT_TRIAL__ ? {inBurst:()=>burst} : {}),
    input(e: InputEvent) {
      this.revision++;
      const at = now();
      deadline = Math.min(deadline, at + windowMs);
      if (e.isComposing || e.inputType !== 'insertText') {
        last = -Infinity;
        rapid = streak = 0;
        return;
      }
      gap = at - last;
      if ((typeof __DRAFT_TRIAL__==='undefined'||__DRAFT_TRIAL__) && maximum===1300)
        burst=gap<native || (burst && gap<maximum);
      // During a sustained burst the native timer already coalesces writes.
      rapid = gap < native ? rapid + 1 : 0;
      streak = gap <= maximum * .8 ? streak + 1 : 1;
      cadence = streak < 2 ? 0 : streak === 2 ? gap : (cadence * 3 + gap) / 4;
      last = at;
    },
    // The site's native debounce may still cancel a timer. Only limit
    // the extra time we add, never revive a cancelled save.
    delay() {
      const at = now();
      // Never restart a long throttle in a burst. Require consecutive
      // rapid gaps and low commit latency before grouping again.
      if ((typeof __DRAFT_TRIAL__==='undefined'||__DRAFT_TRIAL__) && burst)
        return rapid>=2 && latency<native && at-last<=100 && this.ready(at)
          ? Math.max(native,Math.min(medium,limit,deadline-at)) : native;
      // A throttle already owns its latest value until it fires. Shortening
      // the timer to the next keystroke defeats grouping on this editor.
      if ((typeof __DRAFT_TRIAL__==='undefined'||__DRAFT_TRIAL__) && maximum===1300 &&
          streak && rapid<4 && latency<native && at-last<=100 && this.ready(at))
        return Math.max(native,Math.min(maximum,limit,deadline-at));
      if (latency >= medium || rapid >= 4 || streak < 2 || at - last > 100 || !this.ready(at)) return native;
      // After sustained predictable typing use the lowest tier that still covers the next key.
      const enough = streak >= 6 && cadence >= native && cadence < medium * .85 && gap < medium * .85;
      const tier = !enough && latency < native && streak >= 3 && gap <= maximum * .75 &&
        at - large <= hold ? maximum : medium;
      return Math.max(native, Math.min(tier, limit, deadline - at));
    },
    completed(bytes?: number, revision?: number, elapsed = 0) {
      if (revision !== undefined && revision < floor) return;
      latency = Math.max(0, elapsed, latency * .5);
      if (revision === this.revision) deadline = Infinity;
      const at = now();
      if (at - start > sample) { start = at; unknown = 0; }
      if (bytes !== undefined && bytes < minimum) {
        large = -Infinity;
        until = unknown = 0;
      }
      if (bytes === undefined && ++unknown >= unknownCount) until = at + hold;
      if (bytes !== undefined && bytes >= minimum) {
        if (at - large <= sample) until = at + hold;
        large = at;
      }
    },
    // Count consecutive, individually completed adjustments. Multiple
    // adjustments per commit may be beneficial and break the streak.
    merged() { single = rapid = 0; },
    settled(adjusted: number) {
      if (previous === adjusted) return false;
      single = adjusted === previous + 1 ? single + 1 : 0;
      previous = adjusted;
      if (single >= soften) limit = Math.min(limit,medium);
      return single >= soften*2;
    },
    ready: (at = now()) => at < until,
  };
}
export type Pressure = ReturnType<typeof pressure>;
