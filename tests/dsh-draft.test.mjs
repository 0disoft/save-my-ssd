import test from "node:test";
import assert from "node:assert/strict";
import { createDshDraft } from "../optimizers/dsh-draft.ts";

const key = "dsh.conversation.one";
const seed = "x".repeat(4096);
const state = (text, extra = {}) =>
  JSON.stringify({
    draft: { text, references: [], ...extra },
    view: null,
    viewRequest: null,
  });

function fixture(initial = state(seed)) {
  const db = new Map([[key, initial]]);
  const writes = [],
    jobs = [],
    errors = [];
  let now = 0;
  const io = {
    read: (k) => db.get(k) ?? null,
    write(k, v) {
      db.set(k, v);
      writes.push([k, v]);
    },
    now: () => now,
    schedule(fn, ms) {
      return jobs.push({ fn, ms });
    },
    cancel(id) {
      jobs[id - 1].cancelled = true;
    },
    onFailure: (reason) => errors.push(reason),
  };
  const engine = createDshDraft(io);
  engine.bind(key);
  function append(n, time) {
    now = time;
    engine.save(key, state(seed + "a".repeat(n)), true);
    return jobs.at(-1);
  }
  return { engine, db, io, writes, jobs, errors, append };
}

test("single supplementary inserts preserve the original deadline and exact snapshot", () => {
  const { engine, append, jobs, writes } = fixture();
  append(1, 0);
  append(2, 1980);
  const value = state(seed + "aa🚀");
  engine.save(key, value, true, "🚀");
  assert.equal(jobs.at(-1).ms, 20);
  assert.equal(writes.length, 0);
  jobs.at(-1).fn();
  assert.deepEqual(writes, [[key, value]]);
  for (const length of [4094, 4095]) {
    const base = seed.slice(0, length);
    const f = fixture(state(base));
    f.engine.save(key, state(base + "😀"), true, "😀");
    assert.equal(f.engine.short, length === 4094);
    assert.equal(f.engine.pending, length === 4095);
  }
});

test("DSH requires a trusted single scalar and identical prefix and suffix", () => {
  for (const [data, suffix = data, plain = true, prefix = seed] of [
    ["👨‍💻"], ["👍🏽"], ["🇰🇷"], ["❤️"], ["ab"], ["\ud800"], ["\udc00"], ["\ud800x"],
    ["😀", "🚀"], ["😀", "🚀😀"], ["😀", "😀", true, "z" + seed.slice(1)],
    ["😀", "😀", false], [undefined, "😀"], [null, "😀"],
  ]) {
    const { engine, writes } = fixture();
    const value = state(prefix + suffix);
    engine.save(key, value, plain, data);
    assert.equal(engine.pending, false);
    assert.deepEqual(writes, [[key, value]]);
  }
});

test("DSH adapts to normal, rapid and mixed input, bounds continuous delay and rejects expired callbacks", () => {
  const { append, writes, jobs, engine } = fixture();
  assert.equal(append(1, 0).ms, 600);
  assert.equal(append(2, 125).ms, 300);
  assert.equal(append(3, 150).ms, 600);
  assert.equal(append(4, 500).ms, 900);
  assert.equal(append(5, 1300).ms, 700);
  assert.equal(append(6, 1980).ms, 20);
  for (const job of jobs.slice(0, -1)) {
    assert.ok(job.cancelled);
    job.fn();
  }
  assert.equal(writes.length, 0);
  jobs.at(-1).fn();
  engine.flush();
  assert.deepEqual(writes, [[key, state(seed + "aaaaaa")]]);
});

test("DSH flushes old session once and never resurrects sent or removed drafts", () => {
  const { engine, append, writes, db } = fixture();
  const old = append(1, 0);
  engine.bind("dsh.conversation.two");
  old.fn();
  assert.deepEqual(writes, [[key, state(seed + "a")]]);
  engine.bind(key);
  const pending = append(2, 1);
  engine.save(key, state(""), false);
  pending.fn();
  assert.equal(db.get(key), state(""));
  db.set(key, state(seed));
  const removed = append(1, 2);
  engine.discard();
  db.delete(key);
  removed.fn();
  assert.equal(db.has(key), false);
});

test("DSH saves structured edits, composition, replacement, short text and unknown schemas immediately", () => {
  for (const [value, plain] of [
    [state(seed + "ab", { quotes: [{}] }), true],
    [state(seed + "ab", { references: [{}] }), true],
    [state(seed + "ab", { command: "goal" }), true],
    [state(seed + "ab", { other: null }), true],
    [state(seed + "ab").replace('"view":null', '"view":1'), true],
    [state(seed + "ab"), false],
    [state("a" + seed + "a"), true],
    [state(seed + "abc"), true],
    ["invalid", true],
  ]) {
    const { engine, append, writes } = fixture();
    const stale = append(1, 0);
    engine.save(key, value, plain);
    stale.fn();
    assert.deepEqual(writes, [[key, value]]);
  }
  const { engine, writes } = fixture(state(seed.slice(1)));
  engine.save(key, state(seed), true);
  assert.equal(writes.length, 1);
  assert.equal(engine.short, true);
  engine.save(key, state(seed + "x"), true);
  assert.equal(engine.short, false);
  assert.equal(engine.pending, true);
  engine.discard();
  assert.equal(engine.short, false);
});

test("DSH refuses to overwrite a changed baseline and disables merging after failure", () => {
  for (const reason of ["conflict", "storage"]) {
    const { engine, append, io, db, writes, errors } = fixture();
    const job = append(1, 0);
    const native = io.write;
    if (reason === "conflict") {
      db.set(key, "external");
      job.fn();
    } else {
      io.write = () => {
        throw Error("quota");
      };
      assert.throws(job.fn, /quota/);
      io.write = native;
    }
    assert.deepEqual(errors, [reason]);
    assert.equal(engine.pending, false);
    assert.equal(engine.disabled, true);
    assert.equal(writes.length, 0);
    db.set(key, state(seed));
    append(1, 1);
    assert.deepEqual(writes, [[key, state(seed + "a")]]);
  }
});

test("DSH keeps the final full snapshot and reduces large-draft payloads for each cadence", () => {
  for (const gaps of [
    [115],
    [15],
    [20, 40, 340, 85, 450, 15, 180, 60, 620, 30, 120],
  ]) {
    const { append, writes, db } = fixture();
    let now = 0,
      due = 0,
      job,
      bytes = 0;
    for (let i = 1; i <= 12; i++) {
      if (i > 1) now += gaps[(i - 2) % gaps.length];
      if (job && now >= due) job.fn();
      job = append(i, now);
      due = now + job.ms;
      bytes += Buffer.byteLength(state(seed + "a".repeat(i)));
    }
    job.fn();
    assert.equal(db.get(key), state(seed + "a".repeat(12)));
    assert.ok(
      writes.reduce((n, [, raw]) => n + Buffer.byteLength(raw), 0) <= bytes / 4,
    );
  }
});

test("large DSH drafts bridge irregular pauses without extending the two-second limit", () => {
  const large = "x".repeat(262143);
  const { engine, jobs, writes, io } = fixture(state(large));
  let now = 0;
  io.now = () => now;
  for (const [i, time] of [0, 700, 1450, 1950].entries()) {
    now = time;
    engine.save(key, state(large + "a".repeat(i + 1)), true);
  }
  assert.deepEqual(
    jobs.map((job) => job.ms),
    [900, 900, 550, 50],
  );
  for (const job of jobs) job.fn();
  assert.deepEqual(writes, [[key, state(large + "aaaa")]]);
});

test("a stale storage notification preserves the batch, a changed baseline cancels immediately", () => {
  const { db, engine, append, writes, errors } = fixture();
  const queued = append(1, 0);
  engine.check();
  assert.equal(engine.pending, true);
  assert.equal(writes.length, 0);
  db.delete(key);
  engine.check();
  assert.equal(queued.cancelled, true);
  assert.equal(engine.pending, false);
  assert.equal(engine.disabled, true);
  queued.fn();
  engine.flush();
  assert.deepEqual(errors, ["conflict"]);
  assert.deepEqual(writes, []);
  assert.equal(db.has(key), false);
});

test("a trusted key cannot defer a different single-character append", () => {
  const { engine, writes } = fixture();
  engine.save(key, state(seed + "b"), true, "a");
  assert.equal(engine.pending, false);
  assert.equal(writes.length, 1);
  engine.save(key, state(seed + "bc"), true, "c");
  assert.equal(engine.pending, true);
});
