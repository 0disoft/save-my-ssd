import { renderer } from "./dsh-renderer";

interface Context {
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

export const inject = ["slots"];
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
  function toggle() {
    try {
      const command = state === "on" || state === "failed" ? "stop" : "start";
      update(
        renderer(origin, command, () => update("failed")) ?? "unsupported",
      );
    } catch {
      update("failed");
    }
  }
  ctx.effect(() => () => {
    listeners.clear();
    if (state === "on" || state === "failed") renderer(origin, "stop");
  });
  const name = "conversation.input.right";
  ctx.slots.inject(name, () =>
    ctx.slots.register({ name, id: "save-my-ssd" }, () => {
      const value = React.useSyncExternalStore(subscribe, () => state);
      const title =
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
      return React.createElement(
        "button",
        {
          type: "button",
          title,
          "aria-label": "Save My SSD · " + title,
          "aria-pressed": value === "on",
          "data-sms-dsh": value,
          onClick: toggle,
          style: {
            color: "inherit",
            border: "1px solid currentColor",
            borderRadius: 7,
            padding: "3px 7px",
            cursor: "pointer",
            fontSize: 12,
          },
        },
        value === "on" ? "SSD ✓" : value === "off" ? "SSD" : "SSD !",
      );
    }),
  );
}
