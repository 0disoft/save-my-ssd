// Read-only guest check. Do not request host access, enter text or export site assets.
import assert from "node:assert/strict";
import { chromium } from "playwright";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { archive as verifiedArchive } from "../scripts/review-matrix.mjs";
import { base } from "../scripts/sources.mjs";
import { unpackExtension } from "./preview-package.mjs";
import { inventory } from "./assets.mjs";
import { geminiCandidate, pairedRoute, grant } from "../core/catalog.ts";
import { signatureId } from "../scripts/build-selection.mjs";
import { fingerprint } from "../scripts/policies.mjs";
import { packageGroups } from "../scripts/preview-catalog.mjs";
import { previewRoute } from "../adapters/preview-route.ts";

const root = await mkdtemp(join(tmpdir(), "sms-preflight-"));
let browser;
try {
  const dir = join(root, "extension");
  const { archive, verify } = await unpackExtension(
    dir,
    await readFile(".output/" + base + "-chrome.zip"),
  );
  assert.equal(archive, verifiedArchive("chrome"));
  browser = await chromium.launchPersistentContext(join(root, "profile"), {
    channel: "chromium",
    headless: true,
    args: [
      "--enable-unsafe-extension-debugging",
      "--disable-extensions-except=" + dir,
    ],
  });
  const session = await browser.browser().newBrowserCDPSession();
  const { id } = await session.send("Extensions.loadUnpacked", { path: dir });
  const options = browser.pages()[0];
  await options.goto("chrome-extension://" + id + "/options.html");
  assert.deepEqual(
    await options.evaluate(
      async () => (await chrome.permissions.getAll()).origins,
    ),
    [],
  );
  const packaged = packageGroups()
    .filter((g) => g.browser === "chrome")
    .flatMap((g) => g.items);
  const checks = [];
  for (const candidate of [pairedRoute, geminiCandidate]) {
    const url = candidate.policy.url;
    const binding = packaged.find((b) => b.policy.url === url);
    const page = await browser.newPage();
    const check = {
      route: url,
      policy: candidate.policy.id,
      fingerprint: fingerprint(candidate),
      packaged: binding?.policy.id ?? null,
      guest: "unavailable",
      matches: [],
    };
    try {
      const response = await page.goto(url, {
        waitUntil: "domcontentloaded",
        timeout: 25000,
      });
      check.http = response?.status();
      if (response?.ok()) {
        await page.waitForTimeout(3500);
        if (previewRoute(page.url()) === url) {
          const results = await inventory(page, candidate.signatures);
          check.matches = results.flatMap((r, i) =>
            r.status === "assets-present"
              ? [signatureId(candidate.signatures[i])]
              : [],
          );
          check.guest =
            check.matches.length === 1 ? "matched" : "review-needed";
        } else check.guest = "different-route";
      }
    } catch {
      check.guest = "unavailable";
    } finally {
      await page.close();
    }
    check.candidatePresent =
      !!binding && grant(binding.policy) === grant(candidate.policy);
    checks.push(check);
  }
  await verify();
  console.log(JSON.stringify({ archive, checks }, null, 2));
} finally {
  try {
    await browser?.close();
  } finally {
    await rm(root, { recursive: true, force: true, maxRetries: 5 });
  }
}
