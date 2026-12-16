// Anonymous paired counts only. The review digest covers the entire array.
const count = n => Number.isSafeInteger(n) && n >= 0;
export function paired(row) {
  const pairs = row?.pairs;
  if (!Array.isArray(pairs) || pairs.length < 5 || pairs.length > 1000) return false;
  let before=0, after=0, wins=0, cpu=0, written=0;
  const ids = new Set();
  for (const pair of pairs) {
    if (!pair || !count(pair.id) || ids.has(pair.id)) return false;
    ids.add(pair.id);
    const {control:a,active:b}=pair;
    for (const sample of [a,b]) {
      if (!sample || !['inputs','commits','failures','cpuMs','processBytes','mismatches'].every(k=>count(sample[k])) ||
        !sample.inputs || !sample.commits || !sample.processBytes || sample.mismatches || sample.failures) return false;
    }
    if (a.inputs!==b.inputs || !count(b.adjusted) || !b.adjusted || b.adjusted>b.inputs) return false;
    before+=a.commits;
    after+=b.commits;
    if (b.commits*5<=a.commits*4) wins++;
    cpu+=b.cpuMs-a.cpuMs;
    written+=b.processBytes-a.processBytes;
  }
  return before===row.before && after===row.after && row.failureDelta===0 &&
    wins*5>=pairs.length*4 && cpu<=0 && written<0;
}
export function gaps(binding) {
  const live=binding.signatures.filter(s=>!s.assetBase?.includes('/test-fixture/'));
  const out=[];
  if (!live.length) out.push('no-live-build');
  if (live.length!==binding.signatures.length) out.push('fixture-signature');
  const rows=binding.review?.builds;
  if (!Array.isArray(rows) || !rows.length) out.push('no-account-trials');
  else if (!rows.every(paired)) out.push('paired-cost');
  return out;
}
