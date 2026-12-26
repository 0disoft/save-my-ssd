import { dshBuilds } from "./dsh-builds";
import { createDshDraft } from "../optimizers/dsh-draft";

export function renderer(
  origin: string,
  command: "read" | "start" | "stop" | "info",
  notify?: (reason: string) => void,
) {
  const host = window as Window & {
    __smsDshWeb1?: (stop: boolean, info?: boolean) => string;
  };
  const selector =
    "[data-composer-input=true][contenteditable=true][data-lexical-editor=true][role=textbox]";
  const assets = Object.values(dshBuilds).map((path) => origin + path);
  const known = () =>
    location.pathname === "/" &&
    Array.from(document.scripts).some((s) => assets.includes(s.src));
  const supported = () =>
    known() && document.querySelectorAll(selector).length === 1;
  if (command === "info" && !known()) return;
  if (host.__smsDshWeb1)
    return host.__smsDshWeb1(command === "stop", command === "info");
  if (!supported()) return command === "info" ? "unsupported" : undefined;
  if (command !== "start") return "off";

  const proto = Storage.prototype;
  const { setItem, getItem, removeItem, clear } = proto;
  const events = new AbortController();
  const options = { capture: true, signal: events.signal };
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
      report(cause);
    },
  });
  document.addEventListener(
    "input",
    (e) => {
      input = undefined;
      if (
        e.isTrusted &&
        e instanceof InputEvent &&
        !e.isComposing &&
        e.inputType === "insertText" &&
        e.data?.length === 1 &&
        e.target instanceof HTMLElement &&
        e.target.matches(selector + "[data-phase=plain]")
      ) {
        input = e;
        setTimeout(() => {
          if (input === e) input = undefined;
        }, 0);
      }
    },
    options,
  );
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
    engine.save(key, value, !!event && supported());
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
    try {
      engine.flush();
    } finally {
      events.abort();
      if (proto.setItem === save) proto.setItem = setItem;
      if (proto.getItem === read) proto.getItem = getItem;
      if (proto.removeItem === remove) proto.removeItem = removeItem;
      if (proto.clear === reset) proto.clear = clear;
      delete host.__smsDshWeb1;
      failed = true;
    }
  }
  Object.assign(proto, {
    setItem: save,
    getItem: read,
    removeItem: remove,
    clear: reset,
  });
  window.addEventListener("pagehide", stop, options);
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
      stop();
      return "off";
    }
    if (info && failed) return reason;
    if (failed || proto.setItem !== save || !supported()) return "failed";
    return info ? reason : "on";
  };
  return "on";
}
