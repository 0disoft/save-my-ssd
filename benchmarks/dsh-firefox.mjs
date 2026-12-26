import { openFirefox } from "../tests/firefox.mjs";
import assert from "node:assert/strict";
import { setTimeout as sleep } from "node:timers/promises";

// Use Firefox's real ZIP and extension popup document in an isolated profile.
export async function checkFirefox(url, installMeter, asset) {
  let close, engine;
  try {
    const { send, page, run, navigate, options, evaluate } = await openFirefox({
      after(fn) {
        close = fn;
      },
      diagnostic(line) {
        engine = line;
      },
    });
    await navigate(page, url);
    const box = "document.querySelector('[data-composer-input=true]')";
    const wait = async (test, label) => {
      for (let i = 0; i < 120; i++) {
        if (await test()) return;
        await sleep(100);
      }
      throw Error("Firefox DSH: " + label);
    };
    await wait(() => run("!!" + box), "editor missing");
    await sleep(1500);
    await run(
      "Array.from(document.querySelectorAll('button')).find(e=>e.textContent.trim()==='Continue')?.click()",
    );
    await sleep(1500);
    assert.equal(
      await run(
        "Array.from(document.scripts).some(s => s.src === location.origin + " +
          JSON.stringify(asset) +
          ")",
      ),
      true,
    );
    await run("(" + installMeter + ")()");
    await run(box + ".focus()");
    await send("input.performActions", {
      context: page,
      actions: [
        {
          type: "key",
          id: "typing",
          actions: [
            { type: "keyDown", value: "x" },
            { type: "keyUp", value: "x" },
          ],
        },
      ],
    });
    await sleep(400);
    await wait(
      () => run("smsMeter.snapshot('x').storedMatch"),
      "initial character not persisted",
    );
    await run("smsMeter.seedText()");
    await send("browsingContext.reload", { context: page, wait: "complete" });
    await wait(
      () => run(box + "?.textContent==='x'.repeat(10240)"),
      "seed not restored",
    );
    await run("(" + installMeter + ")()");
    await run(
      box +
        ".focus();document.getSelection().selectAllChildren(" +
        box +
        ");document.getSelection().collapseToEnd()",
    );
    const { context } = await send("browsingContext.create", {
      type: "tab",
      background: true,
    });
    await navigate(context, options.replace("options.html", "popup.html"));
    const popup = (expr) => evaluate(context, expr);
    const toggle = () =>
      popup("document.querySelector('#dsh-web button').click()");
    const check = (value) =>
      wait(
        () =>
          popup(
            "document.querySelector('#dsh-web')?.dataset.state==='" +
              value +
              "'",
          ),
        "state " + value,
      );
    await check("off");
    async function type(prefix) {
      await run(box + ".focus();smsMeter.reset()");
      const marker = "abcdefghijkl";
      await send("input.performActions", {
        context: page,
        actions: [
          {
            type: "key",
            id: "typing",
            actions: [...marker].flatMap((value) => [
              { type: "keyDown", value },
              { type: "keyUp", value },
              { type: "pause", duration: 15 },
            ]),
          },
        ],
      });
      await sleep(1100);
      const data = JSON.parse(
        await run(
          "JSON.stringify({...smsMeter.snapshot('x'.repeat(10240)+'" +
            prefix +
            marker +
            "'),...smsMeter.row})",
        ),
      );
      assert.ok(data.storedMatch && data.editorMatch);
      assert.equal(data.inputs, 12);
      assert.equal(data.failures, 0);
      return { writes: data.writes, bytes: data.valueBytes };
    }
    const control = await type("");
    assert.equal(control.writes, 12);
    await toggle();
    await check("on");
    const active = await type("abcdefghijkl");
    assert.ok(
      active.writes > 0 &&
        active.bytes > 0 &&
        active.bytes * 4 <= control.bytes,
    );
    await toggle();
    await check("off");
    const restored = await type("abcdefghijklabcdefghijkl");
    assert.equal(restored.writes, 12);
    return { engine, control, active, restored };
  } finally {
    await close?.();
  }
}
