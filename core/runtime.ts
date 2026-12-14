import { createDraftRuntime } from '../adapters/chatgpt-runtime.ts';
import { draftUrl } from '../adapters/chatgpt.ts';

// MAIN scripts cannot share lexical scope across executeScript calls. Stage only
// a factory, never a running hook. Consume once or expire after an interrupted start.
export default function stagePolicy(expected: string, key: string) {
  if (location.origin !== new URL(draftUrl).origin || window !== window.top) return;
  Object.defineProperty(window, key, { configurable: true, value: (approval?: string) => {
    const route = location.href === draftUrl ? location.href : undefined;
    return { create: createDraftRuntime, route, enable: !!route && approval === expected };
  } });
  setTimeout(() => Reflect.deleteProperty(window, key), 5000);
}
