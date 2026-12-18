import { cohort } from './impact.ts';
import { cycleKey, grant, type OptimizationPolicy } from './registry.ts';
import { sessionId } from './daily.ts';
import { consent, excludePrefix } from './history-schema.ts';

export const epoch = (scope: string) => 'epoch:' + scope;

export async function access(origin: string, policy?: OptimizationPolicy, ...keys: string[]) {
  const host = new URL(origin).hostname;
  const key = policy && cycleKey(grant(policy));
  keys.push(consent, excludePrefix + host, excludePrefix + origin);
  if (key) keys.push(key);
  const settings = await browser.storage.local.get(keys);
  const token = settings[consent];
  if (settings[excludePrefix + host] || settings[excludePrefix + origin] || !sessionId(token)) return;
  const epochs = await browser.storage.session.get([epoch(host), epoch(origin)]);
  const value = key && settings[key];
  const cycle = sessionId(value) ? value : '';
  return { local: settings, token: [token, epochs[epoch(host)], epochs[epoch(origin)]].join('/'), cycle,
    identity: policy && cohort(policy, cycle) };
}
