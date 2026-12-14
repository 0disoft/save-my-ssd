// UI strings are extension-owned. Page-provided error text is never displayed.
export const reasons = {
  manual: '직접 간격 조정을 해제했습니다.',
  conflict: '같은 사이트에서 다른 관측 탭을 감지했습니다. 한 탭에서만 관측하세요.',
  coordination: '탭 간 충돌 여부를 확인할 수 없습니다.',
  navigation: '페이지가 이동하거나 대화 주소가 바뀌었습니다.',
  offline: '네트워크 연결이 끊겼습니다. 연결 상태를 확인하세요.',
  lifecycle: '탭이 정지되거나 복원됐습니다.',
  schema: '저장소 형식이 확인한 버전과 다릅니다.',
  reset: '대상 저장소의 삭제 또는 초기화를 감지했습니다.',
  assets: '검증한 스크립트 버전과 다릅니다.',
  scheduler: '초안 저장 예약 방식이 달라졌습니다.',
  changed: '관측 코드가 교체되거나 일부 동작을 확인하지 못했습니다.',
  quota: '저장 공간이 부족합니다. 초안을 별도로 보존하세요.',
  denied: '사이트의 저장 권한을 확인하세요.',
  aborted: '저장 트랜잭션이 중단됐습니다. 초안을 확인하세요.',
  storage: '저장 오류가 발생했습니다. 초안을 확인하세요.',
  timeout: '예약 실행 후 대상 저장 완료를 확인하지 못했습니다. 초안을 확인하세요.',
  callback: '사이트의 초안 저장을 실행하지 못했습니다. 초안을 확인하세요.',
} as const;

export type PauseReason = keyof typeof reasons;
