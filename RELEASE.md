# 출시 후보 검증

Node.js 26과 npm을 설치하고 소스 ZIP을 빈 폴더에 푼 뒤 루트에서 `npm run verify`를 실행합니다. Git과 기존 node_modules는 필요하지 않습니다. 첫 실행에는 npm 패키지와 Playwright 브라우저 다운로드를 위한 네트워크 연결이 필요합니다.

1. scripts/verify.mjs가 별도 임시 디렉터리에 소스만 복사합니다. 기존 빌드와 의존성은 가져오지 않습니다.
2. scripts/engine.mjs가 빌드와 타입 검사 전에 Rolldown으로 core/engine.ts와 core/runtime.ts를 각각 외부 참조 없는 주입 함수로 묶습니다. 두 함수를 합친 observe는 독립 시험에서만 씁니다. .generated 파일은 소스 ZIP에 포함하지 않고 자동으로 재생성합니다. 자동 실행 코드는 wxt.config.ts의 build:publicAssets에서 core/auto.ts를 독립 번들로 만들어 기존 content-scripts/auto.js 경로에 넣습니다. 런타임 등록과 권한 검사는 유지합니다. 잠금 파일로 npm ci를 실행하고 Chromium과 Firefox를 준비합니다. 타입 검사 후 npm test의 pretest에서 두 패키지와 소스 ZIP을 만듭니다.
3. 백그라운드는 두 브라우저 모두 ES 모듈로 빌드합니다. scripts/worker.mjs는 VM 시험용으로 빌드된 의존 모듈을 묶고 원본 파일 크기를 합산합니다. 전체 JS 75,000 B 중 정책용 예비분 3,750 B에서 Chrome의 v1.7 초안 집계에 2,250 B를 배정했습니다. v1.9의 간격별 후보와 입력 검증에 1,250 B를 추가 배정해 Chrome은 74,750 B, Firefox는 71,250 B까지 허용하며 백그라운드와 자동 실행 스크립트의 합계는 50,000 B로 제한합니다. 단위·브라우저 테스트를 실행합니다. 두 브라우저에서 각각 100회 이동·새로고침과 탭 닫기를 검사합니다. 일반 npm test는 반복을 4회로 줄입니다. Firefox는 임시 프로필에서만 BiDi 확장 자동화를 사용합니다. Chrome 자동 권한 테스트는 복사한 매니페스트에 모의 출처를 추가합니다. 실제 배포 ZIP은 별도 검사합니다.
4. npm run audit:packages가 압축 파일과 빌드 폴더 및 소스를 바이트 단위로 대조합니다. 매니페스트 권한, Firefox 데이터 선언, 아이콘 크기, HTML 참조와 패키지 파일 목록을 검사하고 SHA-256 목록을 생성합니다. 네트워크 호출 패턴 검사는 보조 검사이며 모든 데이터 흐름을 증명하지 않습니다.
5. npm run bench와 npm run soak로 두 엔진의 합성 성능과 가상 8시간 워크로드를 검사합니다. 지연 예산과 1만 행 화면의 p95를 검사합니다. Chromium의 경량 CPU 3% 또는 상세 CPU 8% 초과 시 새 문서에서 재측정합니다. 같은 조건과 모드에서 세 번 연속 초과하면 검증이 실패합니다. 실제 8시간 검증은 별도 명령 `npm run soak -- --realtime`으로 실행합니다.

성공한 결과는 `.output/verified/save-my-ssd-버전/`에 복사합니다. chrome.zip 및 firefox.zip은 설치용이고 sources.zip은 검토용입니다. sha256.txt는 세 ZIP의 해시, performance.json은 원시 표본과 측정 조건입니다. 실행이 실패하면 이전 성공 결과가 남아 있을 수 있습니다. 최종 성공 메시지를 확인하세요. 일반 빌드는 `npm ci`와 `npm run build`로 만들 수 있습니다. 아이콘 원본은 public/icon에 포함하며 `npm run icons`로 다시 그릴 수 있습니다.

이 명령은 태그 생성, 원격 푸시, 서명, 스토어 제출을 하지 않습니다. 정식 출시 전에는 실제 사이트의 정책 검증 자료, CPU 예산, 장시간 사용 결과와 Firefox 이탈 시 통계 누락을 검토하세요.

## v1 전환과 복구

- core/migration.ts는 이전 자동 설정 문자열을 monitoring과 grants가 있는 레코드로 전환하며 paused 키는 유지합니다. 이전 동의 식별자는 제거합니다. 준비 상태에서 중단되면 다음 워커 시작 때 재실행합니다.
- 일별 통계 v3는 v1:origin:<origin>의 임의 ID와 v1:daily:<date>:<id>로 구성합니다. v0의 daily 키는 이전 통계로만 읽습니다. v7 관측기는 구형 v6 관측을 다음 제어·시작 때 중단합니다. 이미 열린 탭에는 새로고침이 필요할 수 있습니다.
- 복구는 v1의 설정에서 실행합니다. 진단 모드와 일시 중지는 유지하고 자동 조정 승인과 신규 수집 동의를 제거합니다. 구형 바이너리로 직접 다운그레이드하면 새 기록의 삭제·제외 범위를 해석하지 못합니다.
- tests/v1.test.mjs로 자정 경계, 중단, 동일 값, 세션 저장소 분리와 구형 관측 해제를 검사합니다. tests/history.test.mjs에서 중단된 전환을 단계별로 재개하고 tests/extension.test.mjs에서 동결 후 기록 삭제를 확인합니다.

## v1.4 기록 상태

- 일별 v3의 필수 키와 summary-v1 메시지를 유지합니다. insight.extensions.checkpoints 버전 1은 현재 open에 속한 임의 ID 최대 16개를 추적합니다. 다른 선택 항목은 보존하며 인식하지 못한 버전은 상태 판정에서 제외합니다.
- 같은 일별 키를 storage.session에서도 사용해 ID와 탭 번호를 연결합니다. 세션이 사라졌을 때 기존 기록을 정상 종료로 변환하지 않습니다. 탭의 응답은 표시 전용입니다.
- 같은 출처의 직렬 작업 안에서 마지막 보고를 한 번 재시도하며 동의 토큰과 삭제 세대를 다시 검사합니다. 만료 자료만 삭제하고 대응표 정리는 기존 전역 정리 시점에 맡깁니다.

## v1.9 설치 시험

npm run verify의 가상 시계 시험과 별도로 [설치 시험](benchmarks/README.md)을 실행합니다. npm run installed:matrix는 임시 프로필에서 1·3·10탭을 단기 비교합니다. 실제 8시간 설치 검증은 별도 실행으로 관리하고 짧은 시험 결과를 장기 안정성 근거로 쓰지 않습니다.

## v1.8 후보 검증

[검증 기록](benchmarks/draft-v1.8.md)에 따라 npm run build 후 npm run review:drafts로 재현합니다. adapters/draft-review.ts와 core/review.ts는 테스트 전용입니다. 후보 설정 변경만으로 배포 정책을 활성화할 수 없습니다. 로그인된 환경에서 브라우저 및 경로별 검증을 마친 뒤 별도 검토를 거쳐 등록합니다.

## 정책 변경 절차

core/registry.ts의 policies에 브라우저, 정규화된 HTTPS 주소, ID, revision, scope, action을 등록합니다. 여섯 값이 승인·잠금·비교 단위입니다. Chrome의 https://chatgpt.com/ 전용 draft-pilot 2판은 기존 키를 유지합니다. 같은 브라우저와 주소에 여러 활성 정책을 등록하면 승인 목록에서 제외되고 검증이 실패합니다.

현재 entrypoints/background.ts의 stage가 Chrome의 해당 출처에서만 core/runtime.ts를 사용합니다. MAIN에서 출처를 확인하고 일회용 키로 실행기를 연결할 때 주소와 승인 키를 다시 확인합니다. 다른 채팅 경로는 탭 충돌 감지에 참여할 수 있습니다. 새 실행기는 scripts/engine.mjs와 stage에 별도로 연결하고 tests/registry.test.mjs에서 지원 브라우저, 일반 사이트 격리와 검토 자료를 검사하세요.

adapters/chatgpt.ts의 서명이나 동작을 바꿀 때 revision을 올리고 실제 검토일과 [실험 기록](benchmarks/chatgpt-v0.4.md)을 갱신합니다. 자료에는 grant(draftPolicy)와 JSON.stringify(signatures)의 SHA-256을 한 줄에 공백으로 구분해 남깁니다. 해시는 자료와 코드의 일치 여부만 확인합니다. 검증되지 않은 빌드는 활성화하지 않습니다. 새 규칙은 패키지 업데이트로만 배포합니다.
