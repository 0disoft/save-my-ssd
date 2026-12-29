// The popup and the desktop plugin use the same state, Korean and English labels.
export const dshStates = {
  off: ["off", "", ""],
  on: ["on", "", ""],
  short: ["on", "짧은 초안 · 즉시 저장", "Short draft · saved immediately"],
  native: ["on", "기본 저장", "Default save"],
  adjusted: ["on", "최근 입력 · 예약 조정", "Last edit · timing adjusted"],
  busy: [
    "off",
    "다른 창에서 조정 중 · 기본 저장",
    "Another window is adjusting · default saves",
  ],
  unavailable: [
    "unsupported",
    "잠금 확인 불가 · 기본 저장",
    "Lock unavailable · default saves",
  ],
  conflict: [
    "failed",
    "다른 창 등에서 초안 변경 · 충돌",
    "Draft changed elsewhere · conflict",
  ],
  storage: [
    "failed",
    "저장 실패 · 초안을 복사하세요",
    "Save failed · copy your draft",
  ],
  failed: [
    "failed",
    "다시 확인하거나 탭을 새로고침하세요",
    "Check again or reload this tab",
  ],
  release: [
    "off",
    "주소 기억을 해제했습니다. 브라우저의 사이트 권한을 확인하세요.",
    "Address forgotten. Check site access in your browser.",
  ],
  permission: [
    "off",
    "주소 설정 실패 · 사이트 권한과 입력창을 확인하세요",
    "Could not save. Check site access and the composer.",
  ],
  changed: [
    "off",
    "빌드 변경 · 기억 해제 후 다시 승인하세요",
    "Build changed · forget and approve again",
  ],
  unsupported: ["unsupported", "입력창을 확인하세요", "Check the composer"],
} as const;

export function dshStatus(reason: string) {
  return Object.hasOwn(dshStates, reason)
    ? dshStates[reason as keyof typeof dshStates]
    : dshStates.failed;
}
