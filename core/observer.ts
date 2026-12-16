import type { Counts, Traffic } from './counters.ts';
import type { PauseReason } from './safety.ts';
export type Command = 'read' | 'start' | 'compare' | 'stop' | 'disable';
export type Pilot = { state: 'off' | 'waiting' | 'active' | 'paused'; writes: number; adjusted: number;
  targetOnly?: true; merges?: number; reason: PauseReason | null; confirmed: boolean; pending: number };
export type { Counts, Traffic };
import type { Simulation } from './simulation.ts';
export type { Simulation };
export type Snapshot = {
  simulation?: Simulation;
  light: boolean;
  automatic: boolean;
  background: { writes: number; bytes: number; idle: number };
  pilot: Pilot;
  elapsedMs: number;
  traffic: Record<'indexedDB' | 'localStorage' | 'sessionStorage', Traffic>;
  running: boolean;
  compare: boolean;
  intact: boolean;
  indexedDB: Counts;
  localStorage: Counts;
  sessionStorage: Counts;
  committed: number;
  aborted: number;
};

// Send only a small control function for an already installed observer.
export function control(host: string, command: 'read' | 'stop' | 'disable', protocol: string): Snapshot | null {
  if (window !== top || location.host !== host || location.protocol !== protocol) return null;
  Reflect.get(window, Symbol.for('save-my-ssd.observer.v6'))?.(true);
  const current = Reflect.get(window, Symbol.for('save-my-ssd.observer.v7'));
  const result = typeof current === 'function' ? current(command === 'stop', command === 'disable') : null;
  return result;
}

// Built as one self-contained function for scripting.executeScript.
export { observe } from '../.generated/observer.js';
