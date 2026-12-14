// One sample per completed, single-request target transaction. Unknown
// sizes need stronger frequency evidence. Never retain a key or payload.
export function pressure(now: () => number) {
  let start = -Infinity, large = -Infinity, unknown = 0, until = -Infinity;
  return {
    completed(bytes?: number) {
      const at = now();
      if (at - start > 3000) { start = at; unknown = 0; }
      if (bytes === undefined && ++unknown >= 5) until = at + 10000;
      if (bytes !== undefined && bytes >= 65536) {
        if (at - large <= 3000) until = at + 10000;
        large = at;
      }
    },
    ready: () => now() < until,
  };
}
export type Pressure = ReturnType<typeof pressure>;
