import { pairedSummary, sequence } from '../benchmarks/paired.mjs';
import assert from 'node:assert/strict';
import test from 'node:test';
import { memoryTrend, compareRuns, transferDelta } from '../benchmarks/process.mjs';

test('OS traffic uses only surviving browser processes and preserves unavailable counters', () => {
  const sample = rows => ({ transfers: new Map(rows) });
  const a = sample([['old', 400], ['both', 90]]);
  const b = sample([['new', 300], ['both', 150]]);
  assert.equal(transferDelta(a,b), 60);
  assert.equal(transferDelta(a,null), null);
  assert.equal(transferDelta(a,sample([['new',500]])), null);
  const off = { version: 'x', tabs: 1, kib: 1, inputs: 10, commits: 10, sampledFileGrowthBytes: 100 };
  const run = { ...off, inputs: 5, commits: 2, sampledFileGrowthBytes: 30 };
  assert.deepEqual(compareRuns(off,run), { commitsPerInputDelta: -.6, fileGrowthPerInputDelta: -4,
    osTransferPerInputDelta: null, cpuSecondsPerInputDelta: null });
  assert.equal(compareRuns(off,{ ...run, tabs: 3 }), null);
});

test('a short or interrupted soak cannot pass the hourly working set assessment', () => {
  const full = Array.from({ length: 480 }, (_, i) => [i*60000, 100000+i]);
  assert.equal(memoryTrend(full, 28799999), null);
  assert.equal(memoryTrend(full.slice(61), 28800000), null);
  assert.equal(memoryTrend(full, 28800000).sustainedGrowth, true);
  assert.equal(memoryTrend(full.map(([t]) => [t,500]), 28800000).sustainedGrowth, false);
});

test('paired runs balance mode order, compare within rounds and keep missing layers unknown', () => {
  const modes = ['off','light','detailed','history','optimize'];
  const samples = modes.map((_, i) => Object.fromEntries(sequence(modes,i).map(mode => [mode, {
    version: 'same', interval: 500, mode, tabs: 1, kib: 1, inputs: 4,
    requests: mode === 'optimize' ? 1 : 4, commits: mode === 'optimize' ? 1 : 4,
    sampledFileGrowthBytes: (i+1)*4, osWriteTransferBytes: i ? 100 : null,
    daily: mode === 'history' ? { bytes: 800, changes: 1, calls: 5 } : null,
  }])));
  assert.deepEqual(samples.map(row => Object.keys(row)[0]),modes);
  assert.deepEqual(sequence(modes,5),[...modes].reverse());
  const extra = samples.map(row => ({ ...row, adaptive: { ...row.light, mode: 'adaptive' } }));
  assert.equal(pairedSummary(extra).adaptive.vsDetailed.commitsPerInputDelta.median, 0);
  const gecko = samples.map(row=>({...row,adaptiveControl:{...row.light,mode:'adaptiveControl',adjusted:0}}));
  assert.ok(pairedSummary(gecko).adaptiveControl);
  gecko[0].adaptiveControl.adjusted=1;
  assert.throws(()=>pairedSummary(gecko));
  const result = pairedSummary(samples);
  assert.deepEqual(result.off.siteFileGrowth,{ median:3, variance:2, worst:5 });
  assert.equal(result.light.osTransfer,null);
  assert.equal(result.history.dailyBytes.median,200);
  assert.equal(result.history.dailyChanges.median,0.25);
  assert.equal(result.optimize.vsOff.commitsPerInputDelta.median,-0.75);
  assert.equal(result.optimize.vsDetailed.commitsPerInputDelta.worst,-0.75);
  assert.equal(result.optimize.vsOff.osTransferPerInputDelta,null);
  assert.throws(() => pairedSummary(samples.slice(1)));
  for (const change of [{ daily:null },{ requests:5 },{ interval:250 },{ inputs:3 },{ version:'other' },{ tabs:3 },{ kib:250 }]) {
    const altered = structuredClone(samples);
    Object.assign(altered[1].history,change);
    assert.throws(() => pairedSummary(altered),assert.AssertionError);
  }
});

test('profile growth and paired file notifications exclude shrinking files and preserve missing data',async()=>{
  const {positiveGrowth,growthByArea} = await import('../benchmarks/profile.mjs');
  assert.equal(positiveGrowth(new Map([['a',10],['b',5]]),new Map([['a',2],['b',7],['c',3]])),5);
  const after = new Map(['IndexedDB','Local Extension Settings','Sessions','Code Cache','Other'].map((p,i)=>['profile/'+p+'/db',i+1]));
  assert.deepEqual(growthByArea('profile',new Map(),after),{site:1,extension:2,sessions:3,cache:4,other:5});
  const run = {interval:350,version:'same',kib:250,tabs:1,inputs:8,profileGrowth:150,profileChanges:40};
  const samples = Array.from({length:5},()=>({
    off:{...run,mode:'off',requests:8,commits:8},
    adaptive:{...run,mode:'adaptive',requests:3,commits:3,profileChanges:24,profileGrowth:166},
  }));
  const delta = pairedSummary(samples,true).adaptive.vsOff;
  assert.equal(delta.profileChanges.median,-2);
  assert.equal(delta.profileGrowth.median,2);
  assert.equal(delta.siteChanges,null);
});

test('cost summaries require complete area totals and confirmed daily writes',()=>{
  const run = {version:'same',kib:250,tabs:1,inputs:5,interval:350,requests:3,commits:3,
    areas:{site:50,extension:0,sessions:0,cache:5,other:0},profileGrowth:55};
  const samples = Array.from({length:10},()=>({
    off:{...run,mode:'off'},adaptive:{...run,mode:'adaptive'},
    adaptiveHistory:{...run,mode:'adaptiveHistory',daily:{calls:4,bytes:800,changes:1},
      areas:{...run.areas,extension:10},profileGrowth:65},
  }));
  assert.equal(pairedSummary(samples,true).adaptiveHistory.vsOff.areas.extension.median,2);
  samples[0].adaptiveHistory.daily.changes=null;
  samples[0].adaptiveHistory.control=true;
  const report=pairedSummary(samples,true).adaptiveHistory;
  assert.equal(report.dailyChanges,null);
  assert.equal(report.controls,1);
  samples[0].adaptiveHistory.profileGrowth++;
  assert.throws(()=>pairedSummary(samples,true),/profile breakdown/);
  samples[0].adaptiveHistory.profileGrowth--;
  samples[0].adaptiveHistory.daily.calls--;
  assert.throws(()=>pairedSummary(samples,true));
});
