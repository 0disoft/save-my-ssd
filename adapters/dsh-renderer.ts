import { dshBuilds } from "./dsh-builds";
import { createDshDraft } from "../optimizers/dsh-draft";

export async function renderer(
  origin: string,
  command: "read" | "start" | "stop" | "info" | "build",
  notify?: (reason: string) => void,
  expected?: string,
) {
  const host = window as Window & {
    __smsDshWeb1?: (stop: boolean, info?: boolean) => string;
  };
  const selector =
    "[data-composer-input=true][contenteditable=true][data-lexical-editor=true][role=textbox]";
  const assets = Object.values(dshBuilds).map((path) => origin + path);
  const known = () => {
    const scripts = Array.from(document.scripts).filter((s) =>
      assets.includes(s.src),
    );
    return (
      location.pathname === "/" &&
      scripts.length === 1 &&
      (!expected || scripts[0]!.src === origin + expected)
    );
  };
  const supported = () =>
    known() && document.querySelectorAll(selector).length === 1;
  if (command === "build")
    return supported()
      ? assets
          .find((url) =>
            Array.from(document.scripts).some((s) => s.src === url),
          )
          ?.slice(origin.length)
      : undefined;
  if (command === "info" && !known()) return;
  if (host.__smsDshWeb1)
    return host.__smsDshWeb1(command === "stop", command === "info");
  if (!supported()) return command === "info" ? "unsupported" : undefined;
  if (command !== "start") return "off";

  const events = new AbortController();
  const options = { capture: true, signal: events.signal };
  let release = () => {};
  function leave() {
    events.abort();
    delete host.__smsDshWeb1;
    release();
    return "off";
  }
  // Keep native methods untouched until the browser grants exclusive ownership.
  host.__smsDshWeb1 = (off) => (off ? leave() : "busy");
  let cleanup: () => void = leave;
  window.addEventListener(
    "pagehide",
    () => {
      cleanup();
      notify?.("off");
    },
    options,
  );
  const acquired = await new Promise<boolean>((resolve, reject) => {
    navigator.locks
      .request("save-my-ssd.dsh", { ifAvailable: true }, (lock) => {
        resolve(!!lock);
        if (lock)
          return new Promise<void>((unlock) => {
            release = unlock;
          });
      })
      .catch(reject);
  }).catch(() => null);
  if (events.signal.aborted) {
    release();
    return "off";
  }
  if (!acquired || !supported()) {
    leave();
    return acquired === false ? "busy" : "unavailable";
  }
  const proto = Storage.prototype;
  const { setItem, getItem, removeItem, clear } = proto;
  let active = "",
    failed = false;
  let reason = "on";
  function report(next: string) {
    if (reason !== next) {
      reason = next;
      notify?.(next);
    }
  }
  let input: InputEvent | undefined;
  const engine = createDshDraft({
    read: (key) => getItem.call(localStorage, key),
    write: (key, value) => setItem.call(localStorage, key, value),
    now: () => performance.now(),
    schedule: (fn, ms) => window.setTimeout(fn, ms),
    cancel: (id) => window.clearTimeout(id),
    onFailure: (cause) => {
      failed = true;
      release();
      report(cause);
    },
  });
  // A save can run between an earlier capture listener and our input handler.
  // Keep the trusted pre-edit token for the same task, then verify the suffix.
  function capture(e: Event) {
    input = undefined;
    if (
      e.isTrusted &&
      e instanceof InputEvent &&
      !e.isComposing &&
      e.inputType === "insertText" &&
      engine.single(e.data) &&
      e.target instanceof HTMLElement &&
      e.target.matches(selector + "[data-phase=plain]")
    ) {
      input = e;
      setTimeout(() => {
        if (input === e) input = undefined;
      }, 0);
    }
  }
  window.addEventListener("beforeinput", capture, options);
  window.addEventListener("input", capture, options);
  function save(this: Storage, key: string, value: string) {
    if (
      this !== localStorage ||
      typeof key !== "string" ||
      !/^dsh\.conversation\..+$/.test(key) ||
      typeof value !== "string" ||
      failed
    )
      return Reflect.apply(setItem, this, arguments);
    const event = input;
    input = undefined;
    engine.bind(key);
    active = key;
    engine.save(key, value, !!event && supported(), event?.data);
    if (!failed)
      report(engine.short ? "short" : engine.pending ? "adjusted" : "native");
  }
  function read(this: Storage, key: string) {
    if (this === localStorage && active === key) engine.flush();
    return Reflect.apply(getItem, this, arguments);
  }
  function remove(this: Storage, key: string) {
    const result = Reflect.apply(removeItem, this, arguments);
    if (this === localStorage && active === key) {
      engine.discard();
      if (!failed) report("on");
    }
    return result;
  }
  function reset(this: Storage) {
    const result = Reflect.apply(clear, this, arguments);
    if (this === localStorage) {
      engine.discard();
      if (!failed) report("on");
    }
    return result;
  }
  function stop() {
    if (events.signal.aborted) return;
    try {
      engine.flush();
    } finally {
      leave();
      if (proto.setItem === save) proto.setItem = setItem;
      if (proto.getItem === read) proto.getItem = getItem;
      if (proto.removeItem === remove) proto.removeItem = removeItem;
      if (proto.clear === reset) proto.clear = clear;
      failed = true;
    }
  }
  cleanup = stop;
  try {
    Object.assign(proto, {
      setItem: save,
      getItem: read,
      removeItem: remove,
      clear: reset,
    });
  } catch (error) {
    stop();
    throw error;
  }
  window.addEventListener(
    "storage",
    (e) => {
      if (
        e.storageArea === localStorage &&
        (e.key === null || e.key === active)
      )
        engine.check();
    },
    options,
  );
  window.addEventListener("blur", engine.flush, options);
  document.addEventListener("visibilitychange", engine.flush, options);
  document.addEventListener("pointerdown", engine.flush, options);
  document.addEventListener(
    "keydown",
    (e) => {
      if (e.key === "Enter" || e.key === "Escape" || e.ctrlKey || e.metaKey)
        engine.flush();
    },
    options,
  );
  host.__smsDshWeb1 = (off, info) => {
    if (off) {
      // Acknowledge an old error, but surface a new failure from the final write.
      const previous = reason;
      try {
        stop();
      } catch (error) {
        if (reason !== "storage") throw error;
      }
      return reason === previous ? "off" : reason;
    }
    if (info && failed) return reason;
    if (failed || proto.setItem !== save || !supported()) return "failed";
    return info ? reason : "on";
  };
  return "on";
}
