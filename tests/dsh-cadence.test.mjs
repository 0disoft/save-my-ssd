import assert from "node:assert/strict";
import test from "node:test";
import { cadence, typeAtDeadlines } from "../benchmarks/dsh-cadence.mjs";
import { replay } from "../benchmarks/dsh-replay.mjs";

test("typing recovers the original deadlines after driver stalls without skipping a key", async () => {
  let now = 0;
  const sent = [];
  await typeAtDeadlines("abcd", cadence.normal, value => {
    sent.push([value, now]);
    now += value === "a" ? 180 : 20;
  }, () => now, async ms => { now += ms; });
  assert.deepEqual(sent, [["a",0],["b",180],["c",230],["d",345]]);
});

test("1 MiB replay separates two missed captures from timer and lifecycle writes", () => {
  const gaps = [241,217,216,215,211,229,225,208,216,221,216];
  const writes = events => events.filter(e => e[0] === "write").map(e => e[2]);
  assert.deepEqual(writes(replay(gaps)), ["cap", "idle"]);
  assert.deepEqual(writes(replay(gaps, [10,11])), ["cap","non-target","non-target"]);
  assert.deepEqual(writes(replay(gaps, [0,1], [4])), ["non-target","non-target","lifecycle","cap"]);
  assert.deepEqual(writes(replay(gaps, [0,1,2])), ["non-target","non-target","non-target","cap"]);
});

test("replay the 1 MiB alpha capture failure at fixed observed request times", () => {
  const gaps = [269,249,212,227,225,213,214,222,223,222,256];
  const writes = missed => replay(gaps, missed).filter(e => e[0] === "write").map(e => e[2]);
  assert.deepEqual(writes([0,4,7,10]), ["non-target","non-target","non-target","non-target","idle"]);
  assert.deepEqual(writes([]), ["cap","idle"]);
});
