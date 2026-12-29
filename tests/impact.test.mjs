import { draftPolicy } from '../adapters/chatgpt.ts';
import test from 'node:test';
import assert from 'node:assert/strict';
import { compare as comparePolicy, include, validExtra } from '../core/impact.ts';
import { HistoryIndex, rank } from '../core/ranking.ts';
import { day } from '../core/history.ts';

const compare = rows => comparePolicy(rows, draftPolicy);
const monitor = { calls: 30, completed: 30, paused: 0, indexedDB: 30, dbCompletedBytes: 2000, completedUnknown: 0, durationMs: 20000, failures: 0,
  pilotSessions: 0, adjusted: 0, repeats: 5, unknown: 0 };
const pilot = { ...monitor, pilotSessions: 1, adjusted: 3 };
const normal = { inputs: 20, writes: 15, idle: 2, requests: 15, failed: 0, targetBytes: 1000, missing: 0 };
const extra = { ...normal, requests: 10, writes: 10 };

test('only completed comparable cohorts contribute, never invent a zero or force a decrease', () => {
  const a = include(undefined, monitor, normal, draftPolicy);
  const b = include(undefined, pilot, extra, draftPolicy);
  assert.equal(compare([a, a, b, b]).result, null);
  assert.equal(compare([a, a, a, b, b, b]).matched, 0);
  const pair = include(a, pilot, extra, draftPolicy);
  assert.equal(compare([pair, pair]).result, null);
  const result = compare([pair, pair, pair]).result;
  assert.equal(result.monitor, 0.75);
  assert.equal(result.adjusted, 0.5);
  assert.equal(result.difference.toFixed(1), '-33.3');
  assert.deepEqual(result.perMinute, [3000, 3000]);
  const more = include(a, { ...pilot, completedUnknown: 1 }, { ...normal, requests: 18, writes: 18, missing: 1 }, draftPolicy);
  const { result: increase, days, lower } = compare([more, more, more]);
  assert.deepEqual([days, lower], [3, 0]);
  assert.equal(increase.difference.toFixed(), '20');
  assert.equal(increase.perMinute, null);
  for (const patch of [{ durationMs: 5000 }, { durationMs: 180000 }, { paused: 1 },
    { limited: 1 }, { failures: 1 }, { adjusted: 0 }, { lightSessions: 1 }]) {
    const x = include(a, { ...pilot, ...patch }, extra, draftPolicy);
    assert.equal(compare([x, x, x]).matched, 0);
  }
  assert.equal(compare([a, { ...b, groups: { 'old/1/5': Object.values(b.groups)[0] } }]).matched, 0);
  assert.equal(compare([include(a, pilot, extra, undefined)]).matched, 0);
  assert.equal(compare([include(a, pilot, { ...extra, inputs: 80 }, draftPolicy)]).matched, 0);
  assert.ok(validExtra(extra, pilot));
  for (const patch of [{ failed: 1 }, { requests: 11 }, { requests: 9 }, { missing: 1 }, { targetBytes: 2001 }])
    assert.equal(validExtra({ ...extra, ...patch }, pilot), false);
  assert.equal(validExtra({ ...extra, text: 'draft' }, pilot), false);
  assert.equal(validExtra({ ...extra, writes: 31 }, pilot), false);
});

test('host ranking handles partial coverage, missing measurements and date filters', () => {
  const date = day();
  const item = { bytes: 500, legacySessions: 0, detail: { durationMs: 60000, dbCompletedBytes: 500 },
    insight: include(undefined, monitor, normal, undefined) };
  const rows = [{ date, host: 'notes.example', item },
    { date, host: 'older.example', item: { bytes: 900, detail: { localCompletedBytes: 900 }, legacySessions: 1 } },
    { date: day(-1), host: 'notes.example', item }];
  assert.equal(rank(rows, [date], '', 'bytes').ranking[0].host, 'older.example');
  assert.deepEqual(rank(rows, [date], '', 'hour').ranking.map(r => r.value), [30000, null]);
  assert.deepEqual(rank(rows, [date], '', 'idle').ranking.map(r => r.value), [2, null]);
  assert.equal(rank(rows, [date, day(-1)], 'NOTES', 'idle').ranking[0].value, 4);
  assert.equal(rank(rows, [date], '', 'repeat').ranking[0].value.toFixed(1), '16.7');
});

test('safety denominators include failed, paused and unresolved runs without mixing policies', () => {
  const baseline = include(undefined, monitor, normal, draftPolicy);
  const interrupted = include(baseline, { ...pilot, failures: 2, completed: 25, paused: 1 }, { ...extra, requests: 15, failed: 2 }, draftPolicy);
  const unconfirmed = include(interrupted, { ...pilot, completed: 29 }, { ...extra, requests: 11 }, draftPolicy);
  const row = include(unconfirmed, pilot, extra, { ...draftPolicy, scope: 'other' });
  const { matched, outcomes } = compare([row]);
  assert.equal(matched, 0);
  assert.deepEqual(outcomes[1], { calls: 26, failed: 2, pending: 4, paused: 1, segments: 2, bytes: 2000, other: 0, missing: 0, incomplete: 2 });
  assert.deepEqual(outcomes[0], { calls: 15, failed: 0, pending: 0, paused: 0, segments: 1, bytes: 1000, other: 0, missing: 0, incomplete: 0 });
  const pair = include(baseline, pilot, extra, draftPolicy);
  const old = { ...pair, targets: undefined };
  const increase = include(baseline, pilot, { ...extra, requests: 18, writes: 18 }, draftPolicy);
  const mixed = compare([old, pair, increase]);
  assert.deepEqual([mixed.days, mixed.lower, mixed.matched], [3, 2, 3]);
  assert.equal(mixed.outcomes[1].segments, 2);
  assert.equal(compare([old]).outcomes.length, 0);
  for (const patch of [{ browser: 'firefox' }, { url: 'https://chatgpt.com/c' }, { action: 'other' }, { revision: '3' }, { id: 'other' }, { scope: 'other' }]) {
    const different = comparePolicy([pair], { ...draftPolicy, ...patch });
    assert.equal(different.matched, 0);
    assert.deepEqual(different.outcomes, []);
  }
});

test('draft warning stops adaptive timing only at the exact request, failure and rate thresholds', () => {
  function add(row, timing, [requests, failed, pending = 0]) {
    const totals = { ...(timing ? pilot : monitor), indexedDB: requests, calls: requests,
      completed: requests - failed - pending, failures: failed };
    const evidence = { ...normal, requests, writes: totals.completed, failed };
    assert.ok(validExtra(evidence, totals));
    return include(row, totals, evidence, draftPolicy);
  }
  for (const [before, after, warning] of [
    [[20, 0], [20, 2], true],
    [[19, 0], [20, 2], false],
    [[20, 0], [19, 2], false],
    [[20, 0], [20, 1], false],
    [[20, 0, 1], [20, 2], false],
    [[20, 0], [20, 2, 1], false],
    // 1/50 vs 3/100 is exactly one percentage point. One more success falls below it.
    [[50, 1], [100, 3], true],
    [[50, 1], [101, 3], false],
    [[20, 1], [100, 3], false],
  ]) {
    const row = add(add(undefined, false, before), true, after);
    const result = comparePolicy([row], draftPolicy, '', false, true);
    assert.deepEqual([result.warnings, result.verdict, result.limit],
      warning ? [1, 'warning', 0] : [0, 'insufficient', 1000], JSON.stringify({before, after}));
  }
});

test('policy verdict requires ten matches, three days and complete outcomes for the current grant', () => {
  function paired(n, writes = 12) {
    let row;
    for (let i = 0; i < n; i++) {
      row = include(include(row, monitor, normal, draftPolicy), pilot, { ...extra, requests: writes, writes }, draftPolicy);
    }
    return row;
  }
  const a = paired(3), b = paired(4);
  assert.equal(compare([a,a,a]).verdict, 'insufficient');
  assert.equal(compare([paired(5),paired(5)]).verdict, 'insufficient');
  assert.equal(compare([a,a,b]).verdict, 'effective');
  assert.deepEqual(compare([a,a,b]).daily.map(n => Math.round(n * 100)), [-20,-20,-20]);
  const unconfirmed = include(b, pilot, { ...extra, inputs: 0 }, draftPolicy);
  assert.equal(compare([a,a,unconfirmed]).verdict, 'unclear');
  const manual = include(b, { ...pilot, paused: 1 }, { ...extra, inputs: 0 }, draftPolicy);
  assert.equal(compare([a,a,manual]).outcomes[1].failed, 0);
  assert.equal(compare([a,a,manual]).verdict, 'effective');
  assert.equal(compare([a,a,{ ...b, targets: undefined }]).verdict, 'insufficient');
  assert.equal(compare([a,a,paired(4,14)]).verdict, 'unclear');
  assert.equal(compare([a,a,include(b, { ...pilot, completed: 29 }, { ...extra, requests: 11 }, draftPolicy)]).verdict, 'unclear');
  assert.equal(compare([paired(8), paired(1), paired(1)]).verdict, 'insufficient');
  assert.equal(comparePolicy([a,a,b], draftPolicy, 'fresh').matched, 0);
  assert.equal(comparePolicy([a,a,b], draftPolicy, '', true).verdict, 'insufficient');
  const unrelated = include(b, { ...pilot, completed: 26, failures: 4 }, extra, draftPolicy);
  assert.equal(compare([a,a,unrelated]).verdict, 'unclear');
  assert.equal(compare([unrelated]).outcomes[1].other, 4);
  let sparse = b;
  for (let i = 0; i < 21; i++) sparse = include(sparse, monitor, { ...normal, inputs: 80 }, draftPolicy);
  assert.ok(compare([a,a,sparse]).coverage < .5);
  assert.equal(compare([a,a,sparse]).verdict, 'insufficient');
  const bad = include(b, { ...pilot, completed: 26, failures: 4 }, { ...extra, requests: 14, failed: 4 }, draftPolicy);
  assert.equal(compare([a,a,bad]).verdict, 'warning');
  assert.equal(comparePolicy([a,a,bad], { ...draftPolicy, revision: '3' }).verdict, 'insufficient');
});

test('10k rows, incremental ranking equals rebuilt results after edits, deletions and filter changes', t => {
  const days = Array.from({length: 25}, (_, i) => day(i-24));
  const index = new HistoryIndex(), all = new Map();
  function set(host, date, amount) {
    const key = host + '/' + date;
    const row = { host, date, item: { legacySessions: 0, detail: { durationMs: 60000, dbCompletedBytes: amount } } };
    if (amount) all.set(key, row);
    else all.delete(key);
    index.update(host, date, all.get(key));
  }
  for (let i = 0; i < 400; i++) for (const d of days) set('site' + i, d, i + 1);
  index.select(days, '', 'bytes');
  const first = index.cache.get('site1');
  const filters = [], updates = [];
  for (let i = 0; i < 60; i++) {
    const start = performance.now();
    index.select(days, i % 2 ? 'site2' : '', 'bytes');
    const mid = performance.now();
    set('site0', days[i % 25], i % 3 ? i : 0);
    index.select(days, '', 'bytes');
    filters.push(mid - start);
    updates.push(performance.now() - mid);
  }
  assert.equal(index.cache.get('site1'), first);
  for (const [dates, query, sort] of [[days,'','bytes'], [days.slice(-7),'SITE1','hour'], [days,'site','idle']]) {
    assert.deepEqual(index.select(dates, query, sort), rank(all.values(), dates, query, sort));
  }
  const p95 = a => a.sort((a,b) => a-b)[56].toFixed(2);
  t.diagnostic('10k index p95 ms filter ' + p95(filters) + ', update ' + p95(updates));
});

test('filter changes skip daily rows of excluded sites and restore their updated totals on reset', () => {
  const index = new HistoryIndex(), date = day();
  let reads = 0;
  const set = (host, calls) => index.update(host, date, {
    host, get date() { if (host === 'other') reads++; return date; },
    item: { calls, failures: 0, detail: { dbCompletedBytes: calls, localCompletedBytes: 0 } },
  });
  set('target', 2);
  set('other', 5);
  const select = query => index.select([date], query, 'bytes');
  assert.equal(select('').calls, 7);
  reads = 0;
  assert.deepEqual(select('tar').values, [2]);
  assert.equal(reads, 0);
  set('other', 8);
  reads = 0;
  assert.equal(select('target').calls, 2);
  assert.equal(reads, 0);
  assert.deepEqual(select('').values, [10]);
  assert.ok(reads > 0);
});

test('daily details bucket sparse dates once per row and retain origin ordering across updates', () => {
  const index = new HistoryIndex(), dates = [day(-2), day(), day(-1)];
  const expected = [];
  let reads = 0;
  for (const host of ['https://z.example', 'https://a.example', 'https://a.example:8443']) {
    for (const date of dates) {
      if (host.endsWith('8443') && date === dates[1]) continue;
      index.update(host, date, {host, get date() { reads++; return date; },
        item:{ detail:{dbCompletedBytes: expected.length + 1} }});
      expected.push({host,date});
    }
  }
  expected.sort((a,b) => b.date.localeCompare(a.date) || a.host.localeCompare(b.host));
  const snapshot = index.select(dates, '', 'bytes');
  index.update(expected[0].host, expected[0].date);
  reads = 0;
  const rows = snapshot.rows;
  assert.equal(reads,expected.length);
  const keys = list => list.map(({host,date}) => ({host,date}));
  assert.deepEqual(keys(rows),expected);
  assert.deepEqual(keys(index.select(dates,'','bytes').rows),expected.slice(1));
});

test('daily pagination reuses sorted rows until the selection or records change', () => {
  const index = new HistoryIndex(), date = day();
  let reads = 0;
  for (let i = 0; i < 50; i++) {
    const host = 'site' + String(i).padStart(2, '0');
    index.update(host, date, { host, get date() { reads++; return date; },
      item: { detail: { dbCompletedBytes: i } } });
  }
  const select = (query = '') => index.select([date], query, 'bytes');
  const snapshot = select();
  reads = 0;
  const summary = index.select([date], '', 'bytes', false);
  const unsorted = summary.rows;
  assert.equal(reads, 0, 'coverage must not compare dates');
  assert.equal(unsorted.length, 50);
  assert.deepEqual(unsorted.map(r => r.host), snapshot.ranking.map(r => r.host));
  unsorted.pop();
  const rows = snapshot.rows;
  assert.equal(rows.length, 50);
  assert.equal(rows[0].host, 'site00');
  assert.ok(reads > 0);
  reads = 0;
  rows.reverse();
  assert.equal(select().rows.slice(25)[0].host, 'site25');
  assert.equal(reads, 0);
  assert.equal(select('site2').rows.length, 10);
  index.update('site25', date);
  assert.equal(select('site2').rows.length, 9);
  assert.equal(snapshot.rows[25].host, 'site25');
});

test('an updated day changes only its totals and ranking, including deletes and filter boundaries', () => {
  const index = new HistoryIndex();
  const dates = [day(-1), day()];
  const set = (host, date, bytes) => index.update(host, date, bytes == null ? undefined :
    { host, date, item: { calls: 4, failures: 1, detail: { dbCompletedBytes: bytes, localCompletedBytes: 1 } } });
  const select = (search = '') => index.select(dates, search, 'bytes');
  set('z', dates[0], 8);
  set('a', dates[1], 9);
  const snapshot = select();
  assert.equal(select().ranking, snapshot.ranking);
  set('z', dates[0], 18);
  const updated = select();
  assert.deepEqual(updated.values, [19, 10]);
  assert.equal(updated.bytes, 29);
  assert.equal(updated.calls, 8);
  assert.equal(updated.failures, 2);
  assert.equal(updated.ranking[0].host, 'z');
  assert.deepEqual(snapshot.rows.map(r => r.item.detail.dbCompletedBytes), [9, 8]);
  assert.equal(select('a').bytes, 10);
  set('z', dates[1], 30);
  set('a', day(-2), 99);
  assert.deepEqual(select('a').values, [0, 10]);
  set('a', dates[1]);
  assert.equal(select('a').calls, 0);
  assert.deepEqual(select().values, [19, 31]);
  assert.equal(index.select([dates[1]], '', 'bytes').bytes, 31);
});

test('adaptive decisions use only matched independent days and their own policy cycle', () => {
  const pair = (n, writes) => {
    let row;
    for (let i=0;i<n;i++) {
      row = include(row,monitor,{...normal,requests:20,writes:20},draftPolicy);
      row = include(row,{...pilot,lightSessions:1},{...normal,requests:writes,writes},draftPolicy);
    }
    return row;
  };
  const assess = rows => comparePolicy(rows,draftPolicy,'',false,true);
  for (const [writes,limit] of [[12,1000],[16,1000],[17,500],[19,500],[20,0],[21,0]]) {
    const rows = [pair(3,writes),pair(3,writes),pair(4,writes)];
    assert.equal(assess(rows).limit,limit);
    assert.equal(assess(rows).basis,limit===1000?'met':limit===500?'weak':'stop');
    assert.equal(assess(rows.slice(1)).basis,'sparse');
    assert.equal(compare(rows).matched,0);
    assert.equal(assess(rows.slice(1)).limit,1000);
    assert.equal(comparePolicy(rows,draftPolicy,'new',false,true).limit,1000);
    assert.equal(comparePolicy(rows,draftPolicy,'',true,true).limit,1000);
  }
  assert.equal(assess([pair(3,19),pair(3,19),pair(4,21)]).limit,500);
  assert.equal(assess([pair(8,20),pair(1,20),pair(1,20)]).limit,1000);
});

test('fixed samples never change adaptive coverage, including legacy mixed rows',()=>{
  let row;
  for(let i=0;i<4;i++){
    row=include(row,monitor,{...normal,requests:20,writes:20},draftPolicy);
    row=include(row,{...pilot,lightSessions:1},{...normal,requests:19,writes:19},draftPolicy);
  }
  const assess=r=>comparePolicy([r,r,r],draftPolicy,'',false,true);
  const expected=assess(row);
  assert.equal(expected.limit,500);
  assert.equal(expected.matched,12);
  assert.equal(expected.coverage,1);
  for(let i=0;i<9;i++)row=include(row,pilot,extra,draftPolicy);
  assert.deepEqual(assess(row),expected);
  assert.equal(compare([row,row,row]).outcomes[1].segments,27);
  const legacy={...row,groups:Object.fromEntries(Object.entries(row.groups).map(([k,v])=>[k.replace('/v/','/'),v]))};
  assert.equal(assess(legacy).matched,0);
});

test('automatic holdouts match 1:4 without pooling fixed or detailed sessions',()=>{
  const ctrl={...monitor,lightSessions:1};
  let row;
  for(let i=0;i<4;i++){
    row=include(row,ctrl,normal,draftPolicy);
    row=include(row,monitor,{...normal,requests:3,writes:3},draftPolicy);
    for(let j=0;j<4;j++)row=include(row,{...pilot,lightSessions:1},extra,draftPolicy);
  }
  const assessment=comparePolicy([row,row,row],draftPolicy,'',false,true);
  assert.equal(assessment.matched,12);
  assert.equal(assessment.coverage,1);
  assert.equal(assessment.result.monitor,.75);
  assert.equal(assessment.verdict,'effective');
  assert.equal(compare([row,row,row]).matched,0);
});

test('a short or sparse holdout cannot erase a stop or soften decision',()=>{
  for(const [n,limit] of [[15,0],[14,500]]){
    const rows=Array.from({length:3},()=>{
      let row;
      for(let i=0;i<4;i++){
        row=include(row,monitor,normal,draftPolicy);
        row=include(row,{...pilot,lightSessions:1},{...normal,writes:n,requests:n},draftPolicy);
      }
      return row;
    });
    for(const durationMs of [5000,20000]){
      rows[0]=include(rows[0],{...monitor,lightSessions:1,durationMs},normal,draftPolicy);
      const result=comparePolicy(rows,draftPolicy,'',false,true);
      assert.equal(result.limit,limit);
      assert.equal(result.matched,12);
      assert.equal(result.control,false);
    }
  }
});
test('assigned arm includes noninterventions, keeping the intervention series separate',()=>{
  let row;
  for(let i=0;i<4;i++){
    row=include(row,{...monitor,lightSessions:1},normal,draftPolicy);
    row=include(row,{...pilot,lightSessions:1},extra,draftPolicy);
    row=include(row,{...pilot,lightSessions:1,adjusted:0},normal,draftPolicy);
  }
  const group=Object.values(row.groups)[0];
  assert.equal(group.adaptive.sessions,4);
  assert.equal(group.assigned.sessions,8);
  const result=comparePolicy([row,row,row],draftPolicy,'',false,true);
  assert.equal(result.control,true);
  assert.equal(result.result.adjusted,.625);
});

test('uncertain results keep legacy ceilings but narrow benefit policies',()=>{
  for (const policy of [draftPolicy, {...draftPolicy, benefit:30, ceiling:900}]) {
    let row;
    for(let i=0;i<4;i++){
      row = include(row,monitor,normal,policy);
      row = include(row,{...pilot,lightSessions:1},{...extra,missing:1},policy);
    }
    const result = comparePolicy([row,row,row],policy,'',false,true);
    assert.equal(result.basis,'uncertain');
    assert.equal(result.limit,policy.benefit?500:1000);
  }
});
