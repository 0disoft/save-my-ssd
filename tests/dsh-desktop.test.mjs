import test from "node:test";
import assert from "node:assert/strict";
import { runInNewContext } from "node:vm";
import { buildClient } from "../scripts/dsh-plugin.mjs";

const code = await buildClient();
function load(
  origin = "dsh-app://app",
  asset = "index-DhwETCdw.js",
  locks = {
    request: async (_, options, callback) => {
      assert.equal(options.ifAvailable, true);
      return callback({});
    },
  },
) {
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
    navigator: { language: "ko", locks },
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
  return { render, dispose, localStorage, original, window };
}

test("desktop plugin ignores browsers and rejects unknown builds", async () => {
  assert.equal(load("http://localhost").render, undefined);
  const { render, localStorage, original } = load(undefined, "unknown.js");
  await render().onClick();
  assert.equal(render()["data-sms-dsh"], "unsupported");
  assert.equal(localStorage.setItem, original);
});

test("desktop plugin exposes a storage failure and restores methods on reset and disposal", async () => {
  const { render, dispose, localStorage, original } = load();
  assert.equal(localStorage.setItem, original);
  await render().onClick();
  assert.equal(render()["aria-pressed"], true);
  assert.throws(
    () => localStorage.setItem("dsh.conversation.one", "{}"),
    /quota/,
  );
  assert.equal(render()["data-sms-dsh"], "failed");
  assert.equal(render()["data-reason"], "storage");
  assert.match(render().title, /저장 실패/);
  assert.equal(render().text, "SSD 저장 실패");
  await render().onClick();
  assert.equal(render()["data-sms-dsh"], "off");
  assert.equal(localStorage.setItem, original);
  await render().onClick();
  assert.notEqual(localStorage.setItem, original);
  dispose();
  assert.equal(localStorage.setItem, original);
});

test("desktop plugin accepts the exact 0.4 alpha entry and rejects lookalikes", async () => {
  const { render, dispose, localStorage, original } = load(
    undefined,
    "index-DhkunP1Z.js",
  );
  await render().onClick();
  assert.equal(render()["data-sms-dsh"], "on");
  assert.notEqual(localStorage.setItem, original);
  dispose();
  assert.equal(localStorage.setItem, original);
  const other = load(undefined, "index-DhkunP1Z.js.bak");
  await other.render().onClick();
  assert.equal(other.render()["data-sms-dsh"], "unsupported");
});

test("desktop keeps native storage while waiting, denied or unavailable", async () => {
  for (const [locks, expected] of [
    [null, "unavailable"],
    [
      {
        request: async () => {
          throw Error("disabled");
        },
      },
      "unavailable",
    ],
    [{ request: async (_, options, callback) => callback(null) }, "busy"],
  ]) {
    const app = load(undefined, undefined, locks);
    await app.render().onClick();
    assert.equal(app.render()["data-reason"], expected);
    assert.equal(app.render()["aria-pressed"], false);
    assert.equal(app.localStorage.setItem, app.original);
    app.dispose();
  }
  const gate = Promise.withResolvers();
  let released = false;
  const app = load(undefined, undefined, {
    request: async (_, options, callback) => {
      await gate.promise;
      await callback({});
      released = true;
    },
  });
  const pending = app.render().onClick();
  assert.equal(app.localStorage.setItem, app.original);
  app.dispose();
  gate.resolve();
  await pending;
  assert.ok(released);
  assert.equal(app.localStorage.setItem, app.original);
});

test("a restored desktop window stays off and stale cleanup cannot release the new owner", async () => {
  let releases = 0,
    released;
  const app = load(undefined, undefined, {
    request: (_, options, callback) => {
      released = callback({}).then(() => {
        releases++;
      });
      return released;
    },
  });
  await app.render().onClick();
  const stale = app.window.__smsDshWeb1;
  app.window.dispatchEvent(new Event("pagehide"));
  await released;
  assert.equal(releases, 1);
  assert.equal(app.localStorage.setItem, app.original);
  assert.equal(app.render()["data-sms-dsh"], "off");
  await app.render().onClick();
  stale(true);
  assert.equal(app.window.__smsDshWeb1(false), "on");
  app.dispose();
  await released;
  assert.equal(releases, 2);
});

test("partial hook installation restores native methods and releases the lock", async () => {
  let released = false;
  const app = load(undefined, undefined, {
    request: async (_, options, callback) => {
      await callback({});
      released = true;
    },
  });
  Object.defineProperty(Object.getPrototypeOf(app.localStorage), "getItem", {
    writable: false,
  });
  await app.render().onClick();
  assert.equal(app.render()["data-sms-dsh"], "failed");
  assert.equal(app.localStorage.setItem, app.original);
  assert.equal(app.window.__smsDshWeb1, undefined);
  assert.ok(released);
  app.dispose();
});
