import { serviceEffects } from './catalog.ts';
import { compare, regression, cohort } from './impact.ts';
import { cycleKey, grant, type OptimizationPolicy } from './registry.ts';
import { readDaily, sessionId } from './daily.ts';
import { consent, day, dayKeys, originPrefix } from './history-schema.ts';

// Only consult this origin's finalized days after history consent. The worker
// tracks only the keys read by each decision. No extra writes.
export async function adaptiveLimit(origin: string, policy: OptimizationPolicy, keys: string[] = []) {
  const local = browser.storage.local;
  const mapping = originPrefix + origin, cycle = cycleKey(grant(policy));
  keys.push(mapping, cycle, consent);
  const data = await local.get([mapping, cycle]);
  const id = data[mapping], version = data[cycle];
  if (!sessionId(id)) return policy.ceiling ?? 1000;
  const names=dayKeys(id);
  keys.push(...names);
  const days = await local.get(names);
  const rows = [], cycleId=sessionId(version) ? version : '';
  for (const [i,key] of names.entries()) {
    const row = readDaily(days[key]);
    // Expire weak benefit estimates after a week, never a failure warning.
    if(serviceEffects && policy.benefit && i>=7){
      if(row?.version===3 && row.insight && regression(row.insight,cohort(policy,cycleId)))return 0;
      continue;
    }
    if (row?.version === 3 && row.insight && !row.partial && !Object.keys(row.open).length) rows.push(row.insight);
  }
  return compare(rows, policy, cycleId, false, true).limit;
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
