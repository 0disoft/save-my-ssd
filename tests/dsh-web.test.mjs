import test from "node:test";
import assert from "node:assert/strict";
import { openFirefox } from "./firefox.mjs";
import { openPopup } from "./chromium.mjs";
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
