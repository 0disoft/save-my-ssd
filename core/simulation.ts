// Keep the v7 bridge tuple compact. Each interval starts with a count
// followed by the estimated bytes of the superseded values.
export type Simulation = [number, number, number, number, number, number, number, number];
export const short = 0, medium = 2, long = 4, large = 6, inactive = 7;
export const intervals = [short, medium, long] as const;

export function increments(v: Simulation) {
  return intervals.map(i => ({
    count: v[i], bytes: v[i + 1]!,
    extra: i ? v[i + 1]! - v[i - 1]! : null,
  }));
}

// Smallest tested interval covering at least 95% of the one-second
// candidate bytes. No extrapolation when some sizes are unknown.
export function plateau(v: Simulation, complete: boolean) {
  const total = v[long + 1]!;
  if (!complete || !total) return;
  if (v[short + 1]! * 100 >= total * 95) return 250;
  if (v[medium + 1]! * 100 >= total * 95) return 500;
}
