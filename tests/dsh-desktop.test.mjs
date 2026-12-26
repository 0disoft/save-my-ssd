import test from "node:test";
import assert from "node:assert/strict";
import { runInNewContext } from "node:vm";
import { buildClient } from "../scripts/dsh-plugin.mjs";

const code = await buildClient();
function load(origin = "dsh-app://app", asset = "index-DhwETCdw.js") {
  const react = {
    useSyncExternalStore: (_, read) => read(),
    createElement: (name, props, text) => ({ name, ...props, text }),
  };
  let plugin, render, dispose;
  class Storage {
    getItem() {
      return null;
    }
    setItem() {
      throw Error("quota");
    }
    removeItem() {}
    clear() {}
  }
  const localStorage = new Storage();
  const window = new EventTarget();
  const document = Object.assign(new EventTarget(), {
    scripts: [
      {
        src: origin + "/assets/" + asset,
      },
    ],
    querySelectorAll: () => [{}],
  });
  window.__ModuleLoader__ = {
    load({ id, factory }) {
      assert.equal(id, "@0disoft/dsh-save-my-ssd");
      plugin = factory((dep) => {
        assert.equal(dep, "react");
        return react;
      });
    },
  };
  const original = Storage.prototype.setItem;
  runInNewContext(code, {
    window,
    top: window,
    document,
    location: { origin, pathname: "/" },
    navigator: { language: "ko" },
    Storage,
    localStorage,
    AbortController,
  });
  plugin.apply({
    effect: (fn) => {
      dispose = fn();
    },
    slots: {
      inject(slot, fn) {
        assert.equal(slot, "conversation.input.right");
        fn();
      },
      register(slot, component) {
        assert.equal(slot.id, "save-my-ssd");
        render = component;
      },
    },
  });
  return { render, dispose, localStorage, original };
}

test("desktop plugin ignores browsers and rejects unknown builds", () => {
  assert.equal(load("http://localhost").render, undefined);
  const { render, localStorage, original } = load(undefined, "unknown.js");
  render().onClick();
  assert.equal(render()["data-sms-dsh"], "unsupported");
  assert.equal(localStorage.setItem, original);
});

test("desktop plugin exposes a storage failure and restores methods on reset and disposal", () => {
  const { render, dispose, localStorage, original } = load();
  assert.equal(localStorage.setItem, original);
  render().onClick();
  assert.equal(render()["aria-pressed"], true);
  assert.throws(
    () => localStorage.setItem("dsh.conversation.one", "{}"),
    /quota/,
  );
  assert.equal(render()["data-sms-dsh"], "failed");
  assert.equal(render()["data-reason"], "storage");
  assert.match(render().title, /저장 실패/);
  assert.equal(render().text, "SSD 저장 실패");
  render().onClick();
  assert.equal(render()["data-sms-dsh"], "off");
  assert.equal(localStorage.setItem, original);
  render().onClick();
  assert.notEqual(localStorage.setItem, original);
  dispose();
  assert.equal(localStorage.setItem, original);
});

test("desktop plugin accepts the exact 0.4 alpha entry and rejects lookalikes", () => {
  const { render, dispose, localStorage, original } = load(
    undefined,
    "index-DhkunP1Z.js",
  );
  render().onClick();
  assert.equal(render()["data-sms-dsh"], "on");
  assert.notEqual(localStorage.setItem, original);
  dispose();
  assert.equal(localStorage.setItem, original);
  const other = load(undefined, "index-DhkunP1Z.js.bak");
  other.render().onClick();
  assert.equal(other.render()["data-sms-dsh"], "unsupported");
});
