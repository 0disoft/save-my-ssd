import { dshStatus } from "../ui/dsh-state";
import { renderer } from "./dsh-renderer";

interface Form {
  getSnapshot(): {
    status: string;
    writable: boolean;
    user?: { resumeBuild?: string };
    value?: { resumeBuild?: string };
  };
  subscribe(refresh: () => void): () => void;
  set(field: string, value: string): Promise<boolean>;
}
interface Context {
  configForms?: { get(id: string): Form };
  slots: {
    inject(name: string, register: () => unknown): void;
    register(
      slot: { name: string; id: string },
      component: () => unknown,
    ): unknown;
  };
  effect(init: () => () => void): void;
}

declare function require(module: "react"): {
  createElement(
    tag: string,
    props: Record<string, unknown>,
    text: string,
  ): unknown;
  useSyncExternalStore(
    subscribe: (refresh: () => void) => () => void,
    read: () => string,
  ): string;
};

function controlStyle(active: boolean, warning: boolean) {
  return {
    color: "inherit",
    backgroundColor: warning
      ? "color-mix(in srgb, #e58745 26%, transparent)"
      : active
        ? "color-mix(in srgb, #2bbf9b 24%, transparent)"
        : "color-mix(in srgb, currentColor 8%, transparent)",
    border: "none",
    display: "inline-flex",
    alignItems: "center",
    justifyContent: "center",
    borderRadius: 7,
    minHeight: 32,
    padding: "6px 10px",
    outlineOffset: 3,
    overflowWrap: "anywhere",
    cursor: "pointer",
    fontSize: 13,
    fontWeight: active || warning ? 620 : 500,
    lineHeight: 1.4,
    whiteSpace: "normal",
    textAlign: "center",
    maxWidth: "100%",
    wordBreak: "keep-all",
  };
}

export const inject = ["slots", "configForms"];
export function apply(ctx: Context) {
  const origin = "dsh-app://app";
  if (window !== top || location.origin !== origin) return;
  const React = require("react");
  const listeners = new Set<() => void>();
  const subscribe = (refresh: () => void) => {
    listeners.add(refresh);
    return () => listeners.delete(refresh);
  };
  const ko = navigator.language.startsWith("ko");
  let state = "off";
  function update(value: string) {
    state = value;
    for (const refresh of listeners) refresh();
  }
  let pending = false;
  let disposed = false;
  let generation = 0;
  async function stop(fallback: "unsupported" | "off") {
    const before = state;
    const result = await renderer(origin, "stop").catch(() => "failed");
    // The final flush can report a conflict or storage error through update().
    if (state === before) update(result ?? fallback);
  }
  async function toggle() {
    if (pending || disposed) return;
    generation++;
    pending = true;
    try {
      const [current] = dshStatus(state);
      if (current === "on" || current === "failed") await stop("unsupported");
      else update((await renderer(origin, "start", update)) ?? "unsupported");
    } catch {
      update("failed");
    } finally {
      pending = false;
    }
  }
  ctx.effect(() => () => {
    disposed = true;
    generation++;
    listeners.clear();
    const [current] = dshStatus(state);
    if (pending || current === "on" || current === "failed")
      void renderer(origin, "stop").catch(() => update("failed"));
  });
  const name = "conversation.input.right";
  let form: Form | undefined;
  try {
    form = ctx.configForms?.get("save-my-ssd");
  } catch {
    /* Manual toggle remains available. */
  }
  if (form) {
    let saved = "",
      editing = false,
      error = false;
    function refreshPreference() {
      const snap = form!.getSnapshot();
      const user = snap.user?.resumeBuild;
      const next =
        snap.status === "ready" &&
        snap.writable &&
        user &&
        user === snap.value?.resumeBuild
          ? user
          : "";
      if (next !== saved) {
        const old = saved;
        saved = next;
        const ticket = ++generation;
        if (old) void stop("off");
        if (next && !old && state === "off" && !pending)
          void resume(next, ticket);
      }
      for (const refresh of listeners) refresh();
    }
    async function resume(path: string, ticket: number) {
      for (let i = 0; i < 60 && ticket === generation; i++) {
        const current = await renderer(origin, "build");
        if (ticket !== generation) return;
        if (current && current !== path) {
          update("changed");
          return;
        }
        if (current === path) {
          pending = true;
          try {
            const result = await renderer(origin, "start", update, path);
            if (ticket === generation) update(result ?? "unsupported");
          } catch {
            update("failed");
          } finally {
            pending = false;
          }
          return;
        }
        await new Promise((resolve) => setTimeout(resolve, 200));
      }
    }
    const read = () => {
      const snap = form.getSnapshot();
      return error
        ? "error"
        : editing
          ? "writing"
          : snap.status !== "ready" || !snap.writable
            ? "unavailable"
            : saved
              ? "saved"
              : "off";
    };
    async function remember() {
      if (editing || disposed) return;
      const previous = saved;
      editing = true;
      error = false;
      refreshPreference();
      try {
        const next = previous ? "" : await renderer(origin, "build");
        if (disposed || previous !== saved) return;
        if (next === undefined) throw Error();
        if (!(await form!.set("resumeBuild", next))) throw Error();
      } catch {
        error = true;
      } finally {
        editing = false;
        refreshPreference();
      }
    }
    ctx.effect(() => {
      const unsubscribe = form.subscribe(refreshPreference);
      refreshPreference();
      return unsubscribe;
    });
    ctx.slots.inject(name, () =>
      ctx.slots.register({ name, id: "save-my-ssd-resume" }, () => {
        const mode = React.useSyncExternalStore(subscribe, read);
        if (mode === "unavailable") return null;
        return React.createElement(
          "button",
          {
            type: "button",
            "data-sms-remember": mode,
            disabled: mode === "writing",
            "aria-pressed": !!saved,
            "aria-busy": mode === "writing",
            style: controlStyle(!!saved, mode === "error"),
            "aria-live": "polite",
            title: ko
              ? "이 프로필과 앱 빌드에서 자동으로 시작합니다. 강제 종료 시 최대 2초의 입력을 잃을 수 있습니다."
              : "Resume for this profile and build. A crash may lose up to two seconds of edits.",
            onClick: remember,
          },
          mode === "writing"
            ? (ko ? "저장 중…" : "Saving…")
            : mode === "error"
              ? (ko ? "설정 저장 실패 · 다시 시도" : "Settings not saved · retry")
              : saved
                ? (ko ? "프로필 기억 해제" : "Forget profile")
                : (ko ? "프로필 기억" : "Remember profile"),
        );
      }),
    );
  }
  ctx.slots.inject(name, () =>
    ctx.slots.register({ name, id: "save-my-ssd" }, () => {
      const reason = React.useSyncExternalStore(subscribe, () => state);
      const [value, korean, english] = dshStatus(reason);
      const action =
        value === "on"
          ? ko
            ? "초안 최적화 끄기"
            : "Turn off draft optimization"
          : value === "unsupported"
            ? ko
              ? "지원하지 않는 입력창"
              : "Unsupported composer"
            : value === "failed"
              ? ko
                ? "저장 조정 중단 · 클릭하여 끄기"
                : "Adjustment stopped · click to reset"
              : ko
                ? "긴 초안 최적화 (실험) · 최대 2초 지연 중 강제 종료 시 최근 입력 손실 가능"
                : "Optimize long drafts (experimental) · a crash may lose up to 2 seconds of edits";
      const detail = ko ? korean : english;
      const title =
        reason === "unavailable"
          ? detail
          : detail
            ? detail + " · " + action
            : action;
      return React.createElement(
        "button",
        {
          type: "button",
          title,
          "data-reason": reason,
          "aria-label": "Save My SSD · " + title,
          "aria-pressed": value === "on",
          "data-sms-dsh": value,
          onClick: toggle,
          style: controlStyle(value === "on", value === "failed"),
          "aria-live": "polite",
        },
        reason === "busy"
          ? ko
            ? "SSD 기본 저장"
            : "SSD default"
          : reason === "conflict"
            ? ko
              ? "SSD 충돌"
              : "SSD conflict"
            : reason === "storage"
              ? ko
                ? "SSD 저장 실패"
                : "SSD save failed"
              : value === "on"
                ? (ko ? "SSD 조정 중" : "SSD on")
                : value === "off"
                  ? (ko ? "SSD 조정 켜기" : "Enable SSD timing")
                  : (ko ? "SSD 미지원" : "SSD unavailable"),
      );
    }),
  );
}
