import type { Snapshot, Traffic } from '../core/observer.ts';

export type Point = { at: number; bytes?: number; id?: number };
export function createMeter(stats: Snapshot, now: () => number, started: number) {
  const light = stats.light;
  let background = document.visibilityState === 'hidden';
  function visibility() { background = document.visibilityState === 'hidden'; }
  let lastInput = started;
  const events = ['keydown', 'pointerdown', 'input', 'wheel'];
  function activity() { lastInput = now(); }

  // Count UTF-8 bytes directly. Sample long strings without allocating a second copy.
  function utf8(value: string) {
    const length = value.length;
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

  function measure(row: Traffic, value: unknown, at: number, web = false) {
    if (at - lastInput >= 30000) row.idle++;
    const hidden = light ? background : document.visibilityState === 'hidden';
    if (hidden) {
      stats.background.writes++;
      if (at - lastInput >= 30000) stats.background.idle++;
    }
    let bytes: number | undefined;
    try {
      if (typeof value === 'string') bytes = utf8(value);
      else if (!web && (!light || value instanceof Blob || value instanceof ArrayBuffer || ArrayBuffer.isView(value))) {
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
    const text = String(part);
    if (text.length > 512) return;
    hash = Math.imul(hash ^ (typeof part === 'number' ? 513 : text.length), 16777619);
    for (let i = 0; i < text.length; i++) hash = Math.imul(hash ^ text.charCodeAt(i), 16777619);
    return hash;
  }
  const previous = new Map<Traffic, Point>();
  if (!light) for (const row of Object.values(stats.traffic)) previous.set(row, { at: 0 });
  function record(row: Traffic, id?: number, at = 0, bytes?: number) {
    const prior = previous.get(row);
    if (!prior) return;
    if (id !== undefined && prior.id === id && at >= prior.at) {
      const gap = at - prior.at;
      row.repeats++;
      row.gapMs += gap;
      if (gap <= 300 && prior.bytes !== undefined && bytes !== undefined) {
        row.candidates++;
        row.candidateBytes += prior.bytes;
      }
    }
    prior.id = id;
    prior.at = at;
    prior.bytes = bytes;
  }
  function start() {
    if (light) document.addEventListener('visibilitychange', visibility, true);
    for (const name of events) window.addEventListener(name, activity, { capture: true, passive: true });
  }
  function stop() {
    previous.clear();
    if (light) document.removeEventListener('visibilitychange', visibility, true);
    for (const name of events) window.removeEventListener(name, activity, true);
  }
  return { measure, record, fingerprint, start, stop };
}
export type Meter = ReturnType<typeof createMeter>;
