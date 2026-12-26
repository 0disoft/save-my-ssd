import assert from "node:assert/strict";
import { dshBuilds } from "../adapters/dsh-builds.ts";
import {
  mkdirSync,
  readFileSync,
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
      cases,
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
    assert.ok(after * 4 <= before, kind + " " + mode + " reduction below 75%");
    patterns[mode] = { before, after, samples };
  }
  return {
    engine: active.engine,
    version: active.version,
    checks: cases.length,
    patterns,
  };
}

const names = {
  web: base + "-chrome.zip",
  firefox: base + "-firefox.zip",
  desktop: "0disoft-dsh-save-my-ssd-" + pkg.version + ".tgz",
};
const target = join(".output", "dsh-release", base);
export async function verifyDsh(run) {
  mkdirSync(target, { recursive: true });
  rmSync(join(target, "report.json"), { force: true });
  const files = Object.fromEntries(
    Object.entries(names).map(([kind, name]) => [
      kind,
      { name, sha256: hash(readFileSync(join(".output", name))) },
    ]),
  );
  const summary = { version: pkg.version, files, results: {} };
  for (const kind of ["web", "desktop"]) {
    console.log("DSH baseline", kind);
    const control = await run(kind, false);
    console.log("DSH installed", kind);
    const active = await run(kind, true);
    summary.results[kind] = compare(kind, control, active, files[kind].sha256);
  }
  console.log("DSH Firefox on/off");
  const firefox = await run("firefox", true);
  assert.equal(firefox.archive, files.firefox.sha256);
  stageDsh(summary, firefox);
}

function stageDsh(summary, firefox) {
  const report = join(target, "report.json");
  assert.equal(summary.version, pkg.version);
  assert.ok(Object.hasOwn(dshBuilds, firefox.version));
  for (const kind of ["web", "desktop"])
    assert.equal(summary.results[kind].version, firefox.version);
  assert.equal(firefox.control.writes, 12);
  assert.equal(firefox.restored.writes, 12);
  assert.ok(
    firefox.active.writes > 0 &&
      firefox.active.writes < 12 &&
      firefox.active.bytes > 0 &&
      firefox.active.bytes * 4 <= firefox.control.bytes,
  );
  const { files } = summary;

  summary.results.firefox = { ...firefox, unsigned: true };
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
  console.log("DSH release verification passed", report);
}
