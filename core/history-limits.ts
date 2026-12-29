import { serviceEffects } from './catalog.ts';
import { compare, regression, cohort } from './impact.ts';
import { cycleKey, grant, type OptimizationPolicy } from './registry.ts';
import { readDaily, sessionId } from './daily.ts';
import { consent, dailyPrefix, dateLength, day, dayKeys, originPrefix } from './history-schema.ts';

// Only consult this origin's finalized days after history consent. The worker
// tracks only the keys read by each decision. No extra writes.
export async function adaptiveLimit(origin: string, policy: OptimizationPolicy, keys: string[] = []) {
  const local = browser.storage.local;
  const mapping = originPrefix + origin, cycle = cycleKey(grant(policy));
  keys.push(mapping, cycle, consent);
  const { [mapping]: id, [cycle]: version } = await local.get([mapping, cycle]);
  if (!sessionId(id)) return policy.ceiling ?? 1000;
  const names=dayKeys(id);
  keys.push(...names);
  return decision(names,await local.get(names),policy,sessionId(version) ? version : '')[0];
}

// Both the worker and the report use newest-first retention keys, regardless
// of the report filter. Regression uses the entire safety window.
export function decision(
  names: string[], days: Record<string, unknown>, policy: OptimizationPolicy, cycleId: string,
): readonly [limit: number, basis: ReturnType<typeof compare>['basis'], span: number, matchedDaysOrWarningDate: number | string] {
  const span = serviceEffects && policy.benefit ? 7 : names.length;
  const rows = [];
  let age = 0;
  for (const key of names) {
    const expired = age++ >= span;
    const row = readDaily(days[key]);
    if (row?.version !== 3 || !row.insight) continue;
    // Only final receipts feed regression, even when other sessions are unfinished.
    if (regression(row.insight, cohort(policy, cycleId)))
      return [0, 'warning', names.length, key.slice(dailyPrefix.length,dailyPrefix.length+dateLength)] as const;
    if (!expired && !row.partial && !Object.keys(row.open).length) rows.push(row.insight);
  }
  const result = compare(rows, policy, cycleId, false, true);
  return [result.limit, result.basis, span, result.days] as const;
}

export function limitCache(read=adaptiveLimit) {
  const cache=new Map<string,{keys:string[];value:ReturnType<typeof adaptiveLimit>}>();
  return {
    limitFor(origin:string, policy:OptimizationPolicy) {
      const key=origin+grant(policy)+day();
      const hit=cache.get(key);
      if(hit)return hit.value;
      if(cache.size>=8)cache.delete(cache.keys().next().value!);
      const keys:string[]=[];
      const value=read(origin,policy,keys).catch(error=>{
        if(cache.get(key)?.value===value)cache.delete(key);
        throw error;
      });
      cache.set(key,{keys,value});
      return value;
    },
    invalidate(changes:object) {
      for(const [key,row] of cache)
        if(row.keys.some(k=>Object.hasOwn(changes,k)))cache.delete(key);
    },
  };
}
