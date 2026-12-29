import { isDeepStrictEqual } from "node:util";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { unzipSync } from "fflate";
import {
  bindings,
  grant,
  reviewBindings,
  pairedRoute,
  geminiCandidate,
  geckoCatalog,
} from "../core/catalog.ts";
import { cadences, indexEvidence, nextTrials, installedPlan } from "./evidence.mjs";
import { base, hash, pkg } from "./sources.mjs";
import { previewPins } from "./build-pins.mjs";
import { inventoryFor } from "./build-selection.mjs";
import { fingerprint, plan, reviewedBuilds } from "./policies.mjs";
import { gaps, geckoInstall, releaseReadiness } from "./trials.mjs";
import { packageGroups, previewGroups } from "./preview-catalog.mjs";
import { auditRules } from "./rule-audit.mjs";

const candidates = [pairedRoute, geminiCandidate, ...geckoCatalog.bindings];
const deployed = plan(bindings);
const packages = packageGroups(deployed);
const items = (groups) => groups.flatMap((g) => g.items);
const key = (b) => grant(b.policy);

const packageKinds = ["chrome", "firefox", "draft-preview"];
const packaged = kind => items(kind === "draft-preview" ? previewGroups : packages.filter(g => g.browser === kind));

export function archive(kind) {
  const file = ".output/" + base + "-" + kind + ".zip";
  if (!existsSync(file)) return null;
  const bytes = readFileSync(file),
    files = unzipSync(bytes);
  const manifest = JSON.parse(Buffer.from(files["manifest.json"]).toString());
  const preview = kind === "draft-preview";
  if (
    manifest.version !== pkg.version ||
    preview !== manifest.name.includes("Draft Preview") ||
    (kind === "firefox") !== Boolean(manifest.browser_specific_settings?.gecko)
  )
    throw Error("Wrong package: " + kind);
  const digest = hash(bytes);
  if (
    preview &&
    digest !==
      JSON.parse(readFileSync(".output/" + base + "-preview.json")).sha256
  )
    throw Error("Preview ZIP changed");
  const expected = packaged(kind);
  auditRules(files, expected);
  const adapters = Object.entries(files)
    .filter(([name]) => /^policies\/\d+\.js$/.test(name))
    .map(([, bytes]) => Buffer.from(bytes).toString());
  for (const route of [
    ...expected,
    ...candidates.filter((b) => b.policy.browser === kind),
  ]) {
    if (
      expected.some((b) => key(b) === key(route)) !==
      adapters.some((src) => src.includes(key(route)))
    )
      throw Error("Package policy mismatch: " + route.policy.id);
  }
  return digest;
}

// One row per known route, independent of the number of reviewed signatures.
// Never infer a running session or user consent from a packaged adapter.
export function packageRoutes(kind, catalog) {
  assert.ok(packageKinds.includes(kind), "Unknown package");
  const expected = packaged(kind);
  const routes = new Map();
  for (const {policy} of reviewBindings) {
    routes.set(policy.url, {url:policy.url, channel:"diagnostic", policy:null, approval:null});
  }
  assert.equal(catalog.policies.length, expected.length, kind + " catalog size");
  assert.equal(catalog.hasExperiment, expected.some(b => !!b.policy.experimental), kind + " experiment flag");
  assert.equal(catalog.serviceEffects, expected.some(b => !!b.contract.benefit), kind + " effects flag");
  for (const {policy:p,contract} of expected) {
    const row = catalog.policies.find(r => r.url === p.url);
    assert.ok(row && routes.get(p.url)?.policy === null, kind + " missing or duplicate route " + p.url);
    for (const field of ["enabled","browser","scope","action","revision","reviewed","storage","risk","experimental"])
      assert.equal(row[field], p[field], kind + " " + p.url + " " + field);
    assert.equal(row.benefit, contract.benefit, kind + " benefit");
    assert.equal(row.ceiling ?? 1000, contract.allowedDelaysMs[1], kind + " ceiling");
    assert.equal(catalog.grant(row), grant(p), kind + " approval");
    const channel = kind === "draft-preview" ? "preview" : p.experimental ? "experimental" : "stable";
    routes.set(p.url, {url:p.url, channel, policy:p.id, approval:grant(p)});
  }
  return [...routes.values()];
}

export async function packageInventory() {
  const inventory = [];
  for (const kind of packageKinds) {
    const sha256 = archive(kind);
    if (!sha256) throw Error("Missing " + kind + " ZIP. Run npm run build and npm run build:preview first.");
    const name = kind === "draft-preview" ? "preview-chrome" : kind;
    const catalog = await import(`../.generated/${name}-catalog.js`);
    const routes = packageRoutes(kind,catalog);
    inventory.push({kind, sha256, stableCount:routes.filter(r => r.channel === "stable").length, routes});
  }
  return inventory;
}

export function evidenceTable(
  archives,
  reports = new Map(),
  reviews = new Map(),
  firefoxInstall,
) {
  return reviewBindings.flatMap((binding) => {
    const { policy: p } = binding,
      approval = key(binding),
      preview = binding.channel === "preview";
    const runtime = fingerprint(binding);
    const zip = archives[preview ? "draft-preview" : p.browser];
    const canonical = candidates.find((c) => key(c) === approval) ?? binding;
    const review = reviews.get(approval) ?? binding.review;
    const target = { ...canonical, review };
    const bundles = reports.get(approval) ?? [];
    const installed = items(deployed).some((b) => key(b) === approval);
    const rows = inventoryFor(
      binding,
      runtime,
      preview ? previewPins : (review?.builds ?? []),
    );
    const issues = [];
    if (!zip) issues.push("missing-package");
    if (!preview) {
      if (!installed) issues.push("not-in-stable-package");
      if (review) {
        if (review.archive !== zip) issues.push("archive");
        if (review.version !== pkg.version) issues.push("version");
        if (review.fingerprint !== runtime) issues.push("fingerprint");
      }
      issues.push(...gaps(target));
      if (!reviewedBuilds(target)) issues.push("build-review");
      if (
        !installed &&
        review &&
        !issues.some((i) => i !== "not-in-stable-package")
      ) {
        try {
          plan([target]);
        } catch {
          issues.push("policy-proof");
        }
      }
    }
    const anchor = (r) => r.mixed ?? r.normal ?? r.rapid;
    const unmatched = bundles.some(
      (r) => !rows.some((b) => b.signature === anchor(r)?.signature),
    );
    // Reject foreign reports separately. They say nothing about the current builds.
    const decisions = rows.length ? rows : [{ status: "no-build" }];
    if (unmatched) decisions.push({ status: "unmatched-build" });
    const evaluated = decisions.map((b) => {
      const reasons = [...issues];
      let promotion;
      let next = [],
        state = installed ? "deployed" : "blocked";
      if (preview) {
        if (b.status !== "preview") {
          reasons.push(b.status);
          if (
            [
              "unmatched-build",
              "expired",
              "runtime-changed",
              "retired",
            ].includes(b.status)
          )
            state = "expired";
        }
        if (zip && b.status === "preview") {
          const same = bundles.find(
            (r) => anchor(r)?.signature === b.signature,
          );
          const check = nextTrials(
            binding,
            same,
            zip,
            b.signature,
            same && anchor(same)?.browserVersion,
          );
          const full = installedPlan(binding, same, zip, b.signature, same && anchor(same)?.browserVersion);
          promotion = full.expired ? "expired" : full.blocked ? "blocked" :
            full.runs.length ? "missing" : "awaiting-review";
          next = full.blocked || full.expired ? [...cadences, "accounts"] : full.runs;
          reasons.push(...(full.blocked ?? []));
          reasons.push(...(check.expired ?? []), ...(check.blocked ?? []));
          state = check.expired
            ? "expired"
            : check.blocked
              ? "failed"
              : check.runs.length
                ? "missing"
                : "awaiting-review";
        }
      } else if (review && b.status !== "approved") reasons.push(b.status);
      if (p.browser==="firefox" && (!geckoInstall(firefoxInstall,zip,pkg.version,review?.builds) ||
          (review?.install && !isDeepStrictEqual(firefoxInstall,review.install))))
        reasons.push("signed-install");
      return {
        engine: p.browser,
        route: p.url,
        policy: p.id,
        channel: binding.channel,
        fingerprint: runtime,
        archive: zip,
        signature: b.signature ?? null,
        build: b.build ?? null,
        decision: b.status,
        state,
        promotion,
        reasons: [...new Set(reasons)],
        next,
      };
    });
    if (preview) {
      const versions = new Set(bundles.filter(r=>rows.some(b=>b.signature===anchor(r)?.signature))
        .map(r=>anchor(r).browserVersion));
      const complete = evaluated.length>0 && versions.size===1 &&
        evaluated.every(r=>r.promotion==="awaiting-review");
      const ready = complete && releaseReadiness({
        archive:zip, version:pkg.version, fingerprint:runtime,
        builds:bundles.map(({mixed,normal,rapid,transitions})=>({...mixed,normal,rapid,transitions})),
      },binding.contract.nativeDelayMs,binding.contract.strategy,'chrome','preview');
      const owners = new Map(), reused = new Set();
      for (const bundle of bundles) {
        const id = anchor(bundle)?.signature;
        if (!evaluated.some(r => r.signature === id && r.promotion === "awaiting-review")) continue;
        for (const name of cadences) for (const pair of bundle[name].pairs) {
          for (const { startedAt } of [pair.control, pair.active]) {
            if (owners.has(startedAt)) {
              reused.add(owners.get(startedAt));
              reused.add(id);
            }
            owners.set(startedAt, id);
          }
        }
      }
      for (const row of evaluated) {
        row.allSignaturesReady = ready;
        if (complete && !ready) row.reasons.push("cross-build-proof");
        if (versions.size>1) row.reasons.push("browser-version-mismatch");
        if (reused.has(row.signature)) row.reasons.push("reused-sample");
        if (row.promotion === "awaiting-review" && (versions.size>1 ||
            reused.has(row.signature) || (complete && !ready && !reused.size))) {
          row.promotion = "blocked";
          row.next = [...cadences, "accounts"];
        }
      }
    }
    return evaluated;
  });
}

if (import.meta.main && process.argv.includes("--packages")) {
  const flags = process.argv.slice(2);
  if (flags.some(f => !["--packages","--json"].includes(f))) throw Error("Expected --packages [--json]");
  const inventory = await packageInventory();
  if (flags.includes("--json")) console.log(JSON.stringify(inventory,null,2));
  else {
    console.log("package | route | channel | policy");
    for (const {kind,routes} of inventory)
      for (const row of routes) console.log([kind,row.url,row.channel,row.policy ?? "-"].join(" | "));
  }
} else if (import.meta.main) {
  const reports = new Map(),
    reviews = new Map();
  let firefoxInstall;
  const args = process.argv.slice(2);
  const json = args[0] === "--json";
  if (json) args.shift();
  while (args.length) {
    const [flag, file] = args.splice(0, 2);
    if (!file || !["--file", "--dossier", "--gecko-install"].includes(flag))
      throw Error(
        "Expected [--json] [--file preview.json] [--dossier candidates.json] [--gecko-install signed.json]",
      );
    const data = JSON.parse(readFileSync(file, "utf8"));
    if(flag==="--gecko-install"){
      if(firefoxInstall)throw Error("Duplicate Firefox install report");
      firefoxInstall=data;
    } else if (flag === "--file") {
      for (const [id, result] of indexEvidence(data, reviewBindings)) {
        const group = reports.get(id) ?? [];
        const signature = (r) => (r.mixed ?? r.normal ?? r.rapid)?.signature;
        if (group.some((r) => signature(r) === signature(result)))
          throw Error("Duplicate preview bundle");
        group.push(result);
        reports.set(id, group);
      }
    } else {
      if (
        !Array.isArray(data.results) ||
        !data.results.length ||
        hash(JSON.stringify(data.results)) !== data.digest
      )
        throw Error("Candidate digest mismatch");
      for (const { approval, review } of data.results) {
        if (
          !candidates.some((c) => key(c) === approval) ||
          reviews.has(approval) ||
          !Array.isArray(review?.builds)
        )
          throw Error("Invalid candidate bundle");
        reviews.set(approval, review);
      }
    }
  }
  const rows = evidenceTable(
    Object.fromEntries(packageKinds.map((k) => [k, archive(k)])),
    reports,
    reviews,
    firefoxInstall,
  );
  if (json) console.log(JSON.stringify(rows, null, 2));
  else {
    const short = (s) => s?.slice(0, 10) ?? "-";
    console.log(
      "engine | route | policy | channel | runtime | ZIP | build | decision | state | all signatures | reasons | run",
    );
    for (const r of rows)
      console.log(
        [
          r.engine,
          r.route,
          r.policy,
          r.channel,
          short(r.fingerprint),
          short(r.archive),
          short(r.build),
          r.decision,
          r.promotion ?? r.state,
          r.allSignaturesReady===undefined?"-":r.allSignaturesReady?"ready":"hold",
          r.reasons.join(",") || "-",
          r.next.join(",") || "-",
        ].join(" | "),
      );
  }
}
