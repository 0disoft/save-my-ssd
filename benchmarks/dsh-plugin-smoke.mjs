import { _electron } from "playwright";
import { host, desktopReady } from "./dsh-host.mjs";
import { execFileSync } from "node:child_process";
import { join, resolve } from "node:path";
import { readFileSync } from "node:fs";
import { hash, pkg } from "../scripts/sources.mjs";
import { dshBuilds } from "../adapters/dsh-builds.ts";
import assert from "node:assert/strict";
import { createPublicKey, verify } from "node:crypto";
import { archives } from "./dsh-artifacts.mjs";
const name = archives.desktop;
const dir = resolve(process.argv[2] ?? ".output");
const tgz = join(dir, name);
const digest = hash(readFileSync(tgz));
if (process.argv[2]) {
  const candidate = readFileSync(join(".output", "dsh-release", "save-my-ssd-" + pkg.version,
    "save-my-ssd-" + pkg.version + "-dsh.json"), "utf8");
  assert.deepEqual(JSON.parse(candidate).files.desktop, { name, sha256: digest },
    "Downloaded plugin differs from measured candidate");
  const lines = readFileSync(join(dir, "DSH-SHA256SUMS"), "utf8")
    .trimEnd()
    .split("\n");
  const sig = lines.pop();
  const raw = readFileSync("tools/desktop/selfupdate.go", "utf8").match(
    /const updateKey = "([^"]+)"/,
  )[1];
  const key = createPublicKey({
    format: "jwk",
    key: {
      kty: "OKP",
      crv: "Ed25519",
      x: Buffer.from(raw, "base64").toString("base64url"),
    },
  });
  assert.ok(
    verify(
      null,
      Buffer.from(lines.join("\n") + "\n"),
      key,
      Buffer.from(sig.match(/^# Ed25519 (.+)$/)[1], "base64"),
    ),
  );
  assert.equal(lines[0], "# Save My SSD DSH v" + pkg.version);
  assert.ok(lines.includes(digest + "  " + name));
}
const { exe, cli, env, root, profile, close } = host("desktop", {
  url: "http://127.0.0.1:1",
});
const command = (args) =>
  execFileSync(exe, [...cli, ...args], {
    env: { ...env, ELECTRON_RUN_AS_NODE: "1" },
    cwd: root,
    encoding: "utf8",
    timeout: 120000,
    windowsHide: true,
  });
let version;
async function launch(expected, phase) {
  const app = await _electron.launch({
    executablePath: exe,
    args: ["--user-data-dir=" + profile, "--lang=en-US"],
    cwd: root,
    env,
    timeout: 45000,
  });
  try {
    const page = await desktopReady(app);
    await page
      .getByText("Continue", { exact: true })
      .first()
      .click({ timeout: 3000 })
      .catch(() => {});
    const button = page.locator("[data-sms-dsh]");
    if (expected) await button.waitFor({ timeout: 15000 });
    else await page.waitForTimeout(3000);
    assert.equal(await button.count(), expected);
    assert.equal(
      await page.evaluate(
        (asset) =>
          Array.from(document.scripts).some(
            (s) => s.src === location.origin + asset,
          ),
        dshBuilds[version],
      ),
      true,
    );
    if (phase) {
      async function state(saved) {
        await page
          .locator("[data-sms-remember=" + (saved ? "saved" : "off") + "]")
          .waitFor({ timeout: 15000 });
        await page
          .locator("[data-sms-dsh=" + (saved ? "on" : "off") + "]")
          .waitFor({ timeout: 15000 });
      }
      const resume = phase === "restart";
      await state(resume);
      if (phase !== "revoked") {
        await page.locator("[data-sms-remember]").click();
        await state(!resume);
      }
    }
    console.log("desktop", version, "buttons", expected, phase ?? "absent");
  } finally {
    await app.close();
  }
}
try {
  version = command(["--version"]).trim();
  if (process.env.SMS_TEST_DSH_VERSION) assert.equal(version, process.env.SMS_TEST_DSH_VERSION);
  assert.ok(Object.hasOwn(dshBuilds, version));
  await launch(0);
  command(["plugin", "--profile", "desktop", "add", tgz]);
  await launch(1, "remember");
  await launch(1, "restart");
  await launch(1, "revoked");
  command([
    "plugin",
    "--profile",
    "desktop",
    "remove",
    "@0disoft/dsh-save-my-ssd",
  ]);
  await launch(0);
  assert.equal(hash(readFileSync(tgz)), digest);
  console.log("verified", digest);
} finally {
  await close();
}
