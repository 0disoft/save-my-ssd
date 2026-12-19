# 사이트 정책 관리 · v1.77

## 변경 확인

- `npm run review:changes`는 로컬 실행 코드와 승인 자료, 빌드별 서명 및 만료 상태를 비교합니다. 실행 계획은 .output/compatibility-plan.json에 기록합니다.
- `npm run review:changes -- --run`은 변경된 항목이 있을 때 타입 검사, 빌드, 선택 테스트와 패키지 감사를 실행합니다. 성공 후에만 .output/compatibility-baseline.json을 갱신합니다. 처음 실행하면 모든 등록 정책이 비교 대상입니다.
- `npm run review:changes -- --online --run`은 별도 guest 기준 파일을 사용합니다. 새 비로그인 브라우저에서 실제 서명이 있는 새 채팅 페이지만 열어 정적 스크립트 경로 집합의 SHA-256과 기존 서명의 일치 여부를 확인합니다. 직접 입력하거나 정책을 변경하지 않습니다. 경로가 같은 파일의 내용 변경은 감지하지 못합니다. 로딩 순서와 쿼리는 무시합니다. 지연 로딩, 실험군, 로그인 상태에 따라 결과가 달라질 수 있습니다.
- `npm run review:changes -- --online --watch=360`은 종료할 때까지 360분 간격으로 새 프로세스에서 위 검사를 반복합니다. 허용 간격은 5~1440분입니다. 작업이 끝난 후 다음 주기를 기다립니다. Ctrl+C로 종료합니다. 운영체제 예약 작업은 등록하지 않습니다.
- 확인 불가 시 이전 사이트 관측을 유지하고 종료 코드 2를 반환합니다. review-needed는 재검토 신호입니다. assets-present도 실행기나 저장값을 검증하지 않습니다. preview-only, unreviewed, runtime-changed, expired, retired, invalid, no-live-build, not-approved 상태는 정식 승인이 아닙니다. 정식판은 기존 plan 검사를 그대로 거칩니다.
- 배포 전 `npm run verify`로 전체 검증합니다. 로컬 선택 검증 이력은 사용하지 않습니다. 검증 폴더의 -compatibility.json에 전체 정책 목록과 파일 지문을 보관합니다.

## 새 서비스

1. 비로그인 임시 프로필의 빈 입력창에서 유휴·입력 구간을 구분합니다. `npm run review:services -- --new`는 Claude, Grok, DeepSeek를 대상으로 합니다. 한 곳만 다시 볼 때는 `npm run review:services -- --only=grok.com`을 사용합니다. 시험 문구를 전송하지 않습니다. 입력창 또는 저장 대상을 식별하지 못하면 후보 승격을 중단합니다.
2. `npm run adapter:new -- notes https://notes.example/new indexedDB`로 미등록 파일 adapters/notes.ts를 만듭니다. 마지막 인수는 indexedDB 또는 localStorage입니다. 기존 파일을 덮어쓰지 않습니다. 실제 사이트의 제약과 서명을 검토하기 전에는 관측 전용으로 유지합니다.
3. IndexedDB는 단일 요청 트랜잭션 완료, 취소, 다른 키가 섞인 배치, 삭제 및 초기화, 뒤늦은 완료를 확인합니다. localStorage는 동기 반환, 즉시 읽기, 예외, 소유자 변경, removeItem과 clear를 확인합니다. 두 방식 모두 저장 API를 지연시키지 않고 식별된 사이트 타이머만 검토합니다.
4. 실행기와 정확한 경로·호출 위치, 시간 상한, 측정 파일을 정의합니다. 브라우저별로 분리해 core/catalog.ts에 비활성 후보로 등록하고 scripts/compatibility.mjs의 관련 테스트와 scripts/engine.mjs의 패키지 선택 경로를 확인합니다. 자동 등록, 실행 코드 내려받기, 사용자 승인 승계는 없습니다.
5. 정상·빠른·불규칙 입력과 복원, 탭·계정 격리, 서명 불일치 시 기본 동작, CPU·입력 지연과 대상 바이트를 비교합니다. 설치본 및 승인 자료는 RELEASE.md의 기준과 scripts/policies.mjs의 검사를 충족해야 합니다.

## v1.77 비로그인 관측 기록

시험용 Chrome 159와 Firefox 162의 별도 프로필에서 전송 없이 측정했습니다. 유휴 2.5초 후 1.8초를 더 관측하고, 20,000자 삽입 후 350ms 간격으로 10자를 추가한 뒤 1.8초를 기다렸습니다.

| 서비스 | Chrome | Firefox |
|---|---|---|
| Grok | localStorage 12회 / 추정 2,520 B | localStorage 11회 / 추정 2,354 B |
| Claude | HTTP 403 | HTTP 200, 편집기 확인 시간 초과 |
| DeepSeek | HTTP 403 | HTTP 202, 편집기 확인 시간 초과 |

Grok은 두 브라우저 모두 유휴 구간 쓰기와 입력 중 IndexedDB put이 0회였습니다. localStorage 수치는 페이지 전체 호출입니다. 저장한 초안과의 일치나 최적화 효과는 확인되지 않았습니다. 세 서비스 모두 자동 최적화 후보로 등록하지 않았습니다.
