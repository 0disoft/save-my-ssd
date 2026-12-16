export const reasons = [
  'editor', 'manual', 'locked', 'conflict', 'coordination', 'navigation', 'offline', 'lifecycle', 'schema', 'reset', 'assets', 'scheduler', 'changed', 'quota', 'denied', 'aborted', 'storage', 'timeout', 'callback', 'ineffective'
] as const;
export type PauseReason = typeof reasons[number];
