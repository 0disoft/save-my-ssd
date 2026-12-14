// Settings changes and consent revocation are barriers. Between barriers,
// unrelated documents and host summaries can proceed concurrently.
export function createDispatch(limit = 6) {
  type Job = () => Promise<unknown>;
  let barrier: Promise<unknown> = Promise.resolve();
  const lanes = new Map<string, Promise<unknown>>();
  const waiting: Array<() => void> = [];
  let active = 0;

  async function run(work: Job) {
    if (active < limit) active++;
    else await new Promise<void>(resolve => waiting.push(resolve));
    try { return await work(); }
    finally {
      const next = waiting.shift();
      if (next) next();
      else active--;
    }
  }

  function dispatch(work: Job, key?: string) {
    if (!key) {
      barrier = Promise.all([barrier, ...lanes.values()]).then(() => work()).catch(() => false);
      lanes.clear();
      return barrier;
    }
    const next = (lanes.get(key) ?? barrier).then(() => run(work)).catch(() => false);
    lanes.set(key, next);
    void next.then(() => { if (lanes.get(key) === next) lanes.delete(key); });
    return next;
  }
  return dispatch;
}
