import assert from "node:assert/strict";
import { createDshDraft } from "../optimizers/dsh-draft.ts";

// Replay only numeric timings, never a recorded draft or conversation key.
export function replay(gaps, missed = [], boundaries = []) {
  assert.equal(gaps.length, 11);
  assert.ok(gaps.every(n => Number.isFinite(n) && n >= 0));
  const key = "dsh.conversation.replay";
  const state = text => JSON.stringify({draft: {text, references: []}, view: null, viewRequest: null});
  let text = "x".repeat(1048576), stored = state(text), now = 0, job, reason;
  const timeline = [];
  const engine = createDshDraft({
    read: () => stored,
    write: (_, value) => { stored = value; timeline.push(["write", now, reason]); },
    now: () => now,
    schedule(fn, ms, why) {
      job = {fn, due: now + ms, why};
      timeline.push(["arm", now, job.due, why]);
      return 1;
    },
    cancel: () => { job = undefined; },
    onFailure: why => assert.fail(why),
  });
  engine.bind(key);
  function advance(at) {
    if (job && job.due <= at) {
      now = job.due;
      reason = job.why;
      timeline.push(["fire", now, reason]);
      job.fn();
    }
    now = at;
  }
  for (let i = 0; i < 12; i++) {
    advance(now + (i ? gaps[i - 1] : 0));
    timeline.push(["input", now]);
    text += "a";
    reason = "non-target";
    engine.save(key, state(text), !missed.includes(i));
    if (boundaries.includes(i)) {
      reason = "lifecycle";
      engine.flush();
    }
  }
  advance(now + 2000);
  assert.equal(stored, state(text));
  return timeline;
}

if (import.meta.main) {
  const [, , gaps, missed = "[]", boundaries = "[]"] = process.argv;
  console.log(JSON.stringify(replay(JSON.parse(gaps), JSON.parse(missed), JSON.parse(boundaries))));
}
