import { cadence, typeAtDeadlines } from "./dsh-cadence.mjs";
import { dshBuilds } from "../adapters/dsh-builds.ts";
import { chromium, _electron } from "playwright";
import { spawn, execFileSync } from "node:child_process";
import { writeFileSync, mkdirSync, readFileSync, existsSync } from "node:fs";
import { openAction } from "../tests/chromium.mjs";
import { resolve, join } from "node:path";

import { setTimeout as sleep } from "node:timers/promises";
import { createServer } from "node:http";
import assert from "node:assert/strict";
import { createDshDraft } from "../optimizers/dsh-draft.ts";
import { unpackExtension } from "./preview-package.mjs";
import { base, hash, pkg } from "../scripts/sources.mjs";
const requestedInstall = process.argv.includes("--installed");
const release = process.argv.includes("--release");
const emoji = process.argv[2] === "--emoji";
const trial = process.argv.includes("--trial");
import { host, desktopReady } from "./dsh-host.mjs";
const editor = "[data-composer-input=true]";
async function run(kind, stub, installed = requestedInstall) {
  const desktop = kind === "desktop";
  const { exe, cli, root, profile, env, close, detached } = host(kind, stub);
  let proc, browser, enable, archive, unpacked;
  try {
    const version = execFileSync(exe, [...cli, "--version"], {
      cwd: root,
      windowsHide: true,
      env: { ...env, ELECTRON_RUN_AS_NODE: "1" },
      encoding: "utf8",
      timeout: 30000,
    }).trim();
    if (process.env.SMS_TEST_DSH_VERSION) assert.equal(version, process.env.SMS_TEST_DSH_VERSION);
    assert.ok(Object.hasOwn(dshBuilds, version), "Unsupported DSH " + version);
    const asset = dshBuilds[version];
    writeFileSync(join(root, "probe.txt"), "fixture");

    if (desktop && installed) {
      const init = await _electron.launch({
        executablePath: exe,
        args: ["--user-data-dir=" + join(root, "init"), "--lang=en-US"],
        env,
        cwd: root,
        timeout: 25000,
      });
      try {
        await desktopReady(init);
      } finally {
        await init.close();
      }
      const tarball = resolve(
        ".output/0disoft-dsh-save-my-ssd-" + pkg.version + ".tgz",
      );
      archive = hash(readFileSync(tarball));
      execFileSync(
        exe,
        [...cli, "plugin", "--profile", "desktop", "add", tarball],
        {
          cwd: root,
          env: { ...env, ELECTRON_RUN_AS_NODE: "1" },
          windowsHide: true,
          timeout: 90000,
          stdio: "inherit",
        },
      );
      enable = async () => {
        const button = page.locator("button[data-sms-dsh]");
        await button.waitFor({ timeout: 10000 });
        assert.equal(await button.getAttribute("data-sms-dsh"), "off");
        await page.evaluate(() => {
          const methods = ["getItem", "setItem", "removeItem", "clear"];
          const original = methods.map((key) => Storage.prototype[key]);
          window.smsRestored = () =>
            methods.every((key, i) => Storage.prototype[key] === original[i]);
        });
        await button.click();
        await page.locator("button[data-sms-dsh=on]").waitFor();
        await page.locator(editor).first().focus();
      };
    }
    proc = spawn(
      exe,
      desktop
        ? [
            "--user-data-dir=" + profile,
            "--remote-debugging-port=0",
            "--lang=en-US",
            "--disable-background-networking",
          ]
        : [...cli, "web", "--no-open", "--host", "127.0.0.1", "--port", "0"],
      { env, cwd: root, windowsHide: true, detached },
    );
    let output = "";
    for (const s of [proc.stdout, proc.stderr])
      s.on("data", (b) => (output = (output + b).slice(-30000)));
    let page;
    if (desktop) {
      const file = join(profile, "DevToolsActivePort");
      for (
        let i = 0;
        i < 200 && !existsSync(file) && proc.exitCode === null;
        i++
      )
        await sleep(100);
      if (!existsSync(file)) throw Error("desktop port " + proc.exitCode);
      browser = await chromium.connectOverCDP(
        "http://127.0.0.1:" + Number(readFileSync(file, "utf8").split("\n")[0]),
      );
    } else {
      for (
        let i = 0;
        i < 500 && !output.includes("dsh web: ") && proc.exitCode === null;
        i++
      )
        await sleep(100);
      const url = output.match(
        /dsh web: (http:\/\/127\.0\.0\.1:\d+\/\S+)/,
      )?.[1];
      if (!url) throw Error("web startup " + proc.exitCode);
      if (process.argv[2] === "--resume") {
        const { verifyWebResume } = await import("./dsh-web-resume.mjs");
        await verifyWebResume(url, root, profile, asset);
        return {version, asset};
      }
      if (kind === "firefox") {
        const { checkFirefox } = await import("./dsh-firefox.mjs");
        const archive = hash(readFileSync(".output/" + base + "-firefox.zip"));
        const result = await checkFirefox(url, installMeter, asset);
        assert.equal(
          hash(readFileSync(".output/" + base + "-firefox.zip")),
          archive,
        );
        return { version, archive, ...result };
      }
      if (installed) {
        const path = join(root, "extension");
        unpacked = await unpackExtension(
          path,
          readFileSync(".output/" + base + "-chrome.zip"),
        );
        archive = unpacked.archive;
        browser = await chromium.launchPersistentContext(profile, {
          channel: "chromium",
          headless: true,
          locale: "en-US",
          args: [
            "--enable-unsafe-extension-debugging",
            "--disable-extensions-except=" + path,
          ],
        });
        const session = await browser.browser().newBrowserCDPSession();
        const { id } = await session.send("Extensions.loadUnpacked", { path });
        page = browser.pages()[0];
        enable = async () => {
          const popup = await openAction(page, browser, session, id);
          const selector = "document.querySelector('#dsh-web')";
          const wait = (state) =>
            "for(let i=0;i<100 && " +
            selector +
            "?.dataset.state!=='" +
            state +
            "';i++) await new Promise(r=>setTimeout(r,30))";
          assert.match(
            await popup.evaluatePopup(wait("off")),
            /이 탭 초안 최적화/,
          );
          assert.match(
            await popup.evaluatePopup(
              selector + ".querySelector('button').click();" + wait("on"),
            ),
            /최적화 켜짐/,
          );
          await popup.close();
          await page.bringToFront();
          await page.locator(editor).first().focus();
        };
      } else {
        browser = await chromium.launch({ channel: "chromium" });
        page = await browser.newPage({ locale: "en-US" });
      }
      await page.goto(url);
    }
    if (desktop) {
      for (let i = 0; i < 300 && !page; i++) {
        for (const p of browser.contexts()[0].pages()) {
          if (
            p.url().startsWith("dsh-app:") &&
            (await p
              .locator(editor)
              .count()
              .catch(() => 0))
          )
            page = p;
        }
        if (!page) await sleep(300);
      }
    }
    if (!page) throw Error("No isolated DSH input");
    page.setDefaultTimeout(12000);
    await page.locator(editor).first().waitFor();
    await sleep(1200);
    await page
      .getByText("Continue", { exact: true })
      .first()
      .click({ timeout: 2400 })
      .catch(() => {});
    await sleep(1600);
    await page
      .locator(
        editor +
          "[contenteditable=true][data-lexical-editor=true][role=textbox]",
      )
      .waitFor();
    assert.equal(await page.locator(editor).count(), 1, "ambiguous DSH composer");
    assert.ok(
      await page.evaluate(
        (path) =>
          Array.from(document.scripts).some(
            (script) => script.src === location.origin + path,
          ),
        asset,
      ),
      "DSH asset mismatch",
    );
    console.log("DSH verified", version, kind, asset, "one composer");
    const rows = await measure(page, kind, stub, root, enable);
    await unpacked?.verify();
    return {
      archive,
      version,
      kind,
      engine: (installed && !desktop ? browser.browser() : browser).version(),
      rows,
    };
  } finally {
    try {
      await browser?.close();
    } finally {
      await close(proc);
    }
  }
}

// Local Messages stream, deliberately no model or external credentials.
async function startStub() {
  const stub = { requests: 0, finished: 0 };
  const server = createServer(async (req, res) => {
    req.resume();
    if (!req.url.split("?")[0].endsWith("/messages"))
      return res.writeHead(404).end();
    stub.requests++;
    await stub.gate;
    res.writeHead(200, {
      "Content-Type": "text/event-stream",
      "Cache-Control": "no-cache",
    });
    function send(type, body = {}) {
      res.write(
        "event: " +
          type +
          "\ndata: " +
          JSON.stringify({ type, ...body }) +
          "\n\n",
      );
    }
    send("message_start", {
      message: {
        id: "msg_test",
        type: "message",
        role: "assistant",
        model: "deepseek-v4.1-flash",
        content: [],
        stop_reason: null,
        usage: { input_tokens: 1, output_tokens: 0 },
      },
    });
    send("content_block_start", {
      index: 0,
      content_block: { type: "text", text: "" },
    });
    for (const text of ["DSH", " fixture", " response", " complete"]) {
      await sleep(220);
      send("content_block_delta", {
        index: 0,
        delta: { type: "text_delta", text },
      });
    }
    send("content_block_stop", { index: 0 });
    send("message_delta", {
      delta: { stop_reason: "end_turn", stop_sequence: null },
      usage: { output_tokens: 4 },
    });
    send("message_stop");
    res.end();
    stub.finished++;
  });
  await new Promise((resolve, reject) =>
    server.once("error", reject).listen(0, "127.0.0.1", resolve),
  );
  return Object.assign(stub, {
    url: "http://127.0.0.1:" + server.address().port,
    close() {
      server.close();
      server.closeAllConnections();
    },
  });
}
// Track only the disposable profile. No keys, payloads or URLs in the report.
function installMeter(factory, emojiProbe = false) {
  const prefix = "dsh.conversation.";
  const native = Storage.prototype.setItem;
  const read = Storage.prototype.getItem.bind(localStorage);
  const encoder = new TextEncoder();
  let row, active, lastInput, previous;
  let plainInput = false, start, token, firing;
  const mark = (event, due) => row.timeline.push([
    event, +(performance.now() - start).toFixed(2),
    ...(due == null ? [] : [due]),
  ]);
  function reset() {
    start = performance.now();
    previous = lastInput = token = null;
    plainInput = false;
    row = {
      timeline: [],
      gaps: [],
      idbCalls: 0,
      inputs: 0,
      compositions: 0,
      ...(emojiProbe ? { trustedPairs: 0 } : {}),
      sameTaskWrites: 0,
      writes: 0,
      valueBytes: 0,
      otherWrites: 0,
      failures: 0,
      setMs: [],
      inputToWriteMs: [],
    };
  }
  reset();
  for (const event of ["pagehide", "visibilitychange", "pointerdown", "blur"]) {
    window.addEventListener(event, () => mark(event), true);
  }
  window.addEventListener("keydown", e => {
    if (["Enter", "Escape"].includes(e.key) || e.ctrlKey || e.metaKey) mark("boundary");
  }, true);
  for (const method of ["put", "add", "delete", "clear"]) {
    const original = IDBObjectStore.prototype[method];
    IDBObjectStore.prototype[method] = function (...args) {
      row.idbCalls++;
      return original.apply(this, args);
    };
  }
  window.addEventListener(
    "input",
    (e) => {
      if (e.target.closest?.("[data-composer-input=true]")) {
        if (emojiProbe && e.isTrusted && !e.isComposing && e.inputType === "insertText" &&
            e.data?.length === 2 && e.data.codePointAt(0) > 0xffff) row.trustedPairs++;
        plainInput =
          e.isTrusted &&
          !e.isComposing &&
          e.inputType === "insertText" &&
          e.data?.length === 1;
        mark(plainInput ? "input" : "other-input");
        token = e;
        setTimeout(() => {
          if (token === e) plainInput = false;
        }, 0);
        row.inputs++;
        if (e.isComposing) row.compositions++;
        lastInput = performance.now();
        if (previous !== null) row.gaps.push(lastInput - previous);
        previous = lastInput;
      }
    },
    true,
  );
  Storage.prototype.setItem = function (key, value) {
    const start = performance.now();
    try {
      native.call(this, key, value);
    } catch (e) {
      row.failures++;
      throw e;
    }
    const end = performance.now();
    if (
      this !== localStorage ||
      typeof key !== "string" ||
      !key.startsWith(prefix) ||
      typeof value !== "string"
    ) {
      row.otherWrites++;
      return;
    }
    active = key;
    if (plainInput) row.sameTaskWrites++;
    mark("write");
    row.writes++;
    row.setMs.push(end - start);
    if (lastInput !== null) {
      row.inputToWriteMs.push(end - lastInput);
      lastInput = null;
    }
    row.valueBytes += encoder.encode(value).length;
  };
  const write = Storage.prototype.setItem;
  const engine = factory?.({
    read: (key) => localStorage.getItem(key),
    write: (key, value) => {
      if (!firing) mark("immediate");
      write.call(localStorage, key, value);
    },
    now: () => performance.now(),
    schedule: (fn, ms, reason) => {
      mark("arm-" + reason, +(performance.now() - start + ms).toFixed(2));
      return setTimeout(() => {
        mark("fire-" + reason);
        firing = true;
        try { fn(); } finally { firing = false; }
      }, ms);
    },
    cancel: (id) => clearTimeout(id),
    onFailure: () => row.failures++,
  });
  if (engine) {
    Storage.prototype.setItem = function (key, value) {
      if (
        this !== localStorage ||
        typeof key !== "string" ||
        !key.startsWith(prefix) ||
        typeof value !== "string"
      )
        return write.apply(this, arguments);
      mark("request");
      engine.bind(key);
      const plain = plainInput;
      plainInput = false;
      engine.save(key, value, plain);
      if (!engine.pending) mark(plain ? "ineligible" : "non-target");
    };
    for (const event of ["pagehide", "blur"]) window.addEventListener(event, engine.flush);
    for (const event of ["visibilitychange", "pointerdown"]) document.addEventListener(event, engine.flush, true);
    document.addEventListener("keydown", e => {
      if (["Enter", "Escape"].includes(e.key) || e.ctrlKey || e.metaKey) engine.flush();
    }, true);
  }
  window.smsMeter = {
    get pending() {
      return !!engine?.pending;
    },
    reset,
    get row() {
      return row;
    },
    snapshot(expected) {
      const stored = active && JSON.parse(read(active))?.draft;
      const text = typeof stored === "string" ? stored : stored?.text;
      return {
        storedMatch: text === expected,
        editorMatch:
          document.querySelector("[data-composer-input=true]").textContent ===
          expected,
        storedLength: text?.length,
        refs: stored?.references?.length || 0,
        quotes: stored?.quotes?.length || 0,
        command: !!stored?.command,
      };
    },
    seedText() {
      const original = JSON.parse(localStorage.getItem(active));
      original.draft.text = "x".repeat(10240);
      native.call(localStorage, active, JSON.stringify(original));
    },
    seedReference() {
      const original = JSON.parse(localStorage.getItem(active));
      const text = "@probe.txt";
      original.draft = {
        text: text + " ",
        references: [
          {
            source: "reference",
            ref: text,
            offset: 0,
            length: text.length,
            label: "probe.txt",
            appearance: "file",
            clipboardText: text,
          },
        ],
      };
      native.call(localStorage, active, JSON.stringify(original));
    },
    pin() {
      this.pinned = active;
    },
    switched() {
      return this.pinned !== active;
    },
    pinnedMatch(expected) {
      const d = JSON.parse(localStorage.getItem(this.pinned))?.draft;
      return (d?.text ?? d) === expected;
    },
  };
}
const p95 = (values) =>
  values.length
    ? +values
        .sort((a, b) => a - b)
        [Math.ceil(values.length * 0.95) - 1].toFixed(3)
    : null;
async function measure(page, kind, stub, root, enable) {
  const installed = !!enable;
  const box = page.locator(editor).first();
  await page.keyboard.press("Escape");
  await box.focus();
  await page.evaluate(
    emoji ? "(" + installMeter + ")(undefined, true)" : trial ? "(" + installMeter + ")(" + createDshDraft + ")" : installMeter,
  );
  await enable?.();
  const cdp = await page.context().newCDPSession(page);
  await cdp.send("Performance.enable");
  const cpu = async () =>
    (await cdp.send("Performance.getMetrics")).metrics.find(
      (m) => m.name === "ThreadTime",
    )?.value;
  const rows = [];
  const collect = async (name, expected, fn) => {
    await page.evaluate(() => smsMeter.reset());
    const before = await cpu(),
      start = performance.now();
    await fn();
    const ms = performance.now() - start;
    await sleep(installed || release ? 1100 : 350);
    if (trial)
      await page.waitForFunction(() => !smsMeter.pending, null, {
        timeout: 4000,
      });
    const after = await cpu();
    const { gaps, setMs, inputToWriteMs, ...row } = await page.evaluate(
      () => smsMeter.row,
    );
    const snapshot = await page.evaluate(
      (text) => smsMeter.snapshot(text),
      expected,
    );
    if (["quotation", "command", "reference-restored"].includes(name))
      delete snapshot.editorMatch;
    const result = {
      name,
      ...row,
      ...snapshot,
      meanGapMs: gaps.length
        ? +(gaps.reduce((a, b) => a + b, 0) / gaps.length).toFixed(1)
        : null,
      setP95: p95(setMs),
      inputToWriteP95: p95(inputToWriteMs),
      samples: inputToWriteMs.length,
      actionMs: Math.round(ms),
      threadMs: before == null ? null : +((after - before) * 1000).toFixed(2),
    };
    if (installed && name.endsWith("-1048576"))
      console.log("large input", kind, name, gaps.map(Math.round), await page.evaluate(() =>
        [window.__smsDshWeb1?.(false,true),document.querySelector("[data-composer-input=true]")?.dataset.phase]));
    rows.push(result);
    console.log(kind, JSON.stringify(result));
    assert.equal(result.failures, 0, name);
    assert.ok(
      result.storedMatch && result.editorMatch !== false,
      name + " mismatch",
    );
    return result;
  };
  async function replace(text) {
    await box.focus();
    await page.keyboard.press("Control+a");
    if (text) await page.keyboard.insertText(text);
    else await page.keyboard.press("Backspace");
    await sleep(180);
  }
  async function seedDraft(text) {
    for (let attempt = 0; attempt < 3; attempt++) {
      await replace(text);
      const seed = await page.evaluate(value => smsMeter.snapshot(value), text);
      if (seed.editorMatch && seed.storedMatch) return;
    }
    throw Error("seed mismatch " + text.length);
  }
  if (emoji) {
    const seed = "x".repeat(10240);
    const suffix = "a😀b🚀c😀d🚀e😀f🚀";
    for (const [mode, gaps] of Object.entries(cadence)) {
      if (rows.length) {
        await page.evaluate("(" + installMeter + ")(undefined, true)");
        await enable?.();
      }
      await seedDraft(seed);
      const row = await collect(mode, seed + suffix, () =>
        typeAtDeadlines(suffix, gaps, value => page.keyboard.type(value)));
      assert.equal(row.inputs, 12);
      assert.equal(row.trustedPairs, 6);
      assert.ok(row.writes > 0 && row.valueBytes > seed.length);
      await page.reload();
      await page.waitForFunction(([selector, text]) =>
        document.querySelector(selector)?.textContent === text, [editor, seed + suffix]);
      row.restored = true;
    }
    return rows;
  }
  const marker = "abcdefghijkl";
  const longDrafts = [];
  await collect("new", "sms", () => page.keyboard.type("sms", { delay: 80 }));
  await box.focus();
  await page.keyboard.press("Control+a");
  await page.waitForFunction(() => window.getSelection()?.toString() === "sms");
  await page.keyboard.type("Reply with OK only.", { delay: 25 });
  assert.equal(await box.textContent(), "Reply with OK only.");
  const sent = stub.finished;
  const gate = Promise.withResolvers();
  stub.gate = gate.promise;
  try {
    await collect("send", "", async () => {
      await page.keyboard.press("Enter");
      await page.waitForFunction(() => smsMeter.snapshot("").storedMatch);
    });
    await collect("response", "", async () => {
      gate.resolve();
      await page.waitForFunction(
        () =>
          document.body.innerText.includes("Completed") &&
          document.body.innerText.includes("DSH fixture response complete"),
      );
      assert.ok(stub.finished > sent);
    });
  } finally {
    gate.resolve();
  }
  for (const size of [1024, 10240, 102400, 1048576]) {
    const base = "x".repeat(size);
    for (const [name, gaps] of Object.entries(cadence)) {
      await seedDraft(base);
      const row = await collect(name + "-" + size, base + marker, async () => {
        await typeAtDeadlines(marker, gaps, value => page.keyboard.type(value));
      });
      if (installed && size === 1024) assert.equal(row.writes, marker.length);
      if (installed && size > 1024) longDrafts.push(row);
      assert.equal(row.inputs, marker.length);
      assert.ok(row.writes > 0 && row.valueBytes >= size);
    }
  }
  await replace("");
  const ime = await collect("ime", "한글", async () => {
    for (const [a, b, c] of [
      ["ㅎ", "하", "한"],
      ["ㄱ", "그", "글"],
    ]) {
      for (const text of [a, b, c])
        await cdp.send("Input.imeSetComposition", {
          text,
          selectionStart: 1,
          selectionEnd: 1,
        });
      await cdp.send("Input.insertText", { text: c });
    }
  });
  assert.ok(ime.compositions > 0);
  await replace("session-marker");
  assert.ok(
    await page.evaluate(() => smsMeter.snapshot("session-marker").storedMatch),
    "first draft before switch",
  );
  await page.evaluate(() => smsMeter.pin());
  await page
    .getByRole("button", { name: "New session", exact: true })
    .first()
    .click();
  await page.waitForFunction(
    () =>
      document.querySelector("[data-composer-input=true]")?.textContent === "",
  );
  await page
    .locator('[data-composer-input=true][data-placeholder*="Describe"]')
    .first()
    .waitFor();
  await box.click();
  await page.keyboard.type("second-marker", { delay: 60 });
  await page.waitForFunction(
    () => smsMeter.snapshot("second-marker").storedMatch,
  );
  assert.ok(
    await page.evaluate(
      () =>
        smsMeter.switched() &&
        smsMeter.pinnedMatch("session-marker") &&
        smsMeter.snapshot("second-marker").storedMatch,
    ),
  );
  await page
    .getByText("DSH fixture response complete", { exact: true })
    .first()
    .click();
  await page.waitForFunction(
    () =>
      document.querySelector("[data-composer-input=true]")?.textContent ===
      "session-marker",
  );
  await collect("session-return", "session-marker!", () =>
    page.keyboard.type("!"),
  );
  await replace("");
  const quote = await collect(
    "quotation",
    "> DSH fixture response complete quote",
    async () => {
      await page
        .getByText("DSH fixture response complete", { exact: true })
        .last()
        .selectText();
      await page.getByRole("button", { name: "Quote text" }).first().click({ timeout: 45000 });
      await box.focus();
      await page.keyboard.type("quote");
    },
  );
  assert.equal(quote.quotes, 1);
  await replace("");
  const command = await collect("command", "/goal sample", async () => {
    await page.keyboard.type("/goal");
    await page.getByRole("option").filter({ hasText: "Goal" }).first().click();
    await page.keyboard.type("sample");
  });
  assert.ok(command.command);
  await replace("");
  await collect("attachment", "file", async () => {
    await page
      .locator("input[type=file]")
      .first()
      .setInputFiles(join(root, "probe.txt"));
    await page.getByText("probe.txt", { exact: true }).first().waitFor();
    await box.focus();
    await page.keyboard.type("file");
  });
  // Restore a synthetic chip in this disposable session, separately from the upload flow.
  await page.evaluate(() => smsMeter.seedReference());
  await page.reload();
  await page.locator(editor).first().waitFor();
  await page.waitForFunction(
    (selector) =>
      document.querySelector(selector)?.textContent.includes("probe.txt"),
    editor,
  );
  await page.evaluate(
    trial ? "(" + installMeter + ")(" + createDshDraft + ")" : installMeter,
  );
  await enable?.();
  await box.click();
  await page.keyboard.press("Control+End");
  const file = await collect("reference-restored", "@probe.txt edit", () =>
    page.keyboard.type("edit"),
  );
  assert.equal(file.refs, 1);
  if (installed && kind === "desktop") {
    await page.locator("button[data-sms-dsh=on]").click();
    await page.locator("button[data-sms-dsh=off]").waitFor();
    assert.ok(
      await page.evaluate(
        () => window.smsRestored() && !("__smsDshWeb1" in window),
      ),
    );
  }
  // Preserve every size check but finish collecting the lifecycle evidence on failure.
  for (const row of longDrafts)
    assert.ok(row.writes < marker.length, "no coalescing: " + row.name);
  return rows;
}
const args = process.argv.slice(2);
if (args.includes("--resume")) assert.deepEqual(args, ["--resume"]);
const matrix = args[0] === "--matrix";
if (
  args.includes("--matrix") &&
  (!matrix ||
    args.length !== 2 ||
    !["web", "desktop", "firefox"].includes(args[1]))
)
  throw Error(
    "Use --matrix web, --matrix desktop or --matrix firefox without additional flags.",
  );
if (matrix || release) {
  const { releaseBuilds } = await import("./dsh-release.mjs");
  assert.ok(releaseBuilds.includes(process.env.SMS_TEST_DSH_VERSION),
    "Set SMS_TEST_DSH_VERSION to " + releaseBuilds.join(" or ") + " before collecting release evidence");
}
const kinds = matrix
  ? []
  : args.filter(
      (arg) =>
        !["--trial", "--installed", "--release", "--firefox", "--resume", "--emoji"].includes(arg),
    );
if (requestedInstall) assert.ok(!trial && kinds.length === 1);
if (!kinds.length) {
  kinds.push("web");
  if (process.platform === "win32" || process.env.SMS_DSH_DESKTOP)
    kinds.push("desktop");
}
assert.ok(kinds.length && kinds.every((k) => ["web", "desktop"].includes(k)));
mkdirSync(".output", { recursive: true });
const stub = await startStub();
try {
  if (emoji) {
    if (args.length > 1) assert.deepEqual(args, ["--emoji", ...kinds]);
    const { aggregate } = await import("./dsh-release.mjs");
    for (const kind of kinds) {
      const runs = [];
      for (let i = 0; i < 3; i++) {
        const control = await run(kind, stub, false);
        const active = await run(kind, stub, true);
        assert.equal(control.version, active.version);
        assert.equal(control.engine, active.engine);
        if (runs.length) assert.equal(active.archive, runs[0].archive);
        const patterns = {};
        for (const [index, row] of active.rows.entries()) {
          const baseline = control.rows[index];
          assert.equal(row.name, baseline.name);
          assert.equal(baseline.writes, 12);
          assert.ok(row.restored && baseline.restored);
          assert.ok(row.valueBytes < baseline.valueBytes, "No emoji savings: " + row.name);
          patterns[row.name] = {
            before: baseline.valueBytes, after: row.valueBytes, writes: row.writes,
            trustedPairs: row.trustedPairs, storedMatch: row.storedMatch,
            editorMatch: row.editorMatch, restored: row.restored,
          };
        }
        runs.push({ version: active.version, engine: active.engine, archive: active.archive, patterns });
      }
      const result = aggregate(kind, runs);
      writeFileSync(".output/" + base + "-emoji-" + kind + ".json", JSON.stringify(result, null, 2));
      console.log(kind, result.median);
    }
  } else if (args[0] === "--resume") {
    console.log("web lifecycle verified", await run("web", stub));
  } else if (matrix) {
    const { repeat } = await import("./dsh-release.mjs");
    const kind = args[1];
    await repeat(kind, (name, on) => run(name, stub, on));
  } else if (process.argv.includes("--firefox")) {
    assert.deepEqual(process.argv.slice(2), ["--firefox"]);
    const report = await run("firefox", stub);
    writeFileSync(
      ".output/" + base + "-dsh-firefox.json",
      JSON.stringify(report, null, 2),
    );
    console.log(report);
  } else if (release) {
    assert.deepEqual(process.argv.slice(2), ["--release"]);
    const { verifyDsh } = await import("./dsh-release.mjs");
    await verifyDsh((kind, enabled) => run(kind, stub, enabled));
  } else
    for (const kind of kinds) {
      const report = await run(kind, stub);
      assert.equal(report.rows.length, 21);
      writeFileSync(
        ".output/dsh-" +
          (trial ? "trial-" : requestedInstall ? "installed-" : "") +
          kind +
          ".json",
        JSON.stringify(report, null, 2),
      );
    }
} finally {
  stub.close();
}
