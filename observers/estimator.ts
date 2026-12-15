import { short, medium, long, large, inactive } from '../core/simulation.ts';
import { largeBytes } from '../core/patterns.ts';
import type { Snapshot, Traffic } from '../core/observer.ts';

export type Point = { at: number; bytes?: number; id?: number };
export function createMeter(stats: Snapshot, now: () => number, started: number) {
  const light = stats.light;
  let background = document.visibilityState === 'hidden';
  function visibility() {
    background = document.visibilityState === 'hidden';
    if (stats.automatic) listen(!background);
  }
  function quiet(at: number) {
    return stats.automatic && (background || at - lastInput >= 30000);
  }
  let lastInput = started;
  const events = ['keydown', 'pointerdown', 'input', 'wheel'];
  // Only light mode can coalesce clock reads: it needs a 30 s idle flag,
  // never a gap between writes. Sample again at the next microtask, after
  // activity, every 64 writes, and on every call near the threshold.
  let remaining = 0, sampledAt = started, scheduled = false;
  function invalidate() { remaining = 0; scheduled = false; }
  function activity(event: Event) {
    if (!stats.automatic || event.isTrusted) { lastInput = now(); remaining = 0; }
  }
  function sampleTime() {
    sampledAt = now();
    if (sampledAt - lastInput < 29000) {
      remaining = 63;
      if (!scheduled) { scheduled = true; queueMicrotask(invalidate); }
    } else if (sampledAt - lastInput >= 30000) remaining = Infinity;
    return sampledAt;
  }
  function lightTime() {
    if (!remaining) return sampleTime();
    remaining--;
    return sampledAt;
  }

  // Count UTF-8 bytes directly. Sample long strings without allocating a second copy.
  function utf8(value: string, nonAscii = false) {
    const length = value.length;
    if (!nonAscii && length <= 64) {
      let i = 0;
      while (i < length && value.charCodeAt(i) < 128) i++;
      if (i === length) return length;
    }
    const samples = Math.min(length, light ? 64 : 256);
    let bytes = 0;
    const runs = length <= samples ? 1 : 8;
    const width = samples / runs;
    for (let run = 0; run < runs; run++) {
      const start = Math.floor(run * (length - width) / 7);
      for (let at = start; at < start + width; at++) {
        const c = value.charCodeAt(at);
        if (c < 128) bytes++;
        else if (c < 2048) bytes += 2;
        else if (((c & 0xfc00) === 0xd800 && (value.charCodeAt(at + 1) & 0xfc00) === 0xdc00) ||
                 ((c & 0xfc00) === 0xdc00 && (value.charCodeAt(at - 1) & 0xfc00) === 0xd800)) bytes += 2;
        else bytes += 3;
      }
    }
    return samples === length ? bytes : Math.round(bytes * length / samples);
  }

  // Only inspect successfully submitted values. Never invoke accessors or toJSON.
  const nativeSize = (proto: object, key: string) => Object.getOwnPropertyDescriptor(proto, key)?.get;
  const blobSize = nativeSize(Blob.prototype, 'size');
  const bufferSize = nativeSize(ArrayBuffer.prototype, 'byteLength');
  const viewSize = nativeSize(DataView.prototype, 'byteLength');
  const typedSize = nativeSize(Object.getPrototypeOf(Uint8Array.prototype), 'byteLength');
  function estimate(value: unknown, budget = { left: 32 }, depth = 0): number | undefined {
    if (--budget.left < 0 || depth > 4) return;
    if (typeof value === 'string') return utf8(value);
    if (typeof value === 'number') return 8;
    if (value === null || typeof value === 'boolean') return 1;
    if (typeof value !== 'object') return;
    if (value instanceof Blob) return blobSize?.call(value);
    if (value instanceof ArrayBuffer) return bufferSize?.call(value);
    if (ArrayBuffer.isView(value)) return (value instanceof DataView ? viewSize : typedSize)?.call(value);
    if (Array.isArray(value)) {
      const n = Math.min(4, value.length);
      if (!n) return 0;
      let sum = 0;
      for (let i = 0; i < n; i++) {
        const at = Math.round(i * (value.length - 1) / Math.max(1, n - 1));
        const item = Object.getOwnPropertyDescriptor(value, at);
        if (!item || !('value' in item)) return;
        const bytes = estimate(item.value, budget, depth + 1);
        if (bytes === undefined) return;
        sum += bytes;
      }
      return Math.round(sum * value.length / n);
    }
    const proto = Object.getPrototypeOf(value);
    if (proto !== Object.prototype && proto !== null) return;
    let total = 0;
    let visited = 0;
    for (const key in value) {
      if (++visited > 16 || !Object.hasOwn(value, key)) return;
      const desc = Object.getOwnPropertyDescriptor(value, key);
      if (!desc || !('value' in desc)) return;
      const part = estimate(desc.value, budget, depth + 1);
      if (part === undefined) return;
      total += part + utf8(key);
    }
    return total;
  }

  // Both setItem paths use this after a successful string write outside
  // comparison mode. No additional clock read or key hash for light mode.
  function countString(row: Traffic, value: string, at: number) {
    const length = value.length;
    let bytes: number | undefined;
    if (at - lastInput < 30000 && length <= 64 && row.bytes <= 1e12 - length * 3 &&
        !(light ? background : document.visibilityState === 'hidden')) {
      bytes = length;
      for (let i = 0; i < length; i++) {
        if (value.charCodeAt(i) >= 128) { bytes = utf8(value, true); break; }
      }
      row.bytes += bytes;
      row.exact++;
    } else bytes = measure(row, value, at, true);
    row.completedBytes = row.bytes;
    return bytes;
  }

  // Select once per observation so light writes never enter fingerprinting.
  const stringSet = light
    ? (row: Traffic, _key: unknown, value: string) => countString(row, value, lightTime())
    : (row: Traffic, key: unknown, value: string) => {
        const at = now();
        const bytes = countString(row, value, at);
        record(row, quiet(at) ? undefined : fingerprint(key), at, bytes);
        return bytes;
      };

  function measure(row: Traffic, value: unknown, at: number, web = false, targeted = false) {
    if (at - lastInput >= 30000) row.idle++;
    const hidden = light ? background : document.visibilityState === 'hidden';
    if (hidden) {
      stats.background.writes++;
      if (at - lastInput >= 30000) stats.background.idle++;
    }
    let bytes: number | undefined;
    try {
      if (typeof value === 'string') bytes = utf8(value);
      else if (!web && !quiet(at) && (!light || targeted || value instanceof Blob || value instanceof ArrayBuffer || ArrayBuffer.isView(value))) {
        bytes = estimate(value);
      }
    } catch { /* unsupported payload */ }
    if (bytes === undefined || !Number.isSafeInteger(bytes) || bytes < 0 || bytes > 1e12 - row.bytes) {
      row.unknown++;
      return;
    }
    row.bytes += bytes;
    if (hidden) stats.background.bytes += bytes;
    if (typeof value === 'string' ? value.length <= (light ? 64 : 256) :
        value instanceof Blob || value instanceof ArrayBuffer || ArrayBuffer.isView(value)) row.exact++;
    else row.sampled++;
    return bytes;
  }

  // One ephemeral fingerprint per storage area. No keys or payloads leave the call.
  function fingerprint(part: unknown, hash = 2166136261) {
    if (typeof part !== 'number' && typeof part !== 'string') return;
    const text = typeof part === 'string' ? part : String(part);
    if (text.length > 512) return;
    hash = Math.imul(hash ^ (typeof part === 'number' ? 513 : text.length), 16777619);
    for (let i = 0; i < text.length; i++) hash = Math.imul(hash ^ text.charCodeAt(i), 16777619);
    return hash;
  }
  const bins = light ? undefined : stats.simulation = [0,0,0,0,0,0,0,0];
  const previous = light ? undefined : new Map<Traffic, Point>();
  if (previous) for (const row of Object.values(stats.traffic)) previous.set(row, { at: 0 });
  function record(row: Traffic, id?: number, at = 0, bytes?: number) {
    const prior = previous?.get(row);
    if (!prior) return;
    if (id !== undefined && prior.id === id && at >= prior.at) {
      const gap = at - prior.at;
      row.repeats++;
      row.gapMs += gap;
      if (bins && prior.at - lastInput >= 30000) bins[inactive]++;
      if (bins && gap <= 1000 && prior.bytes !== undefined && bytes !== undefined) {
        bins[long]++; bins[long + 1]! += prior.bytes;
        if (gap <= 500) { bins[medium]++; bins[medium + 1]! += prior.bytes; }
        if (gap <= 250) { bins[short]++; bins[short + 1]! += prior.bytes; }
        // Keep the historical 300 ms series comparable across versions.
        if (gap <= 300) {
          row.candidates++;
          row.candidateBytes += prior.bytes;
          if (prior.bytes >= largeBytes) bins[large]++;
        }
      }
    }
    prior.id = id;
    prior.at = at;
    prior.bytes = bytes;
  }
  function listen(active: boolean) {
    for (const name of events) {
      if (active) window.addEventListener(name, activity, { capture: true, passive: true });
      else window.removeEventListener(name, activity, true);
    }
  }
  function start() {
    if (light || stats.automatic) document.addEventListener('visibilitychange', visibility, true);
    listen(!stats.automatic || !background);
  }
  function stop() {
    previous?.clear();
    if (light || stats.automatic) document.removeEventListener('visibilitychange', visibility, true);
    listen(false);
  }
  return { quiet, stringSet, lightTime, measure, record, fingerprint, start, stop };
}
export type Meter = ReturnType<typeof createMeter>;
