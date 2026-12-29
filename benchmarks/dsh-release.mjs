import { matrix, validateMatrix } from "./dsh-matrix.mjs";
import assert from "node:assert/strict";
import { dshBuilds } from "../adapters/dsh-builds.ts";
import {
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  writeFileSync,
  renameSync,
  mkdtempSync,
  rmSync,
} from "node:fs";
import { join } from "node:path";
import { base, hash, pkg } from "../scripts/sources.mjs";

const sizes = [1024, 10240, 102400, 1048576];
const modes = ["normal", "rapid", "mixed"];
const cases = [
  "new",
  "send",
  "response",
  ...sizes.flatMap((n) => modes.map((m) => m + "-" + n)),
  "ime",
  "session-return",
  "quotation",
  "command",
  "attachment",
  "reference-restored",
];

export function compare(kind, control, active, digest) {
  const result = measurePair(kind, control, active, digest);
  if (kind === "firefox") result.toggle = active.toggle;
  requireSavings(kind, result);
  return result;
}
function requireSavings(kind, result) {
  assert.equal(result.checks, kind === "firefox" ? 15 : cases.length);
  if (kind === "firefox") checkToggle(result.toggle);
  assert.ok(Object.hasOwn(dshBuilds, result.version));
  checkEngine(kind, result.engine);
  assert.deepEqual(Object.keys(result.patterns).sort(), [...modes].sort());
  for (const mode of modes) {
    const { before, after, samples } = result.patterns[mode];
    assert.deepEqual(
      samples.map((s) => s.size),
      sizes,
    );
    for (const s of samples) {
      assert.ok(
        [s.before, s.after, s.writes].every(Number.isSafeInteger) &&
          s.writes > 0,
      );
      assert.ok(s.before >= 12 * s.size && s.after >= s.writes * s.size);
      if (s.size === 1024) assert.ok(s.writes === 12 && s.after === s.before);
      else assert.ok(s.writes < 12 && s.after < s.before);
    }
    for (const field of ["before", "after"]) {
      assert.ok(Number.isSafeInteger(result.patterns[mode][field]));
      assert.equal(
        result.patterns[mode][field],
        samples.slice(1).reduce((sum, s) => sum + s[field], 0),
      );
    }
    assert.ok(after * 4 <= before, kind + " " + mode + " reduction below 75%");
  }
}
function checkEngine(kind, engine) {
  assert.ok(Object.hasOwn(names, kind));
  assert.equal(typeof engine, "string");
  assert.match(engine, kind === "firefox" ? /^Firefox [0-9]+(?:[.][0-9]+)*$/ : /^[0-9]+(?:[.][0-9]+)*$/);
}
function checkToggle({ control, active, restored }) {
  assert.ok([control.bytes, active.bytes, active.writes].every(Number.isSafeInteger));
  assert.equal(control.writes, 12);
  assert.equal(restored.writes, 12);
  assert.ok(
    active.writes > 0 &&
      active.writes < 12 &&
      active.bytes > 0 &&
      active.bytes * 4 <= control.bytes,
  );
}
function measurePair(kind, control, active, digest) {
  assert.match(digest, /^[a-f0-9]{64}$/);
  assert.equal(control.archive, undefined);
  assert.equal(active.archive, digest);
  assert.ok(control.engine && control.engine === active.engine);
  for (const report of [control, active]) {
    assert.equal(report.kind, kind);
    assert.ok(Object.hasOwn(dshBuilds, report.version));
    assert.equal(report.version, control.version);
    assert.deepEqual(
      report.rows.map((r) => r.name),
      kind === "firefox"
        ? [...cases.slice(3, 16), "reload", "session-return"]
        : cases,
    );
    for (const row of report.rows) {
      assert.equal(row.storedMatch, true, row.name);
      if (!["quotation", "command", "reference-restored"].includes(row.name))
        assert.equal(row.editorMatch, true, row.name);
      assert.equal(row.failures, 0, row.name);
      if (row.name === "ime") assert.ok(row.compositions > 0);
      if (row.name === "quotation") assert.equal(row.quotes, 1);
      if (row.name === "command") assert.equal(row.command, true);
      if (row.name === "reference-restored") assert.equal(row.refs, 1);
    }
  }
  const patterns = {};
  for (const mode of modes) {
    let before = 0,
      after = 0;
    const samples = [];
    for (const size of sizes) {
      const name = mode + "-" + size;
      const [a, b] = [control, active].map((r) =>
        r.rows.find((x) => x.name === name),
      );
      for (const row of [a, b]) {
        assert.equal(row.inputs, 12, name);
        assert.equal(row.storedLength, size + 12, name);
        assert.ok(Number.isSafeInteger(row.writes) && row.writes > 0);
        assert.ok(
          Number.isSafeInteger(row.valueBytes) &&
            row.valueBytes >= size * row.writes,
        );
      }
      assert.equal(a.writes, 12, name);
      if (size === 1024) {
        assert.equal(b.writes, a.writes);
        assert.equal(b.valueBytes, a.valueBytes);
      } else {
        assert.ok(b.writes < a.writes && b.valueBytes < a.valueBytes, name);
        before += a.valueBytes;
        after += b.valueBytes;
      }
      samples.push({
        size,
        writes: b.writes,
        before: a.valueBytes,
        after: b.valueBytes,
      });
    }

    patterns[mode] = { before, after, samples };
  }
  return {
    engine: active.engine,
    version: active.version,
    checks: active.rows.length,
    patterns,
  };
}

const names = {
  web: base + "-chrome.zip",
  firefox: base + "-firefox.zip",
  desktop: "0disoft-dsh-save-my-ssd-" + pkg.version + ".tgz",
};
const target = join(".output", "dsh-release", base);
export function aggregate(kind, runs) {
  assert.equal(runs.length, 3);
  const first = runs[0];
  for (const run of runs) {
    assert.equal(run.engine, first.engine);
    assert.equal(run.version, first.version);
  }
  const median = {};
  for (const mode of modes) {
    const values = runs.map(
      (r) => 1 - r.patterns[mode].after / r.patterns[mode].before,
    );
    median[mode] = values.sort((a, b) => a - b)[1];
  }
  return {
    engine: first.engine,
    version: first.version,
    runs,
    median,
    ...(kind === "firefox" ? { unsigned: true } : {}),
  };
}
function filesForRun() {
  return Object.fromEntries(
    Object.entries(names).map(([kind, name]) => [
      kind,
      { name, sha256: hash(readFileSync(join(".output", name))) },
    ]),
  );
}
// The same three archives must accompany each result, including secondary OS runs.
export function candidateId(files) {
  assert.deepEqual(Object.keys(files).sort(), Object.keys(names).sort());
  return hash(["web", "firefox", "desktop"].map(kind => {
    assert.match(files[kind].sha256, /^[a-f0-9]{64}$/);
    return files[kind].sha256;
  }).join(":"));
}
function folder(files, platform, kind) {
  assert.ok(Object.hasOwn(names, kind));
  return join(target, "measurements", candidateId(files), platform, kind);
}
function recordPath(dir, kind, {version, engine}) {
  assert.ok(typeof version === "string" && Object.hasOwn(dshBuilds, version));
  checkEngine(kind, engine);
  return join(dir, version, engine + ".json");
}
export function validateResult(kind, result, candidate, version) {
  assert.equal(result.candidate, candidate);
  assert.equal(result.version, version);
  assert.equal(result.runs.length, 3);
  for (const pair of result.runs) {
    assert.equal(pair.candidate, candidate);
    requireSavings(kind, pair);
  }
  assert.deepEqual(result, {...aggregate(kind, result.runs), candidate});
}

export async function repeat(kind, run, files = filesForRun()) {
  mkdirSync(target, { recursive: true });
  rmSync(join(target, "report.json"), { force: true });
  rmSync(join(target, base + "-dsh.json"), { force: true });
  const dir = folder(files, process.platform, kind);
  mkdirSync(dir, { recursive:true });
  const pointer = join(dir, "current.json");
  const expected = process.env.SMS_TEST_DSH_VERSION;
  if (expected) {
    assert.ok(Object.hasOwn(dshBuilds, expected));
    writeFileSync(join(dir, expected + ".pending"), "");
  }
  // Invalidate the old success before the first process starts, even if it never reports an engine.
  let path = pointer;
  const log = {
    schema: 2,
    candidate: candidateId(files),
    platform: process.platform,
    version: pkg.version,
    files,
    kind,
    runs: [],
    status: "incomplete",
  };
  const save = () => writeFileSync(path, JSON.stringify(log, null, 2) + "\n");
  save();
  for (let i = 0; i < 3; i++) {
    console.log("DSH", process.platform, kind, i + 1);
    try {
      const digest = files[kind].sha256;
      let result;
      if (kind === "firefox") {
        const f = await run(kind, true);
        assert.equal(f.archive, digest);
        checkToggle(f);
        result = measurePair(
          kind,
          { ...f, archive: undefined, rows: f.before },
          { ...f, rows: f.after },
          digest,
        );
        result.toggle = {
          control: f.control,
          active: f.active,
          restored: f.restored,
        };
      } else
        result = measurePair(
          kind,
          await run(kind, false),
          await run(kind, true),
          digest,
        );
      if (expected) assert.equal(result.version, expected);
      assert.deepEqual(filesForRun(), files);
      if (!i) {
        const {version, engine} = result;
        path = recordPath(dir, kind, result);
        mkdirSync(join(dir, version), {recursive:true});
        if (existsSync(path)) renameSync(path, path + "." + Date.now() + ".previous");
        writeFileSync(pointer, JSON.stringify({version, engine}));
      } else {
        assert.equal(result.version, log.runs[0].version);
        assert.equal(result.engine, log.runs[0].engine);
      }
      log.runs.push({...result, candidate:log.candidate});
      save();
    } catch (e) {
      log.status = "failed";
      log.failedRound = i + 1;
      save();
      throw e;
    }
  }
  const result = aggregate(kind, log.runs);
  log.median = result.median;
  log.failedRounds = [];
  for (const [index, pair] of result.runs.entries()) {
    try {
      requireSavings(kind, pair);
    } catch {
      log.failedRounds.push(index + 1);
    }
  }
  log.status = log.failedRounds.length ? "failed" : "passed";
  save();
  for (const pair of result.runs) requireSavings(kind, pair);
  if (expected) rmSync(join(dir, expected + ".pending"));
  return result;
}
export async function verifyDsh(run) {
  mkdirSync(target, { recursive: true });
  rmSync(join(target, "report.json"), { force: true });
  rmSync(join(target, base + "-dsh.json"), { force: true });
  const files = filesForRun();
  for (const kind of Object.keys(names)) await repeat(kind, run, files);
  stageMeasured();
}
function measuredRecord(files, platform, kind, selected) {
  const dir = folder(files, platform, kind);
  const candidate = candidateId(files);
  const log = JSON.parse(readFileSync(recordPath(dir, kind, selected)));
  assert.equal(log.schema, 2);
  assert.equal(log.candidate, candidate);
  assert.equal(log.platform, platform);
  assert.equal(log.kind, kind);
  assert.equal(
    log.status,
    "passed",
    platform + " " + kind + " did not pass",
  );
  assert.equal(log.version, pkg.version);
  assert.deepEqual(log.files, files);
  assert.deepEqual(log.failedRounds, []);
  const result = {...selected, runs:log.runs, median:log.median, candidate,
    ...(kind === "firefox" ? {unsigned:true} : {})};
  validateResult(kind, result, candidate, selected.version);
  assert.ok(!existsSync(join(dir, selected.version + ".pending")), "unfinished DSH run");
  return result;
}

export const releaseBuilds = Object.freeze(matrix.required);

export function scanMeasurements(files, policy = matrix) {
  const { primary, required, targets } = validateMatrix(policy);
  const results = {}, missing = [];
  for (const version of [primary, ...required.filter(v => v !== primary)]) {
    results[version] = {};
    for (const [platform, kinds] of Object.entries(targets)) {
      const row = results[version][platform] = {};
      for (const kind of kinds) {
        const dir = folder(files, platform, kind);
        try {
          assert.ok(!existsSync(join(dir, version + ".pending")), "unfinished DSH run");
          const path = join(dir, version);
          const records = existsSync(path) ? readdirSync(path).filter(f => f.endsWith(".json")) : [];
          assert.equal(records.length, 1, records.length === 0
            ? "No DSH measurement for this candidate"
            : "ambiguous DSH engine: expected one report, found " + records.length);
          const engine = records[0].slice(0, -5);
          const pointer = JSON.parse(readFileSync(join(dir, "current.json")));
          assert.ok(!pointer.status && required.includes(pointer.version), "Invalid current DSH run");
          if (pointer.version === version) assert.equal(pointer.engine, engine, "DSH pointer mismatch");
          const baseline = results[primary][platform][kind];
          if (baseline) assert.equal(engine, baseline.engine, "DSH engine mismatch");
          row[kind] = measuredRecord(files, platform, kind, { version, engine });
        } catch (error) {
          missing.push({ version, platform, kind, reason: error.message.split("\n")[0] });
        }
      }
    }
  }
  const { [primary]: environments, ...others } = results;
  const companions = Object.values(others);
  const fields = companions.length === 1
    ? { schema: 2, companion: companions[0] }
    : { schema: 3, companions: others };
  return { missing, fields, environments };
}

export function stageMeasured(primary = process.platform) {
  const files = filesForRun(), candidate = candidateId(files), environments = {};
  let version;
  assert.ok(["linux", "win32"].includes(primary));
  rmSync(join(target, "report.json"), { force: true });
  rmSync(join(target, base + "-dsh.json"), { force: true });
  for (const platform of ["win32", "linux"]) {
    const results = {};
    for (const kind of Object.keys(names)) {
      const dir = folder(files, platform, kind);
      if (!existsSync(dir)) continue;
      const selected = JSON.parse(readFileSync(join(dir, "current.json")));
      assert.ok(!selected.status, platform + " " + kind + " did not finish");
      const result = measuredRecord(files, platform, kind, selected);
      version ??= selected.version;
      if (!releaseBuilds.includes(version) || !releaseBuilds.includes(selected.version))
        assert.equal(selected.version, version);
      results[kind] = result;
    }
    if (Object.keys(results).length) environments[platform] = results;
  }
  assert.ok(
    Object.keys(names).every((k) => environments[primary]?.[k]),
    "Missing primary measurements",
  );
  let fields = { schema: 2 };
  if (releaseBuilds.includes(version)) {
    const scan = scanMeasurements(files);
    assert.equal(scan.missing.length, 0, "Missing or ambiguous DSH measurements: " + JSON.stringify(scan.missing));
    fields = scan.fields;
    for (const [system, row] of Object.entries(scan.environments))
      Object.assign(environments[system], row);
    for (const row of Object.values(environments))
      for (const result of Object.values(row)) assert.equal(result.version, matrix.primary);
  } else {
    // Single-build historical fixtures remain readable, never publish them via the CLI.
    assert.ok(!import.meta.main && !process.env.SMS_TEST_DSH_VERSION, "Required DSH builds missing");
  }
  stageDsh({
    ...fields, candidate, version: pkg.version, platform: primary, files,
    results: environments[primary], environments,
  });
}
if (import.meta.main) {
  if (process.argv[2] === "--plan") {
    const files = filesForRun();
    const { missing } = scanMeasurements(files);
    console.log(JSON.stringify({ candidate: candidateId(files), missing }, null, 2));
    if (missing.length) process.exitCode = 1;
  } else stageMeasured();
}
function stageDsh(summary) {
  const report = join(target, "report.json");
  assert.equal(summary.version, pkg.version);
  for (const result of Object.values(summary.results))
    assert.equal(result.version, summary.results.web.version);
  const { files } = summary;
  const staging = mkdtempSync(join(target, "stage-"));
  try {
    for (const [kind, name] of Object.entries(names)) {
      const { sha256 } = files[kind];
      assert.equal(files[kind].name, name);
      assert.ok(summary.results[kind]?.engine);
      const data = readFileSync(join(".output", name));
      assert.equal(hash(data), sha256);
      writeFileSync(join(staging, name), data);
    }
    writeFileSync(
      join(staging, "report.json"),
      JSON.stringify(summary, null, 2) + "\n",
    );
    for (const name of [...Object.values(names), "report.json"])
      renameSync(join(staging, name), join(target, name));
  } finally {
    rmSync(staging, { recursive: true, force: true });
  }
  writeFileSync(join(target, base + "-dsh.json"), readFileSync(report));
  console.log("DSH release verification passed", report);
}
