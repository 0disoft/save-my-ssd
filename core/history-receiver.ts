// Each segment gets a fresh isolated-world receipt ID. MAIN never sees the consent token.
export default function listenSummary(origin: string, token: string, event: string, keys: readonly string[], identity: string | null) {
  if (location.origin !== origin || window !== top) return false;
  const api = globalThis as unknown as { browser?: typeof browser; chrome: typeof browser };
  const runtime = (api.browser ?? api.chrome).runtime;
  const live = new Map<number, { id: string; date: string; seq: number; ack: boolean; final?: boolean }>();
  function probe(message: unknown, _sender: unknown, reply: (ok: boolean) => void) {
    if (typeof message === 'string' && Array.from(live.values()).some(r => r.id === message)) reply(true);
  }
  // Firefox can tear down the sender tab before a pagehide message is
  // dispatched. Register in this isolated world as well and retain the
  // original sender on a port established while the document is live.
  function departing(e: BeforeUnloadEvent) {
    if (e.isTrusted) {
      try { port?.postMessage('departing'); } catch { /* Port already closed. */ }
    }
  }
  function leave() {
    runtime.onMessage.removeListener(probe);
    if (import.meta.env.BROWSER === 'firefox') window.removeEventListener('beforeunload', departing, true);
  }
  window.addEventListener('pagehide', leave, true);
  let port: ReturnType<typeof runtime.connect> | undefined;
  const pending = new Map<string, (ok?: boolean) => void>();
  let ended = false;
  if (import.meta.env.BROWSER === 'firefox') {
    try {
      port = runtime.connect({ name: 'summary-v1' });
      window.addEventListener('beforeunload', departing, true);
      port.onMessage.addListener(([id, ok]) => pending.get(id)?.(ok));
      port.onDisconnect.addListener(() => {
        port = undefined;
        for (const retry of pending.values()) retry();
      });
    } catch { port = undefined; }
  }
  let highest = -1;
  function receive(e: Event) {
    const payload = (e as CustomEvent).detail;
    if (typeof payload !== 'string' || payload.length > 1280) return;
    if (payload === 'X') {
      ended = true;
      if (!pending.size) port?.disconnect();
      leave();
      window.removeEventListener('pagehide', leave, true);
      window.removeEventListener(event, receive, true);
      return;
    }
    try {
      const final = payload.startsWith('F');
      if (!final && !payload.startsWith('C')) return;
      const { date, segment, sequence, inputs, writes, idle, requests, failed, targetBytes, missing, ...totals } = JSON.parse(payload.slice(1));
      if (typeof date !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(date) ||
          !Number.isSafeInteger(segment) || segment < 0 || !Number.isSafeInteger(sequence) || sequence < 1 ||
          Object.keys(totals).length !== keys.length || !keys.every(k => Number.isSafeInteger(totals[k]))) return;
      const extra = final ? { inputs, writes, idle, ...requests !== undefined && { requests, failed, targetBytes, missing } } : undefined;
      if (extra && !Object.values(extra).every(Number.isSafeInteger)) return;
      let receipt = live.get(segment);
      if (!receipt) {
        if (segment <= highest || live.size >= 32) return;
        highest = segment;
        receipt = { id: crypto.randomUUID(), date, seq: 0, ack: false };
        live.set(segment, receipt);
      }
      if (receipt.date !== date || sequence <= receipt.seq || receipt.final) return;
      receipt.final = final;
      receipt.seq = sequence;
      const current = receipt;
      const message = { type: 'summary-v1', identity, token, totals, id: current.id, date, final,
        acknowledged: current.ack, extra };
      function ack(ok: unknown) {
        if (ok === true) current.ack = true;
        if (final) live.delete(segment);
      }
      const send = () => runtime.sendMessage(message).then(ack);
      if (import.meta.env.BROWSER === 'firefox' && port) {
        const request = current.id + '/' + sequence;
        pending.set(request, ok => {
          pending.delete(request);
          if (ok === undefined) void send().catch(() => { if (final) live.delete(segment); });
          else ack(ok);
          if (ended && !pending.size) port?.disconnect();
        });
        try { port.postMessage({ ...message, request }); }
        catch { pending.get(request)?.(); }
      } else void send().catch(() => {
        if (final) void send().catch(() => live.delete(segment));
      });
    } catch { /* Invalid or closing document. */ }
  }
  runtime.onMessage.addListener(probe);
  window.addEventListener(event, receive, true);
  return true;
}
