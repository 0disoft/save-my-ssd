// Review harness only. No shipped adapter has proved both independent
// records and a dispensable periodic job. Never pass draft saves to optional().
export function reviewOwner(independent: boolean, flush: () => Promise<void>, now: () => number, eligible:()=>boolean=()=>true) {
  // A queued owner must still be in the same document and account scope.
  const href=location.href, entry=window.navigation?.currentEntry?.id;
  let last = now(), ran = -Infinity;
  let failed = false;
  let release: (() => void) | undefined;
  let waiting: AbortController | undefined;
  const events = new AbortController();
  const options = { capture: true, signal: events.signal };
  const active = () => location.href===href && window.navigation?.currentEntry?.id===entry && eligible() && !failed && !events.signal.aborted && !document.hidden && navigator.onLine;
  function relinquish() {
    waiting?.abort();
    waiting = undefined;
    const done = release;
    release = undefined;
    done?.();
  }
  function stop() {
    events.abort();
    relinquish();
  }
  function acquire() {
    if (!active()) return relinquish();
    if (waiting || release) return;
    const request = waiting = new AbortController();
    navigator.locks.request('save-my-ssd.review.owner', { signal: request.signal }, async () => {
      if (waiting !== request || !active()) return;
      waiting = undefined;
      ran = -Infinity;
      await new Promise<void>(resolve => { release = resolve; });
      // Keep the lock through completion of the prior owner's final write.
      try { await flush(); }
      catch {
        // A failed final write is not permission to transfer. Quarantine
        // the lock until explicit teardown, with no retry or polling.
        failed = true;
        relinquish();
        if (!events.signal.aborted) await new Promise<void>(resolve =>
          events.signal.addEventListener('abort',()=>resolve(),{once:true}));
      }
    }).catch(() => { if (!request.signal.aborted) stop(); });
  }
  if (independent && navigator.locks) {
    window.navigation?.addEventListener('currententrychange',stop,options);
    document.addEventListener('visibilitychange', acquire, options);
    window.addEventListener('input', event => { if (event.isTrusted) last = now(); }, options);
    document.addEventListener('freeze', stop, options);
    window.addEventListener('offline', stop, options);
    window.addEventListener('pagehide', stop, options);
    acquire();
  }
  return {
    stop,
    failed: () => failed,
    owns: () => !!release && active(),
    optional(job: () => void) {
      if (!release || !active()) return job();
      const at = now();
      if (at - last >= 30000 && at - ran < 30000) return;
      ran = at;
      job();
    },
  };
}
