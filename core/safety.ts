export const reasons = [
  'manual', 'conflict', 'coordination', 'navigation', 'offline', 'lifecycle', 'schema', 'reset', 'assets', 'scheduler', 'changed', 'quota', 'denied', 'aborted', 'storage', 'timeout', 'callback'
] as const;
export type PauseReason = typeof reasons[number];
