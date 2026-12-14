// The MAIN engine and popup are compiled separately. Keep initialization,
// TypeScript shapes and the field allowlists on one definition.
export const counts = () => ({ sets: 0, adds: 0, deletes: 0, clears: 0,
  succeeded: 0, failed: 0, compared: 0, duplicates: 0 });
export const traffic = () => ({ bytes: 0, completedBytes: 0, exact: 0, sampled: 0, unknown: 0, idle: 0,
  repeats: 0, gapMs: 0, candidates: 0, candidateBytes: 0 });
export type Counts = ReturnType<typeof counts>;
export type Traffic = ReturnType<typeof traffic>;
