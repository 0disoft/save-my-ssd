import type { OptimizationPolicy } from './registry.ts';
import { access } from './history-access.ts';
import { fields } from './daily.ts';

// Only the stateless installer is shared in the extension's isolated world.
// Page code never receives the consent token or the receipt IDs.
function attach(...args: Parameters<typeof import('./history-receiver.ts').default>) {
  return Reflect.get(globalThis, 'smsReceiver')?.(...args);
}

export async function prepareSummary(tabId: number, origin: string, policy?: OptimizationPolicy) {
  try {
    const token = await access(origin, policy);
    if (!token) return null;
    const { scripting } = browser;
    const target = { tabId };
    const [[ready]] = await Promise.all([scripting.executeScript({
      target, world: 'MAIN', files: ['/journal.js'],
    }), scripting.executeScript({
      target, files: ['/receiver.js'],
    })]);
    const event = ready?.result;
    if (typeof event !== 'string' || !event) return null;
    const [frame] = await scripting.executeScript({
      target, func: attach, args: [origin, token.token, event, fields, token.identity ?? null],
    });
    return frame?.result ? event : null;
  } catch { return null; }
}
