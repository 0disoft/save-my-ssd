import test from "node:test";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { cp, mkdtemp, rm, writeFile, readFile } from "node:fs/promises";
import { chromium } from "playwright";
import assert from "node:assert/strict";
import { openFirefox } from "./firefox.mjs";
import { openAction, openPopup } from "./chromium.mjs";
import { setTimeout as delay } from "node:timers/promises";

function fixture(asset = "/assets/index-DhwETCdw.js") {
  document.body.innerHTML =
    '<div contenteditable="true" role="textbox" data-composer-input="true" data-lexical-editor="true" data-phase="plain"></div>';
  const script = document.createElement("script");
  script.type = "text/plain";
  script.src = asset;
  document.head.append(script);
  const editor = document.querySelector("div");
  window.writes = 0;
  const native = Storage.prototype.setItem;
  window.original = Storage.prototype.setItem = function (...args) {
    window.writes++;
    return native.apply(this, args);
  };
  window.key = "dsh.conversation.local";
  window.text = "x".repeat(5000);
  window.save = () =>
    localStorage.setItem(
      window.key,
      JSON.stringify({
        draft: { text: window.text, references: [] },
        view: null,
        viewRequest: null,
      }),
    );
  window.save();
  editor.oninput = (e) => {
    window.text += e.data;
    window.save();
  };
  editor.focus();
}
const state = "document.querySelector('#dsh-web')?.dataset.state";
const click = "document.querySelector('#dsh-web button').click()";
const waitFor = (value) =>
  "for(let i=0;i<100 && " +
  state +
  "!=='" +
  value +
  "';i++) await new Promise(r=>setTimeout(r,30))";

test("installed Chromium popup leaves other local apps alone", async (t) => {
  const { evaluatePopup } = await openPopup(t, async (page) => {
    await page.route("http://localhost:7011/", (route) =>
      route.fulfill({
        contentType: "text/html",
        body: '<div data-composer-input="true"></div>',
      }),
    );
    await page.goto("http://localhost:7011/");
    await page.evaluate(() => {
      window.__smsDshWeb1 = () => "short";
    });
  });
  assert.doesNotMatch(
    await evaluatePopup("await new Promise(r=>setTimeout(r,300))"),
    /DSH Web/,
  );
});

test("installed Chromium DSH control is opt-in and scoped to an exact local document", async (t) => {
  const { evaluatePopup, page } = await openPopup(t, async (page) => {
    await page.route("http://localhost:7012/", (route) =>
      route.fulfill({ contentType: "text/html", body: "<body></body>" }),
    );
    await page.goto("http://localhost:7012/");
    await page.evaluate(fixture);
  });
  assert.match(await evaluatePopup(waitFor("off")), /이 탭 초안 최적화/);
  assert.equal(
    await page.evaluate(() => Storage.prototype.setItem === original),
    true,
  );
  assert.match(await evaluatePopup(click + ";" + waitFor("on")), /최적화 켜짐/);
  await page.locator("div").focus();
  await page.keyboard.type("abc");
  assert.equal(await page.evaluate(() => writes), 1);
  assert.equal(
    await page.evaluate(
      () => JSON.parse(localStorage.getItem(key)).draft.text === text,
    ),
    true,
  );
  assert.equal(await page.evaluate(() => writes), 2);
  await page.keyboard.type("d");
  await page.evaluate(() => localStorage.removeItem(key));
  await delay(750);
  assert.equal(await page.evaluate(() => localStorage.getItem(key)), null);
  await page.evaluate(() => save());
  await page.keyboard.type("e");
  await page.evaluate(() => localStorage.clear());
  await delay(750);
  assert.equal(await page.evaluate(() => localStorage.getItem(key)), null);
  await page.reload();
  assert.equal(
    await page.evaluate(() => typeof window.__smsDshWeb1),
    "undefined",
  );
});

test("DSH tab control survives failed future-visit lookups", async (t) => {
  const { evaluatePopup, page } = await openPopup(t, async (page) => {
    await page.route("http://localhost:7012/", (route) =>
      route.fulfill({ contentType: "text/html", body: "<body></body>" }),
    );
    await page.goto("http://localhost:7012/");
    await page.evaluate(fixture);
  });
  const initial = await evaluatePopup(waitFor("off"));
  assert.doesNotMatch(initial, /다음 방문 설정을 확인할 수 없습니다/);
  assert.match(initial, /이 주소에서 기억/);
  const result = await evaluatePopup(`
    const api = globalThis.browser ?? chrome;
    const get = api.storage.local.get.bind(api.storage.local);
    globalThis.restoreGet = () => { api.storage.local.get = get; };
    api.storage.local.get = async key => {
      if (key === "dsh:http://localhost:7012") throw Error("read failed");
      return get(key);
    };
    ${click};
    ${waitFor("on")};
  `);
  const hooked = () => page.evaluate(() => Storage.prototype.setItem !== original);
  assert.equal(await hooked(), true);
  assert.match(result, /최적화 켜짐/);
  assert.match(result, /다음 방문 설정을 확인할 수 없습니다/);
  assert.doesNotMatch(result, /이 주소에서 기억/);
  const stopped = await evaluatePopup(`
    const api = globalThis.browser ?? chrome;
    const execute = api.scripting.executeScript.bind(api.scripting);
    globalThis.restoreGet();
    api.scripting.executeScript = async options => {
      if (options.args?.[1] === "build") throw Error("build unavailable");
      return execute(options);
    };
    ${click};
    ${waitFor("off")};
  `);
  assert.equal(await hooked(), false);
  assert.match(stopped, /이 탭 초안 최적화/);
  assert.match(stopped, /다음 방문 설정을 확인할 수 없습니다/);
});

test("Firefox ZIP enables DSH on loopback and restores native methods on stop", async (t) => {
  const { send, page, evaluate, navigate, origin, options, run } =
    await openFirefox(t);
  await navigate(page, origin + "/");
  await run("(" + fixture + ")()");
  const { context } = await send("browsingContext.create", {
    type: "tab",
    background: true,
  });
  await navigate(context, options.replace("options.html", "popup.html"));
  const panel = (expr) => evaluate(context, expr);
  const check = async (value) => {
    await panel("(async()=>{" + waitFor(value) + "})()");
    assert.equal(await panel(state), value);
  };
  await check("off");
  await panel(click);
  await check("on");
  await send("input.performActions", {
    context: page,
    actions: [
      {
        type: "key",
        id: "typing",
        actions: ["a", "b", "c"].flatMap((value) => [
          { type: "keyDown", value },
          { type: "keyUp", value },
        ]),
      },
    ],
  });
  assert.equal(await run("writes"), 1);
  assert.equal(await run('text.endsWith("abc")'), true);
  await panel(click);
  await check("off");
  assert.equal(
    await run(
      "Storage.prototype.setItem===original && JSON.parse(localStorage.getItem(key)).draft.text===text && writes===2",
    ),
    true,
  );
});

test("Chromium enables the exact alpha asset on a loopback origin", async (t) => {
  const { evaluatePopup, page } = await openPopup(t, async (page) => {
    await page.route("http://127.0.0.1:7013/", (route) =>
      route.fulfill({ contentType: "text/html", body: "<body></body>" }),
    );
    await page.goto("http://127.0.0.1:7013/");
    await page.evaluate(fixture, "/assets/index-DhkunP1Z.js");
  });
  assert.match(await evaluatePopup(waitFor("off")), /이 탭 초안 최적화/);
  assert.match(await evaluatePopup(click + ";" + waitFor("on")), /최적화 켜짐/);
  assert.equal(
    await page.evaluate(() => Storage.prototype.setItem !== original),
    true,
  );
});

test("Chromium merges one trusted emoji but saves a compound input immediately", async (t) => {
  const { evaluatePopup, page } = await openPopup(t, async (page) => {
    await page.route("http://localhost:7015/", route =>
      route.fulfill({ contentType: "text/html", body: "<body></body>" }));
    await page.goto("http://localhost:7015/");
    await page.evaluate(fixture);
  });
  await evaluatePopup(waitFor("off"));
  await evaluatePopup(click + ";" + waitFor("on"));
  await page.locator("div").focus();
  await page.keyboard.insertText("😀");
  assert.equal(await page.evaluate(() => writes), 1);
  await page.keyboard.insertText("👨‍💻");
  assert.deepEqual(await page.evaluate(() => [
    writes, JSON.parse(localStorage.getItem(key)).draft.text.slice(5000),
  ]), [2, "😀👨‍💻"]);
});

test("DSH captures trusted input when an earlier window listener saves", async (t) => {
  const { evaluatePopup, page } = await openPopup(t, async (page) => {
    await page.route("http://localhost:7015/", route =>
      route.fulfill({ contentType: "text/html", body: "<body></body>" }));
    await page.goto("http://localhost:7015/");
    await page.evaluate(fixture);
    await page.evaluate(() => {
      const editor = document.querySelector("div");
      const saveText = editor.oninput;
      window.addEventListener("input", e => {
        if (e.inputType === "insertText") saveText(e);
      }, true);
      editor.oninput = null;
    });
  });
  await evaluatePopup(waitFor("off"));
  await evaluatePopup(click + ";" + waitFor("on"));
  await page.locator("div").focus();
  await page.keyboard.type("abc");
  assert.equal(await page.evaluate(() => writes), 1);
  await page.keyboard.press("Enter");
  assert.deepEqual(await page.evaluate(() => [
    writes, JSON.parse(localStorage.getItem(key)).draft.text.slice(-3)
  ]), [2, "abc"]);
});

test("DSH popup explains short drafts and external conflicts without exposing text", async (t) => {
  const { evaluatePopup, page } = await openPopup(t, async (page) => {
    await page.route("http://localhost:7014/", (route) =>
      route.fulfill({ contentType: "text/html", body: "<body></body>" }),
    );
    await page.goto("http://localhost:7014/");
    await page.evaluate(fixture);
  });
  await evaluatePopup(waitFor("off"));
  await evaluatePopup(click + ";" + waitFor("on"));
  await page.evaluate(() => {
    window.text = "private";
    window.save();
  });
  await page.locator("div").focus();
  await page.keyboard.type("a");
  const refresh = "document.querySelector('#retry').click();";
  const short = await evaluatePopup(
    refresh +
      "for (let i=0;i<100 && !document.querySelector('#dsh-web small').textContent.includes('짧은');i++) await new Promise(r=>setTimeout(r,30))",
  );
  assert.match(short, /짧은 초안 · 즉시 저장/);
  assert.doesNotMatch(short, /private|dsh\.conversation/);
  await page.evaluate(() => {
    window.text = "x".repeat(5000);
    window.save();
    document.querySelector("div").addEventListener(
      "input",
      () => {
        original.call(localStorage, key, "external");
      },
      { once: true },
    );
  });
  await page.keyboard.type("z");
  await page.evaluate(() => window.dispatchEvent(new Event("blur")));
  const conflict = await evaluatePopup(refresh + waitFor("failed"));
  assert.match(conflict, /충돌/);
  assert.doesNotMatch(conflict, /external|dsh\.conversation/);
  assert.equal(
    await page.evaluate(() => localStorage.getItem(key)),
    "external",
  );
  await evaluatePopup(click + ";" + waitFor("off"));
  assert.equal(
    await page.evaluate(() => Storage.prototype.setItem === original),
    true,
  );
});

test("a known DSH build with no matching composer offers no activation", async (t) => {
  const { evaluatePopup, page } = await openPopup(t, async (page) => {
    await page.route("http://localhost:7015/", (route) =>
      route.fulfill({ contentType: "text/html", body: "<body></body>" }),
    );
    await page.goto("http://localhost:7015/");
    await page.evaluate(fixture);
    await page.locator("div").evaluate((el) => el.remove());
  });
  const text = await evaluatePopup(waitFor("unsupported"));
  assert.match(text, /입력창을 확인/);
  assert.doesNotMatch(text, /이 탭 초안 최적화/);
  assert.equal(
    await page.evaluate(() => Storage.prototype.setItem === original),
    true,
  );
});

// Run the packaged MAIN function in two independent windows. The toolbar's
// activeTab grant itself cannot be active for both windows at the same time.
async function windows(t) {
  const ctx = await chromium.launchPersistentContext("", {
    channel: "chromium",
    headless: true,
  });
  t.after(() => ctx.close());
  const a = ctx.pages()[0];
  const cdp = await ctx.browser().newBrowserCDPSession();
  const opened = ctx.waitForEvent("page");
  await cdp.send("Target.createTarget", {
    url: "about:blank",
    newWindow: true,
  });
  const b = await opened;
  const script = await readFile(".output/chrome-mv3/chunks/dsh-web.js", "utf8");
  const control = script;
  for (const tab of [a, b]) {
    await tab.route("http://localhost:7016/", (route) =>
      route.fulfill({ contentType: "text/html", body: "<body></body>" }),
    );
    await tab.goto("http://localhost:7016/");
    await tab.evaluate(fixture);
    await tab.addScriptTag({ content: control });
    await tab.evaluate(() => {
      window.dshControl = window.__smsDshInit;
      window.nativeRead = Storage.prototype.getItem;
    });
  }
  return [a, b];
}
const command = (tab, cmd) =>
  tab.evaluate((op) => window.dshControl(location.origin, op), cmd);
const hooked = (tab) =>
  tab.evaluate(() => Storage.prototype.setItem !== original);

test("DSH two windows race 100 times with one adjusting writer and native fallback", async (t) => {
  const tabs = await windows(t);
  for (let i = 0; i < 100; i++) {
    const results = await Promise.all(tabs.map((tab) => command(tab, "start")));
    assert.deepEqual([...results].sort(), ["busy", "on"]);
    assert.deepEqual(
      await Promise.all(tabs.map(hooked)),
      results.map((x) => x === "on"),
    );
    const owner = tabs[results.indexOf("on")];
    const other = tabs[results.indexOf("busy")];
    if (!i) {
      await other.evaluate(() => save());
      assert.equal(await other.evaluate(() => writes), 2);
    }
    assert.equal(await command(owner, "stop"), "off");
    assert.equal(await hooked(owner), false);
  }
  assert.equal(await command(tabs[0], "start"), "on");
  await tabs[0].close();
  await tabs[1].waitForFunction(
    async () =>
      !(await navigator.locks.query()).held.some(
        (l) => l.name === "save-my-ssd.dsh",
      ),
  );
  assert.equal(await command(tabs[1], "start"), "on");
  assert.equal(await command(tabs[1], "stop"), "off");
});

test("DSH discards pending saves on real cross-window writes, removal and clear", async (t) => {
  const [a, b] = await windows(t);
  await a.bringToFront();
  for (const action of ["set", "remove", "clear"]) {
    await a.evaluate(() => {
      window.text = "x".repeat(5000);
      save();
    });
    assert.equal(await command(a, "start"), "on");
    await a.locator("div").focus();
    await a.keyboard.type("z");
    assert.equal(await command(a, "info"), "adjusted");
    const before = await a.evaluate(() => writes);
    await b.evaluate((op) => {
      if (op === "clear") localStorage.clear();
      else if (op === "remove") localStorage.removeItem(key);
      else localStorage.setItem(key, "elsewhere");
    }, action);
    await a.waitForFunction(
      () => window.__smsDshWeb1(false, true) === "conflict",
    );
    assert.equal(await command(b, "start"), "on");
    assert.equal(await command(a, "stop"), "off");
    assert.equal(await command(a, "stop"), "off");
    assert.equal(await command(b, "stop"), "off");
    await delay(750);
    assert.equal(await a.evaluate(() => writes), before);
    assert.equal(
      await a.evaluate(() => localStorage.getItem(key)),
      action === "set" ? "elsewhere" : null,
    );
    assert.ok((await a.locator("div").textContent()).endsWith("z"));
  }
  await a.evaluate(() => save());
  assert.equal(await command(a, "start"), "on");
  await a.keyboard.type("b");
  await b.evaluate(() => localStorage.setItem("unrelated", "ok"));
  assert.equal(await command(a, "info"), "adjusted");
  const count = await a.evaluate(() => writes);
  await a.evaluate(() =>
    window.dispatchEvent(
      new PageTransitionEvent("pagehide", { persisted: true }),
    ),
  );
  assert.equal(await hooked(a), false);
  assert.equal(await a.evaluate(() => writes), count + 1);
  assert.equal(
    await a.evaluate(
      () => JSON.parse(localStorage.getItem(key)).draft.text === text,
    ),
    true,
  );
  assert.equal(await command(b, "start"), "on");
  await a.evaluate(() =>
    window.dispatchEvent(
      new PageTransitionEvent("pageshow", { persisted: true }),
    ),
  );
  assert.equal(await command(a, "start"), "busy");
  assert.equal(await command(b, "stop"), "off");
  assert.equal(await command(a, "start"), "on");
  assert.equal(await command(a, "stop"), "off");
  await delay(750);
  assert.equal(await a.evaluate(() => writes), count + 1);
});

test("Firefox ZIP keeps native saves while a second window holds the lock and retries after release", async (t) => {
  const { send, page, evaluate, navigate, origin, options, run } =
    await openFirefox(t);
  await navigate(page, origin + "/");
  await run("(" + fixture + ")()");
  const { context: other } = await send("browsingContext.create", {
    type: "window",
    background: true,
  });
  await navigate(other, origin + "/");
  await evaluate(
    other,
    `new Promise(ready => {
    window.held=navigator.locks.request("save-my-ssd.dsh",()=>new Promise(done=>{
      window.release=done; ready(true);
    }));
  })`,
  );
  await send("browsingContext.activate", { context: page });
  const { context } = await send("browsingContext.create", {
    type: "tab",
    background: true,
  });
  await navigate(context, options.replace("options.html", "popup.html"));
  const panel = (expr) => evaluate(context, expr);
  await panel("(async()=>{" + waitFor("off") + "})()");
  assert.equal(await panel(state), "off");
  await panel(click);
  await panel(
    `(async()=>{for(let i=0;i<100 && !document.querySelector('#dsh-web small').textContent;i++)await new Promise(r=>setTimeout(r,30))})()`,
  );
  assert.match(
    await panel("document.querySelector('#dsh-web small').textContent"),
    /다른 창/,
  );
  assert.equal(await run("Storage.prototype.setItem===original"), true);
  await evaluate(other, "release();held");
  await panel(click);
  await panel("(async()=>{" + waitFor("on") + "})()");
  assert.equal(await panel(state), "on");
  assert.equal(await run("Storage.prototype.setItem===original"), false);
  await panel(click);
  await panel("(async()=>{" + waitFor("off") + "})()");
  assert.equal(
    await evaluate(
      other,
      'navigator.locks.request("save-my-ssd.dsh",{ifAvailable:true},lock=>!!lock)',
    ),
    true,
  );
});

const remember = "document.querySelector('#dsh-web .remember').click();";
test("DSH reconciles a lost reply after the worker remembers and activates", async t => {
  const dir = await mkdtemp(join(tmpdir(), "sms-dsh-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  await cp(".output/chrome-mv3", dir, { recursive: true });
  const path = join(dir, "manifest.json");
  const manifest = JSON.parse(await readFile(path, "utf8"));
  manifest.host_permissions = ["http://localhost/*"];
  await writeFile(path, JSON.stringify(manifest));
  const { page, evaluatePopup } = await openPopup(t, async tab => {
    await tab.route("http://localhost:7012/", route =>
      route.fulfill({ contentType: "text/html", body: "<body></body>" }));
    await tab.goto("http://localhost:7012/");
    await tab.evaluate(fixture);
  }, dir);
  await evaluatePopup(waitFor("off"));
  const text = await evaluatePopup(`
    const runtime = (globalThis.browser ?? chrome).runtime;
    const send = runtime.sendMessage.bind(runtime);
    runtime.sendMessage = async msg => {
      const result = await send(msg);
      if (msg.type === "dsh" && msg.asset && result) {
        globalThis.replyLost = true;
        throw Error("response channel closed");
      }
      return result;
    };
    ${remember}
    while (document.querySelector('#dsh-web .remember').disabled)
      await new Promise(r => setTimeout(r, 20));
  `, 5000);
  assert.equal(await evaluatePopup("return globalThis.replyLost"), true);
  assert.equal(await page.evaluate(() => Storage.prototype.setItem !== original), true);
  assert.match(text, /최적화 켜짐/);
  assert.match(text, /이 주소 기억 해제/);
  assert.doesNotMatch(text, /주소 설정 실패/);
  assert.match(await evaluatePopup(click + ";" + waitFor("off")), /이 탭 초안 최적화/);
  assert.equal(await page.evaluate(() => Storage.prototype.setItem === original), true);
});

test("DSH reports a retained host grant when removal returns false after forgetting", async t => {
  const dir = await mkdtemp(join(tmpdir(), "sms-dsh-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  await cp(".output/chrome-mv3", dir, { recursive: true });
  const path = join(dir, "manifest.json");
  const manifest = JSON.parse(await readFile(path, "utf8"));
  manifest.host_permissions = ["http://localhost/*"];
  await writeFile(path, JSON.stringify(manifest));
  const { page, evaluatePopup } = await openPopup(t, async tab => {
    await tab.route("http://localhost:7012/", route =>
      route.fulfill({ contentType: "text/html", body: "<body></body>" }));
    await tab.goto("http://localhost:7012/");
    await tab.evaluate(fixture);
  }, dir);
  await evaluatePopup(waitFor("off"));
  assert.match(await evaluatePopup(remember + waitFor("on")), /이 주소 기억 해제/);
  const text = await evaluatePopup(`
    const runtime = (globalThis.browser ?? chrome).runtime;
    const send = runtime.sendMessage.bind(runtime);
    runtime.sendMessage = async msg => {
      const result = await send(msg);
      if (msg.type !== "dsh" || msg.asset !== null) return result;
      globalThis.forgetRequested = true;
      return false;
    };
    ${remember}
    while(document.querySelector('#dsh-web .remember').disabled) await new Promise(r=>setTimeout(r,20));
  `, 5000);
  assert.equal(await evaluatePopup("return globalThis.forgetRequested"), true);
  assert.equal(await page.evaluate(() => Storage.prototype.setItem === original), true);
  assert.equal(await evaluatePopup("return JSON.stringify(await chrome.storage.local.get('dsh:http://localhost:7012'))"), "{}");
  assert.match(text, /이 주소에서 기억/);
  assert.match(text, /브라우저의 사이트 권한을 확인하세요/);
});

for (const action of ["stop", "forget"]) {
  for (const failure of ["storage", "conflict"]) {
    test(`DSH popup keeps the final ${failure} warning on ${action}`, async t => {
      const { page, evaluatePopup } = await openPopup(t, async tab => {
        await tab.route("http://localhost:7016/", route =>
          route.fulfill({ contentType: "text/html", body: "<body></body>" }));
        await tab.goto("http://localhost:7016/");
        await tab.evaluate(fixture);
        await tab.evaluate(() => {
          const write = window.original;
          window.original = Storage.prototype.setItem = function (...args) {
            if (window.full) throw new DOMException("quota", "QuotaExceededError");
            return write.apply(this, args);
          };
        });
        await tab.clock.install({ time: new Date("2026-01-01T00:00:00Z") });
        await tab.clock.pauseAt(new Date("2026-01-01T00:01:00Z"));
      });
      await evaluatePopup(waitFor("off"));
      const key = "dsh:http://localhost:7016";
      if (action === "forget") {
        await evaluatePopup(`await chrome.storage.local.set({"${key}":"/assets/index-DhwETCdw.js"})`);
      }
      await evaluatePopup(click + ";" + waitFor("on"));
      await page.keyboard.type("a");
      const original = await page.evaluate(failure => {
        if (failure === "storage") window.full = true;
        else window.original.call(localStorage, window.key, "external");
        return localStorage[window.key];
      }, failure);
      assert.equal(await page.evaluate(() => window.__smsDshWeb1(false, true)), "adjusted");
      const text = await evaluatePopup((action === "stop" ? click + ";" : remember) +
        "while(document.querySelector('#dsh-web .remember').disabled && !document.querySelector('#dsh-web button').hidden) await new Promise(r=>setTimeout(r,20));", 5000);
      assert.match(text, failure === "storage" ? /저장 실패 · 초안을 복사하세요/ : /초안 변경 · 충돌/);
      assert.doesNotMatch(text, /external|dsh\.conversation/);
      assert.equal(await page.evaluate(() => Storage.prototype.setItem === window.original), true);
      assert.equal(await page.evaluate(() => localStorage.getItem(window.key)), original);
      if (action === "forget")
        assert.equal(await evaluatePopup(`return JSON.stringify(await chrome.storage.local.get("${key}"))`), "{}");
      assert.match(await evaluatePopup(click + ";" + waitFor("off")), /이 탭 초안 최적화/);
      assert.equal(await page.evaluate(() => Storage.prototype.setItem === window.original), true);
    });
  }
}

test("forgetting DSH from a manually started tab stops that writer after another tab remembers", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "sms-dsh-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  await cp(".output/chrome-mv3", dir, { recursive: true });
  const path = join(dir, "manifest.json");
  const manifest = JSON.parse(await readFile(path, "utf8"));
  manifest.host_permissions = ["http://localhost/*"];
  await writeFile(path, JSON.stringify(manifest));
  const address = "http://localhost:7012/";
  const first = await openPopup(t, async (page, ctx) => {
    await ctx.route(address + "**", route =>
      route.fulfill({ contentType: "text/html", body: "<body></body>" }),
    );
    await page.goto(address);
    await page.evaluate(fixture);
  }, dir);
  await first.evaluatePopup(waitFor("off"));
  assert.match(await first.evaluatePopup(click + ";" + waitFor("on")), /최적화 켜짐/);
  // Another port uses the same browser host permission.
  assert.equal(await first.evaluatePopup(
    "return chrome.runtime.sendMessage({type:'set-mode',origin:'http://localhost:7099',mode:'diagnose'})"
  ), true);
  await first.close();
  const other = await first.ctx.newPage();
  await other.goto(address + "?second");
  await other.evaluate(fixture);
  const session = await first.ctx.browser().newBrowserCDPSession();
  const second = await openAction(other, first.ctx, session, new URL(first.url).hostname);
  await second.evaluatePopup(waitFor("off"));
  assert.match(await second.evaluatePopup(remember +
    "while(document.querySelector('#dsh-web .remember').disabled) await new Promise(r=>setTimeout(r,30));"
  ), /다른 창에서 조정 중/);
  await second.close();
  await first.page.bringToFront();
  const manual = await first.reopen();
  assert.match(await manual.evaluatePopup(waitFor("on")), /이 주소 기억 해제/);
  assert.match(await manual.evaluatePopup(remember + waitFor("off")), /이 탭 초안 최적화/);
  assert.equal(
    await manual.evaluatePopup("return JSON.stringify(await chrome.storage.local.get('dsh:http://localhost:7012'))"),
    "{}",
  );
  await first.page.waitForFunction(() => Storage.prototype.setItem === original, null, { timeout: 2000 });
  assert.equal(await first.page.evaluate(async () =>
    navigator.locks.request("save-my-ssd.dsh", { ifAvailable: true }, lock => !!lock)
  ), true);
});

test("Chromium resumes only the approved DSH address and build across 20 reloads", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "sms-dsh-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  await cp(".output/chrome-mv3", dir, { recursive: true });
  const path = join(dir, "manifest.json"),
    manifest = JSON.parse(await readFile(path, "utf8"));
  manifest.host_permissions = ["http://localhost/*"];
  await writeFile(path, JSON.stringify(manifest));
  const address = "http://localhost:7012/";
  let asset = "/assets/index-DhkunP1Z.js";
  const popup = await openPopup(
    t,
    async (page) => {
      await page.route("http://localhost:*/**", (route) =>
        route.fulfill({
          contentType: "text/html",
          body:
            "<body><script>(" +
            fixture +
            ")(" +
            JSON.stringify(asset) +
            ")</script></body>",
        }),
      );
      await page.goto(address);
    },
    dir,
  );
  const { page, evaluatePopup } = popup;
  await evaluatePopup(waitFor("off"));
  assert.match(await evaluatePopup(remember + waitFor("on")), /최적화 켜짐/);
  await popup.close();
  const active = () =>
    page.waitForFunction(() => Storage.prototype.setItem !== original, null, {
      timeout: 4000,
    });
  const inactive = async () => {
    await delay(500);
    assert.equal(
      await page.evaluate(() => Storage.prototype.setItem === original),
      true,
    );
  };
  for (let i = 0; i < 20; i++) {
    await page.reload();
    await active();
  }
  await page.goto("http://localhost:7013/");
  await inactive();
  asset = "/assets/index-DhwETCdw.js";
  await page.goto(address);
  await inactive();
  const changed = await popup.reopen();
  assert.match(await changed.evaluatePopup(waitFor("off")), /빌드 변경/);
  await changed.close();
  asset = "/assets/other-app.js";
  await page.reload();
  await inactive();
  const unknown = await popup.reopen();
  assert.doesNotMatch(
    await unknown.evaluatePopup("await new Promise(r=>setTimeout(r,300))"),
    /DSH Web/,
  );
  await unknown.close();
  asset = "/assets/index-DhkunP1Z.js";
  await page.reload();
  await active();
  const again = await popup.reopen();
  await again.evaluatePopup(waitFor("on"));
  assert.equal(
    await again.evaluatePopup(
      "return chrome.runtime.sendMessage({type:'set-mode',origin:'http://localhost:7099',mode:'diagnose'})",
    ),
    true,
  );
  assert.match(
    await again.evaluatePopup(remember + waitFor("off")),
    /이 탭 초안 최적화/,
  );
  await again.close();
  await inactive();
  await page.reload();
  await inactive();
});
test("Firefox ZIP resumes and forgets DSH on its exact loopback address", async (t) => {
  const { send, page, evaluate, navigate, origin, options, run } =
    await openFirefox(t);
  const visit = async () => {
    await navigate(page, origin + "/");
    await run("(" + fixture + ")()");
  };
  await visit();
  const { context } = await send("browsingContext.create", {
    type: "tab",
    background: true,
  });
  const toggle = async (before, after) => {
    await navigate(context, options.replace("options.html", "popup.html"));
    await evaluate(context, "(async()=>{" + waitFor(before) + "})()");
    assert.equal(await evaluate(context, state), before);
    await evaluate(context, "window.onclick=()=>{" + remember + "};void 0");
    await send("input.performActions", {
      context,
      actions: [
        {
          type: "pointer",
          id: "mouse",
          actions: [
            { type: "pointerMove", x: 5, y: 5 },
            { type: "pointerDown", button: 0 },
            { type: "pointerUp", button: 0 },
          ],
        },
      ],
    });
    await evaluate(context, "(async()=>{" + waitFor(after) + "})()");
    assert.equal(
      await evaluate(context, state),
      after,
      await evaluate(context, "document.querySelector('#dsh-web').innerText"),
    );
  };
  await toggle("off", "on");
  await visit();
  await run(
    "(async()=>{for(let i=0;i<100&&Storage.prototype.setItem===original;i++)await new Promise(r=>setTimeout(r,30))})()",
  );
  assert.equal(await run("Storage.prototype.setItem===original"), false);
  await toggle("on", "off");
  await delay(300);
  assert.equal(await run("Storage.prototype.setItem===original"), true);
  await visit();
  await delay(500);
  assert.equal(await run("Storage.prototype.setItem===original"), true);
});
