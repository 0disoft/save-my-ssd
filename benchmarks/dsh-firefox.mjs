import { cadence, typeAtDeadlines } from "./dsh-cadence.mjs";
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
    await wait(() => run(
      "(() => { const el = " + box + "; if (!el?.isContentEditable || !el.getClientRects().length) return false;" +
      "el.focus(); return document.activeElement === el && el.dataset.phase === 'plain'; })()"
    ), "initial plain editor focus");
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
    ).catch(async error => {
      const state = await run("JSON.stringify({ ...smsMeter.snapshot('x'), inputs: smsMeter.row.inputs, writes: smsMeter.row.writes })");
      throw new Error(error.message + " " + state, {cause: error});
    });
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
    const before = [],
      after = [];
    const replace = async (expr) => {
      await run(box + ".focus()");
      await send("input.performActions", {
        context: page,
        actions: [
          {
            type: "key",
            id: "typing",
            actions: [
              { type: "keyDown", value: "\uE009" },
              { type: "keyDown", value: "a" },
              { type: "keyUp", value: "a" },
              { type: "keyUp", value: "\uE009" },
            ],
          },
        ],
      });
      await sleep(120);
      assert.equal(
        await run("document.execCommand('insertText',false," + expr + ")"),
        true,
      );
      await sleep(350);
      if (!(await run("smsMeter.snapshot(" + expr + ").storedMatch")))
        console.log(
          await run(
            "JSON.stringify([smsMeter.snapshot(" +
              expr +
              ")," +
              box +
              ".textContent.length])",
          ),
        );
      await wait(
        () =>
          run(
            "smsMeter.snapshot(" +
              expr +
              ").storedMatch && smsMeter.snapshot(" +
              expr +
              ").editorMatch",
          ),
        "replace " + expr,
      );
    };
    const snapshot = async (name, expected) => {
      const row = JSON.parse(
        await run(
          "JSON.stringify({...smsMeter.snapshot(" +
            expected +
            "),...smsMeter.row})",
        ),
      );
      assert.ok(row.storedMatch && row.editorMatch, name + " mismatch");
      assert.equal(row.failures, 0);
      const {
        storedMatch,
        editorMatch,
        failures,
        inputs,
        writes,
        valueBytes,
        storedLength,
        compositions,
      } = row;
      return {
        name,
        timeline: row.timeline,
        storedMatch,
        editorMatch,
        failures,
        inputs,
        writes,
        valueBytes,
        storedLength,
        compositions,
      };
    };
    const keys = async (text, gaps) =>
      typeAtDeadlines(text, gaps, value => send("input.performActions", {
        context: page,
        actions: [{
          type: "key",
          id: "typing",
          actions: [{ type: "keyDown", value }, { type: "keyUp", value }],
        }],
      }));
    const openPanel = async () => {
      await navigate(context, options.replace("options.html", "popup.html"));
      await check("off");
    };
    for (const rows of [before, after]) {
      const enabled = rows === after;
      if (enabled) {
        await toggle();
        await check("on");
      }
      // BiDi supports DOM composition events and real Korean keys, not a system IME.
      await replace("'a'");
      await run(`(()=>{const el=${box};el.focus();document.getSelection().selectAllChildren(el);document.getSelection().collapseToEnd();smsMeter.reset();
        el.dispatchEvent(new CompositionEvent('compositionstart',{bubbles:true}));

        el.dispatchEvent(new InputEvent('input',{bubbles:true,isComposing:true,data:'ㅎ',inputType:'insertCompositionText'}));
        el.dispatchEvent(new CompositionEvent('compositionend',{bubbles:true,data:''}));})()`);
      await sleep(150);
      await keys("한글", [90]);
      await sleep(1100);
      console.log(
        "ime",
        await run(
          "JSON.stringify([smsMeter.snapshot('a한글')," +
            box +
            ".textContent.length,smsMeter.row.compositions])",
        ),
      );
      rows.push(await snapshot("ime", "'a한글'"));
      await replace("'reload-marker'");
      await send("browsingContext.reload", { context: page, wait: "complete" });
      await wait(() => run(box + "?.textContent==='reload-marker'"), "reload");
      await run("(" + installMeter + ")()");
      await openPanel();
      if (enabled) {
        await toggle();
        await check("on");
      }
      await run(
        box +
          ".focus();document.getSelection().selectAllChildren(" +
          box +
          ");document.getSelection().collapseToEnd()",
      );
      await keys("!", [15]);
      await sleep(1100);
      rows.push(await snapshot("reload", "'reload-marker!'"));
      if (!enabled) {
        await replace("'Reply with OK only.'");
        await keys("\uE007", [15]);
        await wait(
          () =>
            run(
              "document.body.innerText.includes('DSH fixture response complete')",
            ),
          "stub response",
        );
      }
      await wait(
        () => run("document.body.innerText.includes('Completed')"),
        "saved session",
      );
      await replace("'session-marker'");
      await run(
        "smsMeter.pin();Array.from(document.querySelectorAll('button')).find(b=>(b.getAttribute('aria-label')||b.innerText).trim().toLowerCase()==='new session')?.click()",
      );
      await wait(
        () =>
          run(box + "?.textContent===" + (enabled ? "'second-marker'" : "''")),
        "second session",
      );
      await replace(enabled ? "'second-marker-2'" : "'second-marker'");
      assert.equal(
        await run(
          "smsMeter.switched() && smsMeter.pinnedMatch('session-marker')",
        ),
        true,
      );
      await run(
        "Array.from(document.querySelectorAll('span,div,button')).find(e=>e.textContent.trim()==='DSH fixture response complete')?.click()",
      );
      await wait(
        () => run(box + "?.textContent==='session-marker'"),
        "session return",
      );
      await replace("'session-marker!'");
      rows.push(await snapshot("session-return", "'session-marker!'"));
      for (const size of [1024, 10240, 102400, 1048576]) {
        for (const [mode, gaps] of Object.entries(cadence)) {
          const seed = "'x'.repeat(" + size + ")";
          await replace(seed);
          await run("smsMeter.reset()");
          await keys("abcdefghijkl", gaps);
          await sleep(1100);
          const row = await snapshot(
            mode + "-" + size,
            seed + "+'abcdefghijkl'",
          );
          console.log("Firefox", enabled, row.name, row.writes, JSON.stringify(row.timeline));
          rows.splice(rows.length - 3, 0, row);
        }
      }
      if (enabled) {
        await toggle();
        await check("off");
      }
    }
    return {
      engine,
      control,
      active,
      restored,
      before,
      after,
      kind: "firefox",
    };
  } finally {
    await close?.();
  }
}
