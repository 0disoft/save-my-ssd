export function dshState(reason: string) {
  switch (reason) {
    case "short":
    case "adjusted":
    case "native":
    case "on":
      return "on";
    case "storage":
    case "conflict":
    case "failed":
      return "failed";
    case "off":
    case "unsupported":
      return reason;
  }
}

export function dshReason(reason: string, ko: boolean) {
  switch (reason) {
    case "short":
      return ko ? "짧은 초안 · 즉시 저장" : "Short draft · saved immediately";
    case "native":
      return ko ? "기본 저장" : "Default save";
    case "adjusted":
      return ko ? "최근 입력 · 예약 조정" : "Last edit · timing adjusted";
    case "conflict":
      return ko
        ? "다른 창 등에서 초안 변경 · 충돌"
        : "Draft changed elsewhere · conflict";
    case "storage":
      return ko
        ? "저장 실패 · 초안을 복사하세요"
        : "Save failed · copy your draft";
    case "unsupported":
      return ko ? "입력창을 확인하세요" : "Check the composer";
    default:
      return "";
  }
}
