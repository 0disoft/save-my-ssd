import assert from 'node:assert/strict';
import { compareRuns } from './process.mjs';

export function sequence(modes, round) {
  const i = round % modes.length;
  const order = modes.slice(i).concat(modes.slice(0,i));
  return Math.floor(round / modes.length) % 2 ? order.reverse() : order;
}

function stats(values) {
  if (!values.every(Number.isFinite)) return null;
  const sorted = [...values].sort((a,b) => a-b);
  const n = values.length;
  const mean = values.reduce((a,b) => a+b) / n;
  return { median: (sorted[Math.floor(n/2)] + sorted[Math.floor((n-1)/2)]) / 2,
    variance: values.reduce((sum,v) => sum + (v-mean)**2, 0) / n, worst: sorted.at(-1) };
}

export function pairedSummary(samples, net = false) {
  assert.ok([5,10].includes(samples.length));
  const baseline = samples[0].off;
  const modes = Object.keys(samples[0]);
  assert.ok((net ? ['off','adaptive'] : ['off','light','detailed','history']).every(mode => modes.includes(mode)));
  const summary = {};
  for (const mode of modes) {
    const rows = samples.map(s => s[mode]);
    if (mode === 'adaptiveControl') assert.ok(rows.every(r=>r.adjusted===0 && r.inputs===r.commits));
    const deltas = rows.map((r,i) => {
      assert.equal(Object.keys(samples[i]).length, modes.length);
      assert.ok(r && r.mode === mode && r.requests === r.commits && r.commits > 0 && JSON.stringify(r.interval) === JSON.stringify(baseline.interval) && r.inputs === baseline.inputs &&
        compareRuns(baseline,r), 'Mismatched trial');
      return compareRuns(samples[i].off,r);
    });
    if (mode === 'history' || mode === 'adaptiveHistory') assert.ok(rows.every(r => r.daily?.calls === r.commits + r.tabs &&
      (r.daily.changes > 0 || mode === 'adaptiveHistory' && r.daily.changes === null) && r.daily.bytes > 0));
    const perInput = f => stats(rows.map(r => f(r) == null ? null : f(r) / r.inputs));
    const distribution = differences => Object.fromEntries(Object.keys(differences[0])
      .map(k => [k, stats(differences.map(d => d[k]))]));
    summary[mode] = {
      inputP95Ms:stats(rows.map(r=>r.inputP95Ms)),
      controls:rows.filter(r=>r.control).length,
      setup:stats(rows.map(r=>r.setupMs)),teardown:stats(rows.map(r=>r.teardownMs)),
      requests: perInput(r => r.requests), commits: perInput(r => r.commits),
      siteFileGrowth: perInput(r => r.sampledFileGrowthBytes),
      dailyBytes: perInput(r => r.daily?.bytes ?? 0),
      dailyChanges: perInput(r => r.daily ? r.daily.changes : 0),
      osTransfer: perInput(r => r.osWriteTransferBytes), cpuSeconds: perInput(r => r.cpuSeconds),
      vsOff: distribution(deltas),
    };
    if (net && baseline.areas) {
      const areas = ['site','extension','sessions','cache','other'];
      assert.ok(rows.every(r => areas.every(k => Number.isSafeInteger(r.areas?.[k]) && r.areas[k]>=0) &&
        areas.reduce((sum,k)=>sum+r.areas[k],0) === r.profileGrowth), 'Incomplete profile breakdown');
      summary[mode].areas = Object.fromEntries(areas.map(k=>[k,perInput(r=>r.areas[k])]));
      summary[mode].vsOff.areas = Object.fromEntries(areas.map(k=>[k,
        stats(rows.map((r,i)=>(r.areas[k]-samples[i].off.areas[k])/r.inputs))]));
    }
    if (net) {
      for (const key of ['profileChanges','siteChanges','profileGrowth']) {
        summary[mode][key] = perInput(r=>r[key]);
        summary[mode].vsOff[key] = stats(rows.map((r,i)=>{
          const off = samples[i].off;
          return r[key] == null || off[key] == null ? null : (r[key]-off[key])/r.inputs;
        }));
      }
    } else if (mode === 'history' || mode === 'optimize' || mode === 'adaptive') {
      const delta = rows.map((r,i) => compareRuns(samples[i].detailed,r));
      summary[mode].vsDetailed = distribution(delta);
    }
  }
  return summary;
}
