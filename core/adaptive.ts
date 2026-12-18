// One sample per completed, single-request target transaction. Unknown
// sizes need stronger frequency evidence. Never retain a key or payload.
export type Strategy = 'single-throttle' | 'paired-throttle' | 'debounce' | 'observe-only';
declare const __HAS_DEBOUNCE__: boolean;
declare const __HAS_PAIRS__: boolean;
export type Timing = readonly [native:number, medium:number, maximum:number, deadline:number, minimumBytes:number,
  sampleMs?:number, unknownCount?:number, softenAfter?:number, holdMs?:number, strategy?:Strategy];
export function pressure(now: () => number, limit = 1000,
  [native,medium,maximum,windowMs,minimum,sample=3000,unknownCount=5,soften=20,hold=10000,strategy="single-throttle"]: Timing = [250,500,1000,3000,65536]) {
  const debounce = (typeof __HAS_DEBOUNCE__==='undefined'||__HAS_DEBOUNCE__) && strategy==='debounce';
  const paired = (typeof __HAS_PAIRS__==='undefined'||__HAS_PAIRS__) && strategy==='paired-throttle';
  let start = -Infinity, large = -Infinity, unknown = 0, until = -Infinity;
  let mergedDraft=false, mixedUntil=-Infinity;
  let rapid = 0, gap = 0, last = -Infinity, deadline = Infinity, streak = 0;
  let cadence = 0, latency = 0;
  let floor = 0, previous = 0, single = 0;
  return {
    reset() {
      if (debounce) {
        mergedDraft=false;
        mixedUntil=-Infinity;
      }
      floor = ++this.revision;
      cadence = latency = single = 0;
      start = last = large = -Infinity;
      deadline = Infinity;
      rapid = streak = until = unknown = 0;
    },
    native, maximum, paired, revision: 0,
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
      // One slow gap often precedes another after just a few rapid keys.
      // Keep the longer tier briefly, never across a new typing session.
      if (debounce) {
        // A recently saved large draft followed by a pause can bridge the next
        // edits for one interval. A second large commit still earns the full hold.
        if (gap>=native && gap<=sample && at-large<=sample) until=Math.max(until,at+maximum);
        mixedUntil=gap>maximum*.8 ? -Infinity : gap>=native ? at+maximum : mixedUntil;
      }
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
      // Gemini cancels and replaces its pending callback. After proven
      // pressure, bridge brief pauses even after four or more fast edits.
      // Keep the original deadline and never resurrect a cancelled timer.
      if (debounce)
        return streak && gap<=sample && latency<native && at-last<=100 && this.ready(at)
          ? Math.max(native,Math.min(gap<native && at>=mixedUntil?medium:maximum,limit,deadline-at)) : native;
      // The paired throttle owns the latest edit. Its deadline is fixed by
      // the first timer, independent of changes in the typing cadence.
      if (paired)
        return streak && latency<native && at-last<=100 && this.ready(at)
          ? Math.max(native,Math.min(maximum,limit,deadline-at)) : native;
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
        // Successful coalescing can itself move the next large write past
        // the sample window. Renew only an unexpired, proven draft burst.
        if (at - large <= sample || debounce && mergedDraft && at<until) until = at + hold;
        large = at;
      }
      if(debounce)mergedDraft=false;
    },
    // Count consecutive, individually completed adjustments. Multiple
    // adjustments per commit may be beneficial and break the streak.
    merged() {
      if (debounce)
        mergedDraft=true;
      single = rapid = 0;
    },
    settled(adjusted: number) {
      if (previous === adjusted) return false;
      single = adjusted === previous + 1 ? single + 1 : 0;
      previous = adjusted;
      if (single >= soften) limit = Math.min(limit,medium);
      return single >= soften*2;
    },
    ready: (at = now()) => strategy!=='observe-only' && at < until,
  };
}
export type Pressure = ReturnType<typeof pressure>;
