// Exercise an unapproved app in an isolated build. Never feed these artifacts to stage:dsh.
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { sources } from "../scripts/sources.mjs";
import { dshBuilds } from "../adapters/dsh-builds.ts";
import { candidateOptions } from "./dsh-matrix.mjs";

const { version, asset, requested } = candidateOptions(process.argv.slice(2));
const actions = {
  web: ["benchmarks/dsh.mjs", "web"],
  desktop: ["benchmarks/dsh.mjs", "desktop"],
  "installed-web": ["benchmarks/dsh.mjs", "--installed", "web"],
  "installed-desktop": ["benchmarks/dsh.mjs", "--installed", "desktop"],
  smoke: ["benchmarks/dsh-plugin-smoke.mjs"],
  resume: ["benchmarks/dsh.mjs", "--resume"],
};

if (requested.some(key => !Object.hasOwn(actions, key))) throw Error("Unknown DSH check");
const root = resolve(".output");
mkdirSync(root, {recursive:true});
const cwd = mkdtempSync(join(root, "dsh-candidate-"));
function run(...args) {
  execFileSync(process.execPath, args, {
    cwd, windowsHide:true, stdio:"inherit",
    env:{...process.env, SMS_TEST_DSH_VERSION:version},
  });
}
try {
  for (const [name, bytes] of sources()) {
    const file = join(cwd, name);
    mkdirSync(dirname(file), {recursive:true});
    writeFileSync(file, bytes);
  }
  writeFileSync(join(cwd,"adapters/dsh-builds.ts"),
    "export const dshBuilds = " + JSON.stringify({...dshBuilds, [version]:asset}) + " as const;");
  const npm = process.env.npm_execpath;
  run(npm, "run", "build");
  run(npm, "run", "build:dsh");
  const failed = [];
  for (const key of requested.length ? requested : Object.keys(actions)) {
    try { run(...actions[key]); }
    catch { failed.push(key); }
  }
  if (failed.length) throw Error("Failed DSH checks: " + failed.join(", "));
} finally {
  rmSync(cwd,{recursive:true,force:true,maxRetries:6});
}
