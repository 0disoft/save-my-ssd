type DraftIO = {
  read: (key: string) => string | null;
  write: (key: string, value: string) => void;
  now: () => number;
  schedule: (callback: () => void, ms: number, reason: "cap" | "idle") => number;
  cancel: (timer: number) => void;
  onFailure: (reason: "conflict" | "storage", error?: unknown) => void;
};

export const isDshConversation = (key: string) => /^dsh\.conversation\..+$/.test(key);

// One instance per bound conversation. Only the host can attest to a plain input.
export function createDshDraft(io: DraftIO) {
  let key = "";
  let base: string | null = null;
  let previous: string | null = null;
  let pending: string | null = null;
  let timer: number | undefined;
  let generation = 0;
  let first = 0;
  let last: number | undefined;
  let disabled = false;
  let mixed = false;
  let short = false;

  function plain(raw: string | null): string | null {
    if (!raw) return null;
    try {
      const state = JSON.parse(raw);
      const draft = state?.draft;
      if (
        state?.view !== null ||
        state.viewRequest !== null ||
        Object.keys(state).length !== 3 ||
        typeof draft?.text !== "string" ||
        !Array.isArray(draft.references) ||
        draft.references.length ||
        Object.keys(draft).length !== 2
      )
        return null;
      return draft.text;
    } catch {
      return null;
    }
  }

  function discard() {
    generation++;
    if (timer !== undefined) io.cancel(timer);
    timer = undefined;
    pending = previous = base = null;
    last = undefined;
    mixed = short = false;
  }

  // A storage event may have been queued before this batch started.
  // Compare with the current value, not the event's stale newValue.
  function check(commit = false) {
    const value = pending;
    if (value === null) return;
    try {
      if (io.read(key) !== base) {
        discard();
        disabled = true;
        io.onFailure("conflict");
      } else if (commit) {
        discard();
        io.write(key, value);
      }
    } catch (error) {
      discard();
      disabled = true;
      io.onFailure("storage", error);
      throw error;
    }
  }

  function flush() {
    check(true);
  }

  function bind(next: string) {
    if (!isDshConversation(next))
      throw Error("Invalid DSH conversation");
    if (next === key) return;
    flush();
    key = next;
  }

  function single(value: string | null): value is string {
    return value !== null && value.length <= 2 && /^[^\uD800-\uDFFF]$/u.test(value);
  }

  function save(target: string, value: string, plainInput: boolean, inserted?: string | null) {
    if (!key || target !== key || disabled) {
      if (target !== key) flush();
      return io.write(target, value);
    }
    const text = plainInput ? plain(value) : null;
    short = false;
    if (text !== null && text.length > 4096) {
      if (pending === null) {
        try {
          base = io.read(key);
          previous = plain(base);
        } catch (error) {
          disabled = true;
          io.onFailure("storage", error);
          return io.write(target, value);
        }
      }
      // Legacy replay has no event data and may only infer a single UTF-16 unit.
      const suffix = inserted === undefined ? text.slice(-1) : inserted;
      if (
        previous !== null &&
        single(suffix) &&
        text.length === previous.length + suffix.length &&
        text.endsWith(suffix) &&
        text.startsWith(previous)
      ) {
        const now = io.now();
        if (pending === null) first = now;
        const gap = last === undefined ? 0 : now - last;
        mixed ||= gap >= 240;
        const delay =
          mixed || text.length >= 262144 ? 900 : gap < 90 ? 600 : 300;
        last = now;
        previous = text;
        pending = value;
        const ticket = ++generation;
        if (timer !== undefined) io.cancel(timer);
        const remaining = Math.max(0, first + 2000 - now);
        timer = io.schedule(
          () => {
            if (ticket === generation) flush();
          },
          Math.min(delay, remaining),
          remaining <= delay ? "cap" : "idle",
        );
        return;
      }
    }
    // A complete new snapshot supersedes any queued edit, including on send.
    discard();
    short = text !== null && text.length <= 4096;
    try {
      io.write(target, value);
    } catch (error) {
      disabled = true;
      io.onFailure("storage", error);
      throw error;
    }
  }

  return {
    single,
    bind,
    check,
    save,
    flush,
    discard,
    get short() {
      return short;
    },
    get pending() {
      return pending !== null;
    },
    get disabled() {
      return disabled;
    },
  };
}
