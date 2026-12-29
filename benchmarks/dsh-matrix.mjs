import assert from "node:assert/strict";
import { parseArgs } from "node:util";
import policies from "../.github/firefox/dsh-matrix.json" with { type: "json" };
import { dshBuilds } from "../adapters/dsh-builds.ts";
import { pkg } from "../scripts/sources.mjs";
import { archiveKinds } from "./dsh-artifacts.mjs";

export function validateMatrix(policy) {
  const { supported, primary, required, targets } = policy;
  assert.deepEqual(supported, Object.keys(dshBuilds));
  assert.ok(required.includes(primary) && required.every(v => supported.includes(v)));
  assert.equal(new Set(required).size, required.length, "Duplicate DSH version");
  assert.deepEqual(Object.keys(targets).sort(), ["linux", "win32"]);
  for (const kinds of Object.values(targets)) {
    assert.ok(kinds.length && kinds.every(k => archiveKinds.includes(k)));
    assert.equal(new Set(kinds).size, kinds.length, "Duplicate DSH target");
  }
  return policy;
}

const numeric = version => version.split(".").map(Number);
function active({ since }) {
  const release = numeric(pkg.version);
  const delta = numeric(since).map((n, i) => n - release[i]);
  return (delta.find(n => n !== 0) ?? 0) <= 0;
}
export const matrix = validateMatrix(policies.findLast(active));

export function candidateOptions(args) {
  const { values, positionals } = parseArgs({
    args, allowPositionals: true, options: { version: {type:"string"}, asset: {type:"string"} },
  });
  const version = values.version ?? matrix.primary;
  assert.match(version, /^\d+\.\d+\.\d+(?:-[\w-]+(?:\.[\w-]+)*)?$/);
  const asset = values.asset ?? dshBuilds[version];
  assert.ok(asset && /^\/assets\/index-[\w-]+\.js$/.test(asset), "Expected --asset /assets/index-HASH.js");
  if (Object.hasOwn(dshBuilds, version)) assert.equal(asset, dshBuilds[version], "DSH asset mismatch");
  return { version, asset, requested: positionals };
}
