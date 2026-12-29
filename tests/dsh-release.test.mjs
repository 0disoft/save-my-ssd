import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { candidateOptions, matrix, validateMatrix } from "../benchmarks/dsh-matrix.mjs";
import { compare } from "../benchmarks/dsh-release.mjs";

test("candidate review isolates new assets and keeps known version pins", () => {
  assert.equal(candidateOptions([]).version, matrix.primary);
  const version = "0.5.0-test.1", asset = "/assets/index-mock.js";
  assert.deepEqual(candidateOptions(["web", "--version", version, "--asset", asset]),
    { version, asset, requested: ["web"] });
  assert.throws(() => candidateOptions(["--version", version]), /asset/);
  assert.throws(() => candidateOptions(["--asset", asset]), /mismatch/);
  assert.throws(() => candidateOptions(["--version", version, "--asset", "../index.js"]));
  assert.throws(() => validateMatrix({...matrix, required: [...matrix.required, matrix.primary]}));
  assert.throws(() => validateMatrix({...matrix, required: [...matrix.required, version]}));
});

const digest = "a".repeat(64);
function sample(installed) {
  const rows = [];
  function add(name, fields = {}) {
    rows.push({
      name,
      storedMatch: true,
      editorMatch: true,
      failures: 0,
      ...fields,
    });
  }
  for (const name of ["new", "send", "response"]) add(name);
  for (const size of [1024, 10240, 102400, 1048576]) {
    for (const mode of ["normal", "rapid", "mixed"]) {
      const writes = installed && size > 1024 ? 3 : 12;
      add(mode + "-" + size, {
        inputs: 12,
        storedLength: size + 12,
        writes,
        valueBytes: writes * (size + 80),
      });
    }
  }
  add("ime", { compositions: 8 });
  add("session-return");
  add("quotation", { quotes: 1 });
  add("command", { command: true });
  add("attachment");
  add("reference-restored", { refs: 1 });
  return {
    kind: "web",
    version: "0.3.0-rc.4",
    engine: "160",
    archive: installed ? digest : undefined,
    rows,
  };
}
const check = (a, b) => compare("web", a, b, digest);
test("DSH release checks each cadence independently at the 75 percent boundary", () => {
  const summary = check(sample(false), sample(true));
  assert.equal(summary.checks, 21);
  assert.equal(summary.patterns.mixed.before, 4 * summary.patterns.mixed.after);
  const b = sample(true);
  b.rows.find((r) => r.name === "mixed-1048576").valueBytes++;
  b.rows.find((r) => r.name === "normal-1048576").valueBytes--;
  assert.throws(() => check(sample(false), b), /mixed reduction/);
});
test("DSH release rejects mismatches, missing evidence, changed builds and altered short drafts", () => {
  for (const change of [
    (r) => r.rows.pop(),
    (r) => (r.rows[2].storedMatch = false),
    (r) => (r.rows[1].editorMatch = false),
    (r) => r.rows[5].failures++,
    (r) => r.rows[3].writes--,
    (r) => r.rows[6].inputs--,
    (r) => (r.rows.at(-1).refs = 0),
    (r) => (r.engine = "159"),
    (r) => (r.kind = "desktop"),
    (r) => (r.version = "other"),
    (r) => (r.archive = "b".repeat(64)),
  ]) {
    const b = sample(true);
    change(b);
    assert.throws(() => check(sample(false), b));
  }
  assert.throws(() => check(sample(true), sample(true)));
});
import {
  repeat,
  scanMeasurements,
  stageMeasured,
  verifyDsh,
  validateResult,
} from "../benchmarks/dsh-release.mjs";
import { base, pkg, hash } from "../scripts/sources.mjs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";

test("only a complete run stages all three measured archives and a success report", async () => {
  const cwd = process.cwd(),
    root = mkdtempSync(join(tmpdir(), "sms-release-test-"));
  try {
    process.chdir(root);
    mkdirSync(".output");
    const files = {
      web: base + "-chrome.zip",
      desktop: "0disoft-dsh-save-my-ssd-" + pkg.version + ".tgz",
      firefox: base + "-firefox.zip",
    };
    for (const [kind, name] of Object.entries(files))
      writeFileSync(join(".output", name), kind);
    const report = join(".output", "dsh-release", base, "report.json");
    const run = async (kind, on) => {
      const archive = on ? hash(kind) : undefined;
      return kind === "firefox"
        ? {
            version: "0.3.0-rc.4",
            engine: "Firefox 162",
            kind,
            ...Object.fromEntries(
              ["before", "after"].map((key, index) => {
                const rows = sample(index === 1).rows;
                return [
                  key,
                  [
                    ...rows.slice(3, 16),
                    { ...rows[0], name: "reload" },
                    rows[16],
                  ],
                ];
              }),
            ),
            archive,
            control: { writes: 12, bytes: 1200 },
            active: { writes: 2, bytes: 200 },
            restored: { writes: 12, bytes: 1200 },
          }
        : { ...sample(on), kind, archive };
    };
    await verifyDsh(run);
    const data = JSON.parse(readFileSync(report));
    for (const [kind, name] of Object.entries(files)) {
      assert.equal(
        hash(readFileSync(join(".output", "dsh-release", base, name))),
        data.files[kind].sha256,
      );
    }
    assert.equal(data.results.firefox.unsigned, true);
    for (const target of Object.values(data.results)) {
      assert.equal(target.runs.length, 3);
      assert.equal(target.median.mixed, 0.75);
    }
    stageMeasured();
    // A legacy flat file can neither qualify a missing measurement nor be overwritten.
    const legacy = join(".output", "dsh-release", base, process.platform + "-web.json");
    writeFileSync(legacy, "old");
    const record = join(
      ".output",
      "dsh-release",
      base,
      "measurements", data.candidate, process.platform, "web", "0.3.0-rc.4", "160.json",
    );
    const clean = JSON.parse(readFileSync(record));
    for (const change of [
      (r) => r.candidate = "f".repeat(64),
      (r) => delete r.runs[1].patterns.mixed,
      (r) => (r.median.normal = 1),
      (r) => r.runs[0].patterns.rapid.samples[0].writes--,
      (r) => r.runs[2].patterns.normal.before++,
    ]) {
      const tampered = structuredClone(clean);
      change(tampered);
      writeFileSync(record, JSON.stringify(tampered));
      assert.throws(() => stageMeasured());
      assert.equal(existsSync(report), false);
    }
    writeFileSync(record, JSON.stringify(clean));
    // A second OS cannot mix a different DSH build or turn a failed trial
    // into an unverified one by leaving a stale successful pointer.
    const dir = join(".output","dsh-release",base,"measurements",data.candidate,
      process.platform === "linux" ? "win32" : "linux","web");
    mkdirSync(join(dir,"0.4.0-alpha.1"),{recursive:true});
    writeFileSync(join(dir,"current.json"), JSON.stringify({version:"0.4.0-alpha.1",engine:"160"}));
    assert.throws(() => stageMeasured(), /ENOENT/);
    const alternate = structuredClone(clean);
    alternate.platform = process.platform === "linux" ? "win32" : "linux";
    for (const row of alternate.runs) row.version = "0.4.0-alpha.1";
    const secondary = join(dir,"0.4.0-alpha.1","160.json");
    writeFileSync(secondary,JSON.stringify(alternate));
    assert.throws(() => stageMeasured(), {code:"ERR_ASSERTION"});
    alternate.status = "failed";
    writeFileSync(secondary,JSON.stringify(alternate));
    assert.throws(() => stageMeasured(), /did not pass/);
    rmSync(dir,{recursive:true});
    let round = 0;
    await assert.rejects(
      repeat("web", async (kind, on) => {
        const row = await run(kind, on);
        if (on && ++round === 2)
          row.rows.find((x) => x.name === "rapid-1048576").valueBytes++;
        return row;
      }),
      /rapid reduction/,
    );
    const failed = JSON.parse(readFileSync(record));
    assert.equal(readFileSync(legacy,"utf8"), "old");
    assert.equal(failed.median.rapid, 0.75);
    assert.deepEqual(failed.failedRounds, [2]);
    assert.throws(() => stageMeasured(), /did not pass/);
    assert.equal(existsSync(report), false);
    await assert.rejects(
      verifyDsh(async (kind, on) => {
        const row = await run(kind, on);
        if (kind === "firefox") row.version = "0.4.0-alpha.1";
        return row;
      }),
      { code: "ERR_ASSERTION" },
    );
    assert.equal(existsSync(report), false);
    // The two supported 0.4 builds use the same artifacts, never pooled samples.
    const rootDir = join(".output", "dsh-release", base, "measurements", data.candidate);
    for (const platform of ["win32", "linux"]) {
      for (const kind of Object.keys(files)) {
        if (platform === "linux" && kind === "desktop") {
          rmSync(join(rootDir, platform, kind), { recursive: true, force: true });
          continue;
        }
        const current = join(rootDir, platform, kind);
        for (const version of ["0.3.0-rc.4", "0.4.0-alpha.1", "0.4.0-rc.1"]) {
          const { engine, runs, median } = structuredClone(data.results[kind]);
          for (const pair of runs) pair.version = version;
          mkdirSync(join(current, version), { recursive: true });
          writeFileSync(join(current, version, engine + ".json"), JSON.stringify({
            ...clean, platform, kind, runs, median,
          }));
          writeFileSync(join(current, "current.json"), JSON.stringify({ version, engine }));
        }
      }
    }
    stageMeasured("win32");
    const both = JSON.parse(readFileSync(report));
    assert.equal(both.environments.linux.web.version, "0.4.0-rc.1");
    assert.equal(both.companion.win32.firefox.version, "0.4.0-alpha.1");
    // Promote a compatibility-only build in the fixture, without changing the release policy.
    const third = "0.3.0-rc.4";
    const scan = () => scanMeasurements(data.files, { ...matrix, required: [...matrix.required, third] });
    const complete = scan();
    assert.deepEqual(complete.missing, []);
    assert.equal(complete.fields.schema, 3);
    assert.deepEqual(complete.environments, both.environments);
    assert.deepEqual(complete.fields.companions["0.4.0-alpha.1"], both.companion);
    assert.equal(complete.fields.companions[third].linux.web.version, third);
    const path = join(rootDir, "linux", "web", third);
    const original = readFileSync(join(path, "160.json"));
    writeFileSync(join(path, "161.json"), original);
    assert.match(scan().missing[0].reason, /ambiguous/);
    assert.match(scan().missing[0].reason, /found 2/);
    rmSync(join(path, "160.json"));
    assert.match(scan().missing[0].reason, /engine mismatch/);
    rmSync(join(path, "161.json"));
    assert.match(scan().missing[0].reason, /No DSH measurement for this candidate/);
    assert.deepEqual(scan().missing.map(({ version, platform, kind }) => [version, platform, kind]),
      [[third, "linux", "web"]]);
    writeFileSync(join(path, "160.json"), JSON.stringify({ ...JSON.parse(original), candidate: "b".repeat(64) }));
    assert.equal(scan().missing[0].version, third);
    writeFileSync(join(path, "160.json"), original);
    const duplicate = join(rootDir, "linux", "web", matrix.primary, "161.json");
    writeFileSync(duplicate, original);
    assert.throws(() => stageMeasured("win32"), /ambiguous/);
    rmSync(duplicate);
    const alpha = join(rootDir, "linux", "web", "0.4.0-alpha.1");
    writeFileSync(join(alpha, "..", "current.json"), JSON.stringify({
      version: "0.4.0-alpha.1", engine: "160",
    }));
    stageMeasured("win32");
    assert.deepEqual(JSON.parse(readFileSync(report)), both);
    writeFileSync(join(alpha, "..", "current.json"), JSON.stringify({
      version: "0.4.0-rc.1", engine: "160",
    }));
    writeFileSync(alpha + ".pending", "");
    assert.throws(() => stageMeasured("win32"), /unfinished/);
    rmSync(alpha + ".pending");
    rmSync(join(alpha, "160.json"));
    assert.throws(() => stageMeasured("win32"), /Missing or ambiguous/);
    assert.equal(existsSync(report), false);
    await assert.rejects(
      verifyDsh(async (kind, on) => {
        if (kind === "firefox")
          writeFileSync(join(".output", files.desktop), "changed");
        return run(kind, on);
      }),
      { code: "ERR_ASSERTION" },
    );
    assert.equal(existsSync(report), false);
  } finally {
    process.chdir(cwd);
    rmSync(root, { recursive: true, force: true });
  }
});

test("alpha runs need matched baseline and installed versions", () => {
  const control = sample(false),
    active = sample(true);
  active.version = "0.4.0-alpha.1";
  assert.throws(() => check(control, active));
  control.version = active.version;
  assert.equal(check(control, active).version, control.version);
  active.version = control.version = "0.4.0-alpha.2";
  assert.throws(() => check(control, active));
});

test("matrix never accepts a trial engine as a measured package", () => {
  for (const args of [
    ["--matrix", "web", "--trial"],
    ["--installed", "--matrix", "desktop"],
    ["--matrix", "web", "desktop"],
  ]) {
    const proc = spawnSync(process.execPath, ["benchmarks/dsh.mjs", ...args], {
      encoding: "utf8",
      timeout: 15000,
    });
    assert.equal(proc.status, 1);
    assert.match(proc.stderr, /Use --matrix/);
  }
});

test("release runs require an explicit current build before touching evidence", () => {
  for (const args of [["--matrix", "web"], ["--release"]]) {
    for (const version of ["", "0.3.0-rc.4"]) {
      const proc = spawnSync(process.execPath, ["benchmarks/dsh.mjs", ...args], {
        env: {...process.env, SMS_TEST_DSH_VERSION:version}, encoding:"utf8", timeout:15000,
      });
      assert.equal(proc.status, 1);
      assert.match(proc.stderr, /Set SMS_TEST_DSH_VERSION/);
    }
  }
});

test("JS release checks the shared DSH boundary cases independently", () => {
  const {candidate, version, engine, pattern, cases} = JSON.parse(
    readFileSync(new URL("../.github/firefox/dsh-contract.json", import.meta.url)));
  const modes = ["normal", "rapid", "mixed"];
  for (const [name, allowed, edits] of cases) {
    const result = {candidate, version, engine,
      median: Object.fromEntries(modes.map(mode => [mode, .75])),
      runs: Array.from({length:3}, () => ({candidate, version, engine, checks:21,
        patterns: Object.fromEntries(modes.map(mode => [mode, structuredClone(pattern)]))}))};
    for (const [path, value] of Object.entries(edits)) {
      const keys = path.split("."), last = keys.pop();
      const owner = keys.reduce((target, key) => target[key], result);
      if (value === null) owner.splice(Number(last), 1);
      else owner[last] = value;
    }
    const check = () => validateResult("web", result, candidate, version);
    if (allowed) assert.doesNotThrow(check, name);
    else assert.throws(check, name);
  }
});
