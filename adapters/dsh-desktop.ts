import { dshReason, dshState } from "../ui/dsh-state";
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
      const current = dshState(state);
      const command =
        current === "on" || current === "failed" ? "stop" : "start";
      update(renderer(origin, command, update) ?? "unsupported");
    } catch {
      update("failed");
    }
  }
  ctx.effect(() => () => {
    listeners.clear();
    if (dshState(state) === "on" || dshState(state) === "failed")
      renderer(origin, "stop");
  });
  const name = "conversation.input.right";
  ctx.slots.inject(name, () =>
    ctx.slots.register({ name, id: "save-my-ssd" }, () => {
      const reason = React.useSyncExternalStore(subscribe, () => state);
      const value = dshState(reason);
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
      const detail = dshReason(reason, ko);
      const title = detail ? detail + " · " + action : action;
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
          style: {
            color: "inherit",
            border: "1px solid currentColor",
            borderRadius: 7,
            padding: "3px 7px",
            cursor: "pointer",
            fontSize: 12,
          },
        },
        reason === "conflict"
          ? ko
            ? "SSD 충돌"
            : "SSD conflict"
          : reason === "storage"
            ? ko
              ? "SSD 저장 실패"
              : "SSD save failed"
            : value === "on"
              ? "SSD ✓"
              : value === "off"
                ? "SSD"
                : "SSD !",
      );
    }),
  );
}
