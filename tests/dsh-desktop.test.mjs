import test from "node:test";
import assert from "node:assert/strict";
import { runInNewContext } from "node:vm";
import { buildClient } from "../scripts/dsh-plugin.mjs";

const code = await buildClient();
class Composer {
  matches(selector) { return selector.endsWith("[data-phase=plain]"); }
}
class DraftInput extends Event {
  get target() { return new Composer(); }
  get isTrusted() { return true; }
  inputType = "insertText";
  data = "a";
}
function load(
  origin = "dsh-app://app",
  asset = "index-DhwETCdw.js",
  locks = {
    request: async (_, options, callback) => {
      assert.equal(options.ifAvailable, true);
      return callback({});
    },
  },
  form,
) {
  const react = {
    useSyncExternalStore: (_, read) => read(),
    createElement: (name, props, text) => ({ name, ...props, text }),
  };
  let plugin, render, preference;
  const cleanups = [];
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
  Object.assign(window, { setTimeout, clearTimeout });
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
    InputEvent: DraftInput,
    HTMLElement: Composer,
    performance,
    Storage,
    localStorage,
    AbortController,
    setTimeout,
  });
  plugin.apply({
    configForms: form && {
      get: (id) => {
        assert.equal(id, "save-my-ssd");
        return form;
      },
    },
    effect: (fn) => {
      cleanups.push(fn());
    },
    slots: {
      inject(slot, fn) {
        assert.equal(slot, "conversation.input.right");
        fn();
      },
      register(slot, component) {
        if (slot.id === "save-my-ssd-resume") {
          preference = component;
          return;
        }
        assert.equal(slot.id, "save-my-ssd");
        render = component;
      },
    },
  });
  return {
    render,
    preference,
    dispose: () => cleanups.forEach((fn) => fn()),
    localStorage,
    original,
    window,
  };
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

for (const reason of ["storage", "conflict"]) {
  for (const action of ["stop", "forget"]) {
    test(`desktop preserves ${reason} during final draft flush on ${action}`, async t => {
      const user = { resumeBuild: "/assets/index-DhwETCdw.js" };
      const listeners = new Set();
      const form = {
        getSnapshot: () => ({ status: "ready", writable: true, user, value: user }),
        subscribe(fn) { listeners.add(fn); return () => listeners.delete(fn); },
        async set(key, value) {
          user[key] = value;
          for (const fn of listeners) fn();
          return true;
        },
      };
      const app = load(undefined, undefined, undefined, action === "forget" ? form : undefined);
      t.after(app.dispose);
      const text = "x".repeat(4096);
      const draft = text => JSON.stringify({ draft: { text, references: [] }, view: null, viewRequest: null });
      let stored = draft(text);
      Object.getPrototypeOf(app.localStorage).getItem = () => stored;
      if (action === "stop") await app.render().onClick();
      else await new Promise(resolve => setImmediate(resolve));
      app.window.dispatchEvent(new DraftInput("input"));
      app.localStorage.setItem("dsh.conversation.one", draft(text + "a"));
      assert.equal(app.render()["data-reason"], "adjusted");
      if (reason === "conflict") stored = draft("another window");
      await (action === "stop" ? app.render() : app.preference()).onClick();
      assert.equal(app.localStorage.setItem, app.original);
      assert.equal(app.render()["data-reason"], reason);
      assert.equal(app.render().text, reason === "storage" ? "SSD 저장 실패" : "SSD 충돌");
      await app.render().onClick();
      assert.equal(app.render()["data-reason"], "off");
    });
  }
}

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

test("desktop refuses similar filenames and unreviewed DSH entries", async () => {
  for (const asset of ["index-BhM5BQUM.js.bak", "index-BhM5BQUM.js?other", "index-unknown.js"]) {
    const app = load(undefined, asset);
    await app.render().onClick();
    assert.equal(app.render()["data-sms-dsh"], "unsupported");
    assert.equal(app.localStorage.setItem, app.original);
    app.dispose();
  }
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

test("desktop remembers only writable user consent for this exact build", async () => {
  const user = {},
    value = { resumeBuild: "/assets/index-DhwETCdw.js" };
  const listeners = new Set();
  let writable = true;
  const form = {
    getSnapshot: () => ({ status: "ready", writable, user, value }),
    subscribe: (fn) => {
      listeners.add(fn);
      return () => listeners.delete(fn);
    },
    async set(key, path) {
      assert.equal(key, "resumeBuild");
      user[key] = value[key] = path;
      for (const notify of listeners) notify();
      return true;
    },
  };
  const tick = () => new Promise((resolve) => setImmediate(resolve));
  const open = (asset) => load(undefined, asset, undefined, form);
  let app = open();
  await tick();
  assert.equal(app.render()["data-sms-dsh"], "off");
  await app.preference().onClick();
  await tick();
  assert.equal(user.resumeBuild, "/assets/index-DhwETCdw.js");
  assert.equal(app.render()["data-sms-dsh"], "on");
  app.dispose();
  assert.equal(listeners.size, 0);
  app = open("index-DhkunP1Z.js");
  await tick();
  assert.match(app.render().title,/빌드 변경/);
  assert.equal(app.localStorage.setItem, app.original);
  app.dispose();
  writable = false;
  app = open();
  await tick();
  assert.equal(app.preference(), null);
  assert.equal(app.localStorage.setItem, app.original);
  app.dispose();
  writable = true;
  app = open();
  await tick();
  assert.equal(app.render()["data-sms-dsh"], "on");
  await app.preference().onClick();
  await tick();
  assert.equal(user.resumeBuild, "");
  assert.equal(app.localStorage.setItem, app.original);
  app.dispose();
});
