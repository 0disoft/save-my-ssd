# 출시 후보 검증

Node.js 26과 npm을 설치하고 소스 ZIP을 빈 폴더에 푼 뒤 루트에서 `npm run verify`를 실행합니다. Git과 기존 node_modules는 필요하지 않습니다. 첫 실행에는 npm 패키지와 Playwright 브라우저 다운로드를 위한 네트워크 연결이 필요합니다.

1. scripts/verify.mjs가 별도 임시 디렉터리에 소스만 복사합니다. 기존 빌드와 의존성은 가져오지 않습니다.
2. scripts/engine.mjs가 빌드와 타입 검사 전에 공통 core/engine.ts와 출처별 core/runtime.ts 실행기를 각각 외부 참조 없이 묶습니다. v1.45부터 사이트 정책은 패키지 내부의 policies/*.js로 분리해 해당 출처에서만 주입합니다. 두 함수를 합친 observe는 독립 시험에서만 씁니다. .generated 파일은 소스 ZIP에 포함하지 않고 자동으로 재생성합니다. 자동 실행 코드는 wxt.config.ts의 build:publicAssets에서 core/auto.ts를 독립 번들로 만들어 기존 content-scripts/auto.js 경로에 넣습니다. 런타임 등록과 권한 검사는 유지합니다. 잠금 파일로 npm ci를 실행하고 Chromium과 Firefox를 준비합니다. 타입 검사 후 npm test의 pretest에서 두 패키지와 소스 ZIP을 만듭니다.
3. 백그라운드는 두 브라우저 모두 ES 모듈로 빌드합니다. scripts/worker.mjs는 VM 시험용으로 빌드된 의존 모듈을 묶고 원본 파일 크기를 합산합니다. scripts/compact.mjs가 반복되는 속성명을 상수로 묶습니다. 주입 함수는 각각 독립된 상수를 사용합니다. v1.34부터 기존 전체 한도(Chrome 72,000 B, Firefox 68,000 B)를 공통 JS 68,000 B와 독립 정책 파일 합계 7,500 B로 구분합니다. 단일 정책 Chrome 전체 허용량은 최대 75,500 B입니다. v1.63부터 정책을 포함하는 기본 자동 실행은 43,500 B, 통계 보관 시에는 journal.js와 receiver.js를 모두 더해 46,000 B로 제한합니다. 전체 JS에도 journal.js를 포함합니다. UI는 28,500 B, 각 주입 함수는 15,000 B로 제한합니다. ChatGPT와 Gemini를 함께 담은 Chrome은 두 저장 방식의 공통 코드 71,000 B, 정책 합계 14,500 B(각각 7,500 B 이하), 기본 자동 실행 45,200 B, 통계 포함 49,000 B, UI 29,200 B를 적용합니다. 페이지마다 해당 사이트의 정책 파일 하나만 주입합니다. 단위·브라우저 테스트를 실행합니다. 두 브라우저에서 각각 100회 이동·새로고침과 탭 닫기를 검사합니다. 일반 npm test는 반복을 4회로 줄입니다. Firefox는 임시 프로필에서만 BiDi 확장 자동화를 사용합니다. Chrome 자동 권한 테스트는 복사한 매니페스트에 모의 출처를 추가합니다. 실제 배포 ZIP은 별도 검사합니다.
4. npm run audit:packages가 압축 파일과 빌드 폴더 및 소스를 바이트 단위로 대조합니다. 매니페스트 권한, Firefox 데이터 선언, 아이콘 크기, HTML 참조와 패키지 파일 목록을 검사하고 SHA-256 목록을 생성합니다. 네트워크 호출 패턴 검사는 보조 검사이며 모든 데이터 흐름을 증명하지 않습니다.
5. npm run bench와 npm run soak로 두 엔진의 합성 성능과 가상 8시간 워크로드를 검사합니다. 지연 예산과 1만 행 화면의 p95를 검사합니다. Chromium의 경량 CPU 3% 또는 상세 CPU 6% 초과 시 새 문서에서 재측정합니다. 같은 조건과 모드에서 세 번 연속 초과하면 검증이 실패합니다. 실제 8시간 검증은 별도 명령 `npm run soak -- --realtime`으로 실행합니다.

성공한 결과는 `.output/verified/save-my-ssd-버전/`에 복사합니다. chrome.zip 및 firefox.zip은 설치용이고 sources.zip은 검토용입니다. sha256.txt는 세 ZIP의 해시, sizes.json은 브라우저별 JS 모듈 크기, performance.json은 원시 표본과 측정 조건입니다. 실행이 실패하면 이전 성공 결과가 남아 있을 수 있습니다. 최종 성공 메시지를 확인하세요. 일반 빌드는 `npm ci`와 `npm run build`로 만들 수 있습니다. 아이콘 원본은 public/icon에 포함하며 `npm run icons`로 다시 그릴 수 있습니다.

이 명령은 태그 생성, 원격 푸시, 서명, 스토어 제출을 하지 않습니다. 정식 출시 전에는 실제 사이트의 정책 검증 자료, CPU 예산, 장시간 사용 결과와 Firefox 이탈 시 통계 누락을 검토하세요.

## v1.71 실행 경로별 용량

`scripts/footprint.mjs`는 검증한 ZIP의 압축 전 JS 바이트를 사용합니다. sizes.json의 passive는 워커 의존 파일과 자동 실행 진입점의 합입니다. policies에는 출처별 추가 파일, 자동 실행 합계와 통계 포함 합계를 기록합니다. 기본 실행에는 가장 큰 정책 하나만 더하고 전체 패키지에는 모든 정책을 포함합니다. history는 MAIN의 journal.js와 격리 환경의 receiver.js를 합한 값입니다.

uiOnly는 워커와 공유하지 않는 UI 코드의 합입니다. ui.popup과 ui.options는 화면마다 공유 모듈을 포함한 전체 의존 파일을 한 번씩 계산합니다. 화면별 상한은 각각 27,075 B이고 기존 UI 전용 합계 상한 28,500 B도 유지합니다. 이 수치는 실행 경로에 필요한 코드 크기이며 실제 CPU 사용량과 별도로 검증합니다.

## v1 전환과 복구

- core/migration.ts는 이전 자동 설정 문자열을 monitoring과 grants가 있는 레코드로 전환하며 paused 키는 유지합니다. 이전 동의 식별자는 제거합니다. 준비 상태에서 중단되면 다음 워커 시작 때 재실행합니다.
- 일별 통계 v3는 v1:origin:<origin>의 임의 ID와 v1:daily:<date>:<id>로 구성합니다. v0의 daily 키는 이전 통계로만 읽습니다. v7 관측기는 구형 v6 관측을 다음 제어·시작 때 중단합니다. 이미 열린 탭에는 새로고침이 필요할 수 있습니다.
- 복구는 v1의 설정에서 실행합니다. 진단 모드와 일시 중지는 유지하고 자동 조정 승인과 신규 수집 동의를 제거합니다. 구형 바이너리로 직접 다운그레이드하면 새 기록의 삭제·제외 범위를 해석하지 못합니다.
- tests/v1.test.mjs로 자정 경계, 중단, 동일 값, 세션 저장소 분리와 구형 관측 해제를 검사합니다. tests/history.test.mjs에서 중단된 전환을 단계별로 재개하고 tests/extension.test.mjs에서 동결 후 기록 삭제를 확인합니다.

## v1.4 기록 상태

- 일별 v3의 필수 키와 summary-v1 메시지를 유지합니다. insight.extensions.checkpoints 버전 1은 현재 open에 속한 임의 ID 최대 16개를 추적합니다. 다른 선택 항목은 보존하며 인식하지 못한 버전은 상태 판정에서 제외합니다.
- 같은 일별 키를 storage.session에서도 사용해 ID와 탭 번호를 연결합니다. 세션이 사라졌을 때 기존 기록을 정상 종료로 변환하지 않습니다. 탭의 응답은 표시 전용입니다.
- 같은 출처의 직렬 작업 안에서 마지막 보고를 한 번 재시도하며 동의 토큰과 삭제 세대를 다시 검사합니다. 만료 자료만 삭제하고 대응표 정리는 기존 전역 정리 시점에 맡깁니다.

## v1.14 자동 모드 전환

검토된 2판 초안 실행기와 승인 키는 유지합니다. core/adaptive.ts 및 observers/hooks.ts에서 기존에 허용된 1초 조정만 제한합니다. 사이트 설정의 timing 값 2가 없는 자동 최적화 승인은 무시합니다. 사용자가 다시 승인할 때 새로운 설정을 기록합니다. 고정 모드와 장기 잠금은 동일하게 유지합니다. 다운그레이드 전 사이트의 자동 조정을 꺼서 이전 버전에서 승인 목록을 재사용하지 않도록 합니다.

## v1.12 반복 설치 시험

`npm run verify -- --installed`는 일반 검증에 이어 단기 교차 시험을 수행하고 성공 시 paired.json도 복사합니다. 일반 verify에는 가속 8시간 시험과 교차 집계 단위 시험이 포함됩니다. 브라우저를 반복 실행하는 설치 실측은 별도 선택입니다. 빌드 후 `npm run installed:paired`로 단독 실행할 수도 있습니다. 설정과 계측 한계는 [벤치마크 문서](benchmarks/README.md)에 정리했습니다.

## v1.9 설치 시험

npm run verify의 가상 시계 시험과 별도로 [설치 시험](benchmarks/README.md)을 실행합니다. npm run installed:matrix는 임시 프로필에서 1·3·10탭을 단기 비교합니다. 실제 8시간 설치 검증은 별도 실행으로 관리하고 짧은 시험 결과를 장기 안정성 근거로 쓰지 않습니다.

## v1.8 후보 검증

[검증 기록](benchmarks/draft-v1.8.md)에 따라 npm run build 후 npm run review:drafts로 재현합니다. adapters/draft-review.ts와 core/review.ts는 테스트 전용입니다. 후보 설정 변경만으로 배포 정책을 활성화할 수 없습니다. 로그인된 환경에서 브라우저 및 경로별 검증을 마친 뒤 별도 검토를 거쳐 등록합니다.

## 패키지별 초안 조정 지원 확인

일반판과 시험판을 각각 `npm run build`, `npm run build:preview`로 만든 뒤 `npm run review:packages`를 실행합니다. ZIP의 정책과 생성된 카탈로그의 승인 키·적용 경로·버전·저장 방식이 검토 계획과 다르면 검증을 중단합니다. `npm run verify`에도 이 검사가 포함됩니다.

`npm run review:packages -- --json`은 패키지별 SHA-256과 경로 목록을 출력합니다. stableCount는 일반판에 포함된 정식 경로 수입니다. experimental은 별도 동의가 필요한 실험 기능, preview는 시험판 전용, diagnostic은 진단 전용입니다. 목록은 등록된 초안 경로만 다룹니다. 사용자 동의나 실행 중인 탭의 상태는 팝업에서 확인하세요. 서명별 심사 자료는 기존 `npm run review:matrix`에서 확인합니다.

## 정책 변경 절차

1. core/catalog.ts의 bindings에 정책, 서명 목록, 로컬 실행기 모듈과 내보낸 팩토리 이름을 등록합니다. 검토 중에는 enabled를 false로 둡니다. 검토 전용 core/review.ts는 배포 팩토리로 사용할 수 없습니다.
2. scripts/policies.mjs는 정규화된 HTTPS 주소와 브라우저가 같은 활성 정책이 둘이면 빌드를 거부합니다. 정확한 경로만 허용하며 대화 경로 템플릿은 검토용입니다. 같은 출처의 다른 탭에서는 첫 실행기가 충돌 감지에 참여합니다. 실행기가 여러 개라면 서로 같은 조정 잠금을 공유하는지 검토하세요.
3. 동작이나 서명을 바꿀 때 revision을 올립니다. 검토 문서에는 검토일과 함께 승인 키, JSON.stringify(signatures)의 SHA-256, 실행기 경로, 팩토리 이름, LF 기준 실행기 파일의 SHA-256, optimizers/scheduler.ts와 그 파일의 LF 기준 SHA-256을 한 줄에 공백으로 구분하여 적습니다. Chrome 새 채팅 2판의 승인 별칭과 잠금은 유지합니다.
4. 신규 승인에는 별도 review 객체와 검토 문서의 두 번째 증거 행이 필요합니다. 승인 키와 JSON.stringify(review)의 SHA-256을 공백으로 구분합니다. scripts/policies.mjs의 qualified는 로그인 검증, 새로고침·종료·대화·계정별 양수 시험 수와 불일치 0건, 동일 입력 대비 대상 완료 20% 이상 감소, 실패율 악화 없음, 순효과와 미지원 빌드 검토 완료를 요구합니다. 해시와 선언은 검토 기록의 일관성만 확인합니다. 실사이트 검증과 독립적인 기록 검토를 거쳐야 합니다.
5. scripts/engine.mjs가 브라우저별 목록과 출처별 함수를 생성합니다. wxt.config.ts는 해당 브라우저의 공개 메타데이터만 연결합니다. tests/registry.test.mjs, tests/policies.test.mjs, scripts/audit.mjs로 권한·경로·브라우저 격리와 검토 전용 코드 제외를 확인합니다. 원격 규칙과 원격 실행 코드는 사용하지 않습니다.

## Firefox 서명 준비와 업데이트

1. npm run verify 성공 후 .output/verified/save-my-ssd-1.103.14/mozilla/의 BUILD.txt에 기록된 환경과 순서로 소스 ZIP을 다시 빌드합니다. SHA256SUMS로 미서명 Firefox ZIP과 소스 ZIP을 대조합니다.
2. 기존 검증 폴더에 v1.42.0이 있으면 npm run build 후 npm run review:update로 이전 패키지를 임시 프로필에 설치하고 교체합니다. Firefox는 BiDi로 사이트 설정, 등록과 실제 자동 관측을 확인합니다. Chromium은 같은 폴더의 압축 해제본을 교체하고 확장 ID와 일시 정지를 확인합니다.
3. 별도 출시 시 기존 확장 ID save-my-ssd@save-my-ssd.local을 유지하고 버전을 높입니다. Firefox ZIP을 제출 대상으로, 소스 ZIP과 BUILD.txt를 검토 자료로 사용합니다. 검증 명령은 외부 제출이나 서명을 수행하지 않습니다.
4. 서명본은 전용 프로필에서 기존 서명본 위에 설치하고 재시작 후 버전, 사이트 권한, 설정과 자동 실행을 다시 확인합니다. 문제 발생 시 사이트 자동 실행을 끄고 이전 검증 코드로 더 높은 버전을 빌드해 재서명합니다.

Firefox 정책은 각 경로마다 review.engine이 firefox이고 background, restore, send 시험 불일치와 unsupportedAdjustments가 모두 0이어야 합니다. 기존 대화는 최소 100회 이동 검증도 필요합니다. 미검증 후보는 패키지에 포함하지 않습니다.

## v1.19 검증

- v1.65에서 `npm run build:preview` 후 `npm run test:archive`를 실행하면 원본 ZIP의 SHA-256, 버전과 압축 해제한 파일을 확인하고 임시 Chromium의 두 모의 사이트에서 직접 접근 승인을 요청합니다. `npm run verify -- --archive`도 이 대화형 단계를 포함합니다. 실제 계정은 필요하지 않습니다. 브라우저에서 사이트별로 승인해야 합니다.
- 일반 verify는 매니페스트에 시험 권한을 추가한 별도 복사본에서 팝업 승인, 타이머 활성화, 철회, 새로고침 복원을 검사합니다. 두 경로는 각각 unmodified.json, modified-fixture.json에 기록하며 모두 합성 시험입니다. Gemini 모의 페이지에서는 승인된 빌드와 일치하지 않는 타이머의 무개입을 확인합니다.
- npm run installed:net은 임시 Chromium에서 확장 끔과 자동 최적화를 번갈아 5쌍 실행합니다. 결과는 .output/save-my-ssd-1.103.14-net.json에 저장합니다. SMS_ROUNDS=10으로 10쌍도 가능합니다.
- 빌드에서 리터럴 labelText 호출을 각 화면의 labels 템플릿 순번으로 변환합니다. 동적 키는 기존 ID로 조회합니다. scripts/engine.mjs에서 승인 키를 빌드 시 계산하며 정책 서명과 잠금 키의 의미는 유지합니다.


## v1.61 시험판 검증

`npm run verify`는 별도 Draft Preview ZIP과 preview.json을 생성합니다. 검증 폴더에 함께 담지만 정식 배포 목록과 Mozilla 제출 폴더에는 포함하지 않습니다. 시험판은 전체 JS 79,500 B 중 2,048 B를 비워 두므로 실제 허용량은 77,452 B입니다. 공유 정책은 10,500 B가 상한입니다. ZIP은 경로순, 로컬 시각 2000-01-01 00:00:00, 압축 수준 9로 생성합니다. preview.json의 entries는 파일별 SHA-256, tools는 Node·WXT·Rolldown·fflate 버전입니다. 같은 환경에서 두 번 빌드해 entries와 ZIP 해시를 비교합니다. 내용이나 ZIP 해시가 다르면 해당 산출물의 시험 자료를 다시 수집합니다. 정식 패키지 한도는 그대로 적용합니다. `npm run review:update`는 v1.52.1을 기본으로 하며 직전 로컬 ZIP은 SMS_PRIOR=1.60.0으로 지정합니다. [시험 범위](benchmarks/preview-v1.61.md)를 참고하세요.

## v1.77 변경 감지

[정책 변경 확인과 어댑터 추가](benchmarks/onboarding.md)를 참고하세요. 선택 검증 이력과 무관하게 배포용 전체 검증을 실행합니다.

## Firefox 설치 및 종료 검증

[현재 패키지 검수 기록](benchmarks/release-v1.103.md)에서 실측과 모의 검증, 미승인 항목을 구분합니다.

[Firefox Gemini 후보 검증 절차](benchmarks/firefox-v1.102.md)를 따릅니다. 실계정과 현재 서명본 자료가 없으면 진단 전용으로 유지합니다.

[v1.103.0 Firefox ChatGPT 종료·경합 재현 결과](benchmarks/firefox-v1.103.md)를 확인하세요. review:gecko-close 및 review:gecko-contention에서 누락이 발생하면 Firefox ChatGPT 조정을 승인할 수 없습니다.

[과거 종료 누락](benchmarks/firefox-v1.76.md)과 [v1.93.0 종료 시점별 검증](benchmarks/firefox-v1.93.md)을 확인합니다. npm run verify는 로컬 모의 사이트에서 npm run review:gecko를 실행합니다. 탭 가시성 전환을 지원하는 일반 Firefox를 설치하거나 FIREFOX_BIN을 지정하세요. 비로그인 사이트 관측 명령 npm run review:firefox는 별도 실행하며 자동 검증은 외부 채팅 사이트에 접속하지 않습니다.

## v1.75 적응형 시험판

정식 단일 타이머는 기존 실행 경로를 사용합니다. [서비스별 조정 조건](benchmarks/adaptive-v1.75.md)은 시험판과 정식 후보에 적용합니다. npm run verify는 입력 패턴 재생, 브라우저의 실제 저장 완료 검사, 서비스별 통계 비교와 재평가 검사를 포함합니다.

## v1.74 Gemini 정식 승격 검토

[Gemini 승격 기준](benchmarks/gemini-v1.74.md)에 따라 gemini-draft 후보의 gemini-release 항목을 확인합니다. 설치 시험의 mixedPromptBytes는 성공한 localStorage.setItem 호출에서 시험 문구의 UTF-8 바이트만 합산합니다. 빠른 입력에서 두 조건 모두 한 번만 저장하고 조정이 없을 때 native-sufficient로 분류합니다. 모의 페이지에는 실제 Gemini 스크립트가 없어 조정 효과를 판정할 수 없습니다.

## v1.73 ChatGPT 정식 승격 검토

`npm run review:policies`에서 chat-paired 후보의 paired-release 항목을 확인합니다. [승격 기준](benchmarks/paired-v1.73.md)에 맞춰 정식 후보 지문으로 별도 검증해야 합니다. 시험판 보고서의 mixedPromptBytes는 완료된 시험 문구의 바이트 합계이며 targetMet은 70% 도달 여부만 표시합니다. 모의 시험과 시험판 승인은 정식 승인으로 이전되지 않습니다.

## v1.72 설치본 비교 시험

1. `npm run build:preview`로 ZIP과 해시를 만듭니다. `npm run review:fixture`는 사이트 요청을 로컬 페이지로 대체하고 임시 설치본에만 호스트 권한을 부여합니다. 서비스별로 기본·빠른·불규칙 입력을 각각 한 쌍씩 실행합니다. 결과는 `.output/save-my-ssd-1.103.14-review-fixture.json`입니다.
2. 실계정 시험은 별도로 `npm run review:installed -- chatgpt` 또는 `npm run review:installed -- gemini`를 터미널에서 실행합니다. 원본 ZIP을 푼 새 Chromium 프로필에서 시험 전용 계정에 직접 로그인하고, 다른 탭과 첨부 파일 없이 빈 새 채팅에서 YES를 입력한 뒤 사이트 접근을 허용하세요. 자동 입력 도중에는 창을 조작하지 마세요. 입력 패턴마다 비활성·활성 순서를 번갈아 5쌍씩 실행합니다. 전송하지 않으며 시험 문구와 일치할 때만 지웁니다. 중단 시 사이트에 시험 초안이 남을 수 있습니다.
3. ZIP을 다시 만들기 전에 `npm run review:policies -- --file .output/save-my-ssd-1.103.14-review-live-chatgpt.json`으로 확인합니다. Gemini는 파일명 끝의 chatgpt를 gemini로 바꿉니다. 모의 보고서도 같은 명령으로 확인할 수 있습니다. measurement.missing은 입력 측정 자체의 누락이고 installed는 계정 시험을 포함한 다음 작업 또는 차단 사유입니다. gaps와 status는 저장소의 별도 승인 상태입니다. 보고서 해시는 파일 변경을 확인하는 용도입니다. 측정만으로 정식판 정책을 변경하지 않습니다.
4. 시험은 페이지 안에서 시험 문구가 포함된 저장 완료를 계수합니다. 원문과 계정 키는 출력하지 않습니다. 최종 입력 후 실계정 기준 2.4초와 추가 3.1초 뒤에 저장값을 확인합니다. Windows 프로세스 전송량에는 IPC도 포함됩니다. 계측 불가 시 비용 검증은 미완료로 남습니다. 전송, 계정 전환, IME, 오프라인 등은 별도 검증이 필요합니다.

## v1.87 승인 판정과 부분 시험

1. `npm run build`와 `npm run build:preview` 후 `npm run review:matrix`를 실행합니다. 전체 해시가 필요하면 `node scripts/review-matrix.mjs --json`을 사용합니다. `deployed`는 현재 정식 정책에 포함된다는 뜻입니다. 기존 ChatGPT 정책은 재검증 항목이 별도로 표시됩니다. `blocked`인 후보는 적용되지 않습니다.
2. `npm run review:preflight`는 임시 Chromium에 Chrome ZIP을 그대로 풀어 설치하고 두 비로그인 사이트의 공개 스크립트만 대조합니다. 로그인·입력·전송·권한 부여가 없습니다. 비로그인 결과는 실계정의 지원 여부나 승격 근거로 쓰지 않습니다.
3. 미리보기에서 한 종류만 측정하려면 `npm run review:installed -- chatgpt --only normal`을 사용합니다. 서비스는 chatgpt 또는 gemini, 입력은 normal, rapid, mixed 중 하나입니다. 결과에 `npm run review:matrix -- --file <보고서>`를 실행합니다. 다른 서비스·빌드는 --file을 반복해 비교할 수 있습니다. 빌드가 일치하지 않는 보고서는 별도 unmatched-build 행에 표시하며, 일치하는 빌드의 판정은 유지합니다.
4. `npm run review:installed -- chatgpt --resume <보고서>`는 같은 ZIP, 정책 지문, 엔진·버전, 경로, 빌드일 때만 누락된 입력 종류를 실행해 별도 continued 파일을 만듭니다. 기존 실패는 채워 넣을 수 없습니다. 로그인 요청 전에 보고서의 ZIP·정책과 측정 완료 여부를 검사합니다. 실제 브라우저 버전과 사이트 빌드는 실행 시 다시 대조합니다. `expired`이면 새 묶음으로 시작합니다. JSON의 `state`는 입력 측정 상태이고 `promotion`은 계정 시험까지 포함합니다. 모든 서명에서 숫자로 된 동일 브라우저 버전과 서로 다른 측정 표본을 확인해야 `allSignaturesReady`가 참이 됩니다. `cross-build-proof`가 표시되면 빌드 간 표본 재사용과 버전 누락을 확인합니다. `awaiting-review`는 검토 대기 상태이며 정식 승격은 별도입니다.
5. 정식 후보 자료는 `--dossier <파일>`로 별도 점검합니다. JSON의 results 배열에는 후보별 approval(정식 grant)과 review(정책의 심사 객체)를 넣고 digest는 JSON.stringify(results)의 SHA-256입니다. 정식 패키지에 없는 후보나 증거가 부족한 경로는 그대로 차단됩니다. 승인 검사는 두 계정, 전송·복원·종료·전환, 불일치 0건, 공통 저장 횟수 20% 이상 감소 및 비용·경로별 추가 기준을 요구합니다. 검토 도구는 동의나 승인 기록을 변경하지 않습니다.

### Chrome 실계정 전환 시험

1. 같은 원본 미리보기 ZIP과 브라우저를 유지합니다. `npm run review:matrix -- --file <보고서>`에서 해당 서명의 다음 작업이 `accounts`만 남았을 때 `npm run review:installed -- chatgpt --resume <보고서> --accounts`를 실행합니다. Gemini는 `chatgpt` 대신 `gemini`를 지정합니다. 기본 입력 시험에서는 발송하지 않습니다.
2. 두 시험 계정을 준비합니다. 빈 새 채팅과 별도의 빈 시험 대화만 사용합니다. 터미널의 지시에 따라 A 계정 로그인과 권한 승인을 마치고, 지정된 짧은 문자열을 직접 붙여넣고, 대화 이동과 A→B→A 전환을 같은 탭에서 수행합니다. 계정 구분은 작업자의 확인과 서로 다른 시험 초안의 분리·복원으로 확인합니다. 계정 식별자는 수집하지 않습니다.
3. 전송 단계에서 A의 시험 문구를 확인한 뒤 `SEND`를 입력하면 실제 메시지 한 건을 보냅니다. 응답 비용이 발생할 수 있고 대화가 사이트에 남습니다. 중단되면 이번 결과를 저장하지 않으며 시험 초안이나 이미 발송된 메시지가 남을 수 있습니다. 재실행 시 자동으로 재전송하지 않습니다.
4. 입력 패턴별 5쌍 이상, 순서 교대, 첫 확인과 3초 이상 후 값 일치, 미완료·실패 0건을 요구합니다. 조정 패턴은 합산 CPU 비증가, 프로세스 쓰기 순감소, 쌍의 80% 이상에서 완료 횟수 20% 이상 감소가 필요합니다. 불규칙 입력은 완료 저장별 UTF-8 프롬프트 합계 70% 이상 감소도 요구합니다. Gemini 빠른 입력은 1→1 무개입이어야 합니다. ChatGPT 빠른 입력은 마지막 입력의 두 호출 경로, 두 건 이상의 완료, 조정 그룹 전체의 완료 확인과 합산 완료 횟수 20% 이상 감소를 요구합니다. 개별 트랜잭션을 특정 호출자에게 귀속하지 않습니다.
5. 서비스마다 등록된 서명 전체의 보고서를 `--file`로 하나씩 지정합니다. `all signatures`가 `ready`여도 정식 승인이 아닙니다. JSON의 state는 기존 입력 시험 상태, promotion은 계정 시험까지 포함한 상태입니다. 정식 후보에는 별도의 ZIP·실행 코드 지문·승인 키·정책 검토가 필요합니다. 이전 승인은 이전되지 않습니다.


## v1.101 Chrome Gemini 정식 후보

1. `npm run freeze:candidate -- gemini`로 별도 후보를 동결합니다. `node benchmarks/installed-review.mjs --candidate-fixture gemini`는 미등록 스크립트에서 추가 조정이 없는지 확인합니다. `node --test tests/gemini-release.test.mjs`는 별도의 로컬 입력창에서 최적화와 동기 조회를 시험합니다. 둘 다 실제 서비스 승인 자료로 사용할 수 없습니다.
2. 아래 1.99 절차에서 사이트를 gemini로 지정합니다. 각 서명에서 일반·혼합의 첫 조회와 3초 이상 뒤의 완료 건수가 같아야 합니다. 급속은 모든 쌍이 기본 1회, 후보 1회, 조정 0회이며 판정은 native-sufficient, savingsPercent는 0입니다. CPU 합계 증가나 입력 지연 p95가 10ms 넘게 늘어난 경우도 제외합니다.
3. 정식 후보의 `--accounts` 시험은 기본 저장 간격 300ms가 지났지만 후보 저장은 대기 중일 때 다른 키를 읽은 뒤 초안 키를 조회합니다. 같은 키를 조회한 시점에 최신 초안이 반환되고 추가 예약 없이 한 번만 저장되며 3초 뒤에도 값과 횟수가 같아야 합니다. 이 syncRead 검증이 끝나면 페이지를 다시 열어 나머지 전환 시험을 진행합니다.
4. 네 서명 모두 승인되기 전에는 일반판의 실험 기능만 유지합니다. 정식 정책을 선택하면 실험 경로는 제외되며 사용자가 별도로 동의해야 합니다. ChatGPT의 전환 여부와는 독립적입니다. [1.101 검증 결과](benchmarks/gemini-v1.101.md)

## v1.100 Chrome ChatGPT 새 채팅의 이중 타이머 검사

- `npm run freeze:candidate -- chatgpt` 후 `node benchmarks/installed-review.mjs --candidate-fixture chatgpt`로 두 호출자가 독립적으로 예약하고 취소하는 상황을 확인합니다. 모의 설치에서는 전송하지 않으며 정식 승인 자료로 사용하지 않습니다.
- 아래 절차로 Preview와 정식 후보를 따로 시험합니다. 일반·급속·혼합 각각 대조군과 조정군의 마지막 입력에서 두 호출자가 확인되고, 양쪽 예약과 미완료 트랜잭션이 0건이어야 합니다. 첫 조회와 5초 이상 뒤의 조회에서 마지막 입력과 일치하는 완료 저장이 2건 이상이고 완료 건수에 변화가 없어야 합니다. 조정군에서는 확장이 관측한 쓰기 증가분도 대조합니다. 이 항목이 없는 이전 측정은 재사용하지 않습니다.
- 서명마다 급속 입력 완료 저장 건수 20% 이상 감소, 혼합 입력 본문 요청량 70% 이상 감소, 기존 비용·복원·계정 전환 판정이 모두 필요합니다. 한 서명이라도 미달이면 기존 정책을 유지합니다. [1.100 검증 범위](benchmarks/paired-v1.100.md)

## v1.99 Chrome 비공개 후보와 정식 검토

1. `npm run build`, `npm run build:preview` 후 `review:matrix`에서 사이트별 Preview 서명과 남은 시험을 확인합니다. 사이트는 `chatgpt` 또는 `gemini`입니다. 아래 명령은 한 번에 한 사이트만 바꿉니다. 두 사이트를 따로 시험한 ZIP을 합쳐 게시할 수 없습니다.
2. `npm run freeze:candidate -- chatgpt`는 별도 임시 소스에서 해당 사이트의 정식 경로와 승인 키로 Chrome ZIP을 만듭니다. `.output/private/` 아래 후보는 시험 전용입니다. 검토일·버전·실행 파일 변경으로 ZIP이나 지문이 달라지면 다시 동결하고 재시험합니다. 기존 결과를 새 해시로 고치지 마세요.
3. `npm run review:candidate -- chatgpt`로 새 프로필에서 로그인하고 사이트 접근과 자동 조정을 새로 승인합니다. `--only normal` 또는 `--resume <후보 보고서>`도 가능합니다. 세 패턴을 통과하면 같은 명령에 `--resume <후보 보고서> --accounts`를 붙여 위 두 계정 절차를 진행합니다. 전송은 별도의 SEND 확인이 필요합니다. 동결본과 재빌드가 다르면 설치하지 않습니다.
4. `npm run review:handoff -- chatgpt --preview <시험판 보고서> --candidate <후보 보고서>`에서 두 옵션을 서명별로 반복합니다. 이어하기 결과는 최종 파일 하나만 사용합니다. preview와 candidate의 ZIP·지문·승인 키·브라우저 버전·전환 결과를 비교합니다. previewRemeasure는 시험판, remeasure는 정식 후보의 재측정 목록입니다. 각 서명의 next 순서대로 새로 측정합니다. 두 ZIP의 브라우저 세부 버전도 같아야 합니다. 시각이 중복된 서명은 양쪽 모두 다시 측정합니다. 서명 누락 외에 버전·브라우저 불일치, 미동의 전송, 모의 자료, 표본 시각 중복도 확인합니다.
5. 양쪽 모든 서명이 통과하면 `--draft <새 파일>`로 승인 전 자료를 저장합니다. 시험값에서 본문·계정 정보는 내보내지 않습니다. 초안에는 승인 상태나 순효과 등 사람이 확인할 항목이 없습니다. 별도 검토자가 `scripts/policies.mjs`의 reviewedBuilds와 plan이 요구하는 빌드별 판단·일자·근거를 검토하고, 승인본 results의 JSON 직렬화 SHA-256을 digest로 기록합니다. 같은 명령의 `--dossier <승인본>`으로 측정값과 정책 문서까지 대조합니다. reviewed 이외에는 종료 코드 1이며 어떤 명령도 자동 승격하지 않습니다.
6. 정식 반영은 승인 자료를 소스의 selectRelease에 명시하고 기존 plan을 통과해야 합니다. 해당 정책이 선택되면 build와 audit:packages가 ZIP을 동일한 순서·시각으로 정규화한 결과를 승인 해시 및 독립 정식 재빌드와 대조합니다. 불일치 시 게시하지 말고 원인을 확인합니다. 배포에는 기존 verify에서 검증한 파일만 사용합니다.

모의 검증은 동결 후 `node benchmarks/installed-review.mjs --candidate-fixture chatgpt`로 실행합니다. 임시 호스트 권한을 추가하므로 실계정 근거로 사용할 수 없습니다. [1.99 검증 범위](benchmarks/candidate-v1.99.md)

## v1.78 배포 자료

검증에 성공하면 .output/verified/save-my-ssd-1.103.14/distribution.json에 네 ZIP의 SHA-256이 기록됩니다.
chrome-web-store/의 SHA256SUMS와 일치하는 Chrome ZIP만 웹 스토어에 제출합니다. 심사 설명은 동봉한 PRIVACY.md와 이 문서를 참조합니다.
mozilla/에는 미서명 Firefox ZIP과 대응 소스, 빌드 안내가 있습니다. Windows ZIP 사용법은 tools/windows/README.txt에 있습니다.
Chrome 웹 스토어 제출은 별도 승인 후 진행합니다. Draft Preview는 세 배포 경로에서 제외합니다.

## 공개 설치 파일 배포

소스 저장소의 최신 정식 릴리스에 서명 XPI가 준비되면 `.github/firefox/export.sh`가
Mozilla 서명본과 GitHub 첨부 파일을 다시 대조합니다. 공개 배포 저장소에만 쓰기 가능한
`DIST_DEPLOY_KEY`로 별도의 Git 이력에 Windows와 Linux 실행 파일, Chrome ZIP, 서명 XPI,
SHA256SUMS를 게시합니다. 공개 저장소는 태그 푸시를 받아 GitHub Release를 생성합니다.
[공개 소스 저장소](https://github.com/0disoft/save-my-ssd)의 버전 태그와 릴리스에서 소스와 빌드 자료를 확인할 수 있습니다. 배포 전용 저장소에는 서명된 Firefox XPI를 제공합니다.

Save My SSD는 GPL-3.0-only로 배포합니다. 확장과 DSH 패키지는 라이선스 전문과 저작권 고지를 포함합니다. 설치기의 Go 및 Gorilla WebSocket 라이선스는 [THIRD_PARTY_NOTICES.txt](THIRD_PARTY_NOTICES.txt)에 있습니다. 서명용 개인키와 배포 자격 증명은 빌드에 필요하지 않습니다.

동일 태그는 다시 내보내지 않습니다. 공개 태그가 존재하고 공개 릴리스 생성만 실패했으면
공개 저장소의 Publish downloads 작업을 재실행하세요. 설치 프로그램 자체를 변경하면
새 버전으로 배포하세요. v1.78.2까지의 공개 설치기는 확장만 갱신하므로 자체 업데이트를
지원하는 첫 배포본을 기존과 같은 설치 모드로 한 번 실행해야 합니다.

이후 30분마다 실행되는 Windows 예약 작업과 Linux 사용자 서비스는 더 높은 정식 버전이
있으면 설치된 실행 파일부터 교체합니다. 교체와 버전 확인이 끝나면 기존 프로세스가 잠금을 해제하고 같은 설치 모드로 새 실행 파일을 즉시 한 번 실행합니다. 새 프로세스는 설정과 릴리스를 다시 확인하고 Chrome과 Firefox를 업데이트합니다. 기존 프로세스는 완료까지 기다리며 새 프로세스가 실패하면 예약 작업도 실패로 종료됩니다. 브라우저 사용 중 등으로 실패한 경우 기존 버전이 중복 실행하지 않고 다음 예약에서 다시 확인합니다.

`updates.log`의 `Installer handoff`에는 이전·새 프로세스 ID가 기록됩니다. 새 프로세스가 성공하면 `Updated installer finished`가 남습니다. 실행 중 공개 버전이 바뀌면 연쇄 재실행을 중단합니다. 이 기능이 없는 1.103.9 이하에서 처음 전환할 때는 기존 프로세스가 그 회차를 마치며, 이후 자체 업데이트부터 즉시 재실행됩니다.
`-version`으로 설치기 버전을 확인할 수 있습니다. 교체 전후 버전을 검사하고 교체 후
검사 실패 시 같은 디렉터리의 `.previous` 백업으로 복구합니다.

### Windows Firefox 설치 세션

기존 Windows 프로필에 서명된 XPI를 설치할 때만 헤드리스 Firefox를 문제 해결 모드(`-safe-mode`)로 시작합니다. 다른 확장의 초기화와 종료 이벤트가 실행되지 않도록 하며, 프로필의 확장 활성화 설정은 변경하지 않습니다. 설치 후 Firefox가 종료되면 `extensions.json`에서 Save My SSD의 ID, 프로필 설치 위치, 서명 상태, 활성화 여부와 버전을 검사합니다. 실제 확장 실행은 다음 일반 시작부터입니다. 일반 실행과 새 프로필 최초 설치, Linux 설치에는 이 옵션을 사용하지 않습니다.

검증할 때는 Bitwarden이 설치된 시험 프로필에서 이전 서명본을 새 버전으로 업데이트하고 설치 로그에 연결 오류 및 Conduits 종료 경고가 없는지 확인합니다. 그다음 문제 해결 모드 없이 다시 시작해 두 확장의 활성화와 버전을 확인합니다. 일반 실행 중 다른 확장 자체에서 발생하는 메시지는 필터링하지 않습니다.

Windows에서 XPI를 설치하는 헤드리스 Firefox 프로세스에만 `MOZ_DEFAULT_PREFS`로 Nimbus 대상 조건 통계와 시작 안내 메시지 공급자를 끕니다. 두 기능이 작업 표시줄 고정 필요 여부를 평가하면서 Windows 제한 기능 토큰을 요청하기 때문입니다. 부모 환경, 프로필의 사용자 설정, Windows 레지스트리와 바로가기는 수정하지 않습니다. 사용자 설정이 기본값보다 우선하거나 Firefox의 호출 경로가 바뀌면 토큰 요청이 재발할 수 있습니다. `limited_access_features` 오류는 원문 그대로 전달합니다.

별도의 작업 표시줄 바로가기 검사 오류(`shell_windows::taskbar::shortcut`, `0x80004005`)는 종료 시 코드와 횟수로 요약합니다. Firefox 내부 워커의 `require.js` 139행에서 상세 메시지 없이 모듈 열기 오류가 나오면 원문 앞에 설치기가 로그를 읽은 단계를 표시합니다. 이 단계만으로 원인 워커를 특정할 수 없습니다. 실제 설치 결과는 `Addon:Install` 응답과 종료 후 서명·활성화 검사로 판단합니다.

Firefox 162의 새 탭 캐시는 마지막 변경 후 5초 동안 쓰기를 미룹니다. 종료 도중 워커가 처음 시작되는 경우를 줄이기 위해 Windows에서 서명된 확장의 설치 요청이 성공하면 6초 뒤에 종료를 요청합니다. 설치할 버전이 없으면 Firefox를 시작하지 않습니다. 설치 요청 실패와 Linux 설치는 기존 대기 시간을 유지합니다.

### Windows 일반 브라우저의 기존 PowerShell 설치본 전환

1.103.4부터 공개 설치기를 `-regular -no-open`으로 실행할 때 일반 Chrome Default 프로필의 기존 `SaveMySSD\Chrome` 등록을 재사용할 수 있습니다. 공개 설치 경로에 이미 등록된 확장이 우선합니다. 기존 등록이 비활성화됐으면 먼저 확장 관리 화면에서 활성화하세요. Chrome을 열고 Firefox를 닫은 상태에서 기존 업데이터와 복구 예약을 중지하고, Firefox 기본 프로필이 하나인지 확인하세요. 기존 Chrome 폴더는 계속 사용하므로 삭제하지 마세요.

전환 후 `& "$env:LOCALAPPDATA\SaveMySSD\Public\save-my-ssd.exe" -enable-repair`로 예약 복구를 켭니다. `SaveMySSD-Public`과 `SaveMySSD-Public-ScheduleCheck`의 실행 결과와 `Public\updates.log`에서 두 버전을 확인한 뒤 기존 `SaveMySSD-Updates`와 해당 점검 작업을 제거하세요. 실패하면 새 설치기의 `-stop`으로 새 예약을 해제한 뒤 기존 작업을 다시 켭니다. 이 절차는 Windows의 기존 일반 프로필에만 적용합니다.

### 자동 업데이트 예약 복구 (선택)

이 기능을 지원하는 설치본에서 **설치된 실행 파일**로 한 번 켭니다. 기본 설치는
`-isolated`를 빼고 경로에서 `-isolated`도 제거합니다.

Windows PowerShell

```powershell
& "$env:LOCALAPPDATA\SaveMySSD\Public-isolated\save-my-ssd.exe" -isolated -enable-repair
```

Linux

```sh
~/.local/share/save-my-ssd-isolated/save-my-ssd -isolated -enable-repair
```

Windows 작업 스케줄러의 `SaveMySSD-Public-Isolated-ScheduleCheck`와 Linux 사용자
타이머 `save-my-ssd-isolated-schedule-check.timer`는 업데이트 예약과 별도로 동작합니다.
켜는 즉시 한 번, 이후 약 30분마다 해당 설치본의 업데이트 예약을 확인합니다.
삭제되거나 비활성화된 업데이트 예약을 복구합니다. Windows에서는 일반·격리 설치본이 서로의
30분 반복 시각을 확인해 업데이트 시작을 최소 3분 간격으로 예약합니다. 로그인 시 격리 설치본은
3분 뒤에 시작합니다. 복구 점검도 등록 시 서로 3분 이상 간격을 둡니다. 절전 복귀 등으로
업데이트와 점검 작업의 시작 시각이 겹치면 한 번에 하나씩 처리하며 최대 10분간 기다립니다. 대기 시간이 지나면 다음 예약에서
재시도합니다. 정상적인 업데이트 예약과 바로가기는 그대로 유지합니다.
Linux에서는 새로 등록하거나 복구한 타이머의 실행 허용 오차를 1초로 지정합니다.
기존 타이머에서도 업데이트와 복구 검사가 겹치면 같은 설치본의 잠금이 풀릴 때까지 최대
10분간 기다립니다. 시간 초과 시 해당 실행은 실패로 기록되며 다음 예약에서 다시 시도합니다.
수동 설치와 중지 명령은 잠금이 사용 중이면 즉시 오류를 반환합니다.
Windows는 사용자 로그인, Linux는 사용자 systemd 세션이 필요합니다. WSL이 종료된 동안에는
실행되지 않습니다. 점검 작업도 제거됐거나 비활성화됐다면 위 명령을 다시 실행하세요.

업데이트를 의도적으로 끄려면 같은 명령의 `-enable-repair`를 `-stop`으로 바꾸세요.
두 예약과 바로가기를 삭제합니다. 복구만 끄려면 `-disable-repair`를 사용합니다.
기존 설치본의 `-update` 실행만으로는 복구에 동의한 것으로 처리하지 않습니다.

`tools/desktop/sign-checksums.sh`는 GitHub Actions 비밀값 `DESKTOP_ED25519_KEY`
(PKCS#8 DER의 Base64)로 태그와 배포 파일 해시를 서명합니다. 설치기는 GitHub의
SHA-256과 `selfupdate.go`에 고정된 공개 키로 검증합니다. 키를 교체하려면 기존 키로
서명한 전환 버전을 먼저 배포해야 하므로 비밀값을 단독으로 변경하지 마세요.

설치기 개발 시 `tools/desktop`에서 `go test ./...`와 `go vet ./...`를 실행합니다.
`SMS_TEST_RELEASE`에 1.78.1 Chrome ZIP과 서명 XPI가 있는 디렉터리의 절대 경로를 지정하면
브라우저를 실제 실행하는 테스트도 동작합니다.

## Firefox 비공개 서명 자동화

### 기본 실행 환경

GitHub Actions의 `.github/workflows/firefox-sign.yml`이 정식 릴리스 게시 시 실행됩니다.
어느 기기에서든 배포할 수 있으며 배포 PC의 로그인 상태나 로컬 키에 의존하지 않습니다.
저장소 Actions 시크릿 `AMO_JWT_ISSUER`, `AMO_JWT_SECRET`을 사용합니다.
키를 갱신한 뒤에는 수동 실행에서 v1.78.0과 verify_only를 선택해 확인하세요.

태그는 `vX.Y.Z` 형식으로 지정하고 게시 전에 `save-my-ssd-X.Y.Z-firefox.zip`과
`save-my-ssd-X.Y.Z-sources.zip`을 첨부하세요. 두 파일은 같은 검증 결과에서 가져옵니다.
빌드 환경이 바뀌면 `.github/firefox/sign.py`의 심사용 빌드 안내도 갱신하세요.

기존 확장 ID로 비공개 배포(unlisted)만 요청합니다. 소스 ZIP도 Mozilla에 전송됩니다.
승인 후 원본과 서명본을 대조하고 `save-my-ssd-X.Y.Z-firefox.xpi`를 추가합니다.
기존 XPI를 덮어쓰지 않습니다.

예약 검사는 최근 릴리스 100개 중
v1.78.0 이후 XPI가 없는 정식 버전을 다시 확인합니다. 승인 지연 시에도
제출된 버전을 재사용합니다.

Actions는 릴리스 게시 시 최대 10분간 승인을 기다리고 매시간 누락분을 확인합니다.
수동 실행에서 태그를 지정하면 기본값으로 기존 XPI만 검증합니다.
누락된 버전을 제출하거나 서명본을 다시 가져오려면 verify_only를 끄세요.

### 비상용 Windows 서명 작업

GitHub Actions를 사용할 수 없는 경우에만 아래 절차를 따릅니다. 먼저 GitHub의
Firefox unlisted signing 워크플로를 비활성화하고 진행 중인 작업이 끝났는지 확인하세요.
기존에 등록해 둔 작업이 비활성 상태라면 `Enable-ScheduledTask -TaskName SaveMySSD-Signing`으로
다시 켤 수 있습니다. Actions로 복귀할 때는 로컬 서명 작업을 먼저 중지하세요.
브라우저 설치본을 갱신하는 `SaveMySSD-Updates`는 별개입니다.

#### 다른 Windows PC로 이전하거나 포맷 후 복구

어느 기기에서 릴리스를 게시해도 됩니다. 서명 작업은 한 기기에서만 실행하세요.
이전 PC를 계속 사용하는 경우 `Disable-ScheduledTask -TaskName SaveMySSD-Signing`으로
서명을 중지합니다. 새 PC에 Python 3.10 이상과 GitHub CLI를 설치하고
`gh auth login`으로 저장소 쓰기 권한이 있는 계정에 로그인합니다.
저장소의 최신 main을 받은 뒤 루트에서 다음을 실행합니다.

```powershell
powershell.exe -NoProfile -File .github\firefox\Install.ps1
```

기존 PC의 암호화 파일을 복사할 필요가 없습니다. 입력 창에 해당 확장의 Mozilla 개발자
계정에서 발급한 JWT issuer와 secret을 입력하세요. 키를 잃었다면 Mozilla에서 다시 발급받으세요.
설치기는 v1.78.0 서명본과 GitHub 파일이 일치하는지 확인한 뒤 예약 작업을 등록합니다.
이 작업은 릴리스 서명 전용이며 브라우저 확장을 설치하지 않습니다.

#### 로컬 운영 및 키 갱신

비상 운영 중에는 배포 PC의 Windows 작업 `SaveMySSD-Signing`이 로그인 시와 15분마다
정식 GitHub Release를 확인합니다. 이 작업은 Windows 사용자 로그인과 GitHub CLI의
저장소 쓰기 권한이 필요합니다. Mozilla 키는 해당 Windows 사용자의 DPAPI로 보호합니다.
키를 등록하거나 갱신할 때는 PowerShell에서 아래 명령을 실행합니다.

```powershell
$dir = Join-Path $env:LOCALAPPDATA 'SaveMySSD\Signing'
powershell.exe -NoProfile -STA -File "$dir\Run.ps1" -Setup
Get-Content "$dir\signing.log" -Tail 10
```

로컬 실행기는 `.github/firefox/sign.py`의 검증된 사본을 사용합니다. 서명 로직을 수정한 뒤에는
테스트를 통과한 파일을 위 디렉터리에 복사하고 `Run.ps1 -Verify`로 v1.78.0을 대조합니다.
PC가 꺼져 있으면 다음 로그인 시 재개됩니다.

## DSH 패키지 검증

[1.88.0 측정 결과와 미검증 환경](benchmarks/dsh-v1.88.md) · [1.90.0 호환성 검토](benchmarks/dsh-v1.90.md) · [1.91.0 원인 재생 및 설치 시험](benchmarks/dsh-v1.91.md)

**격리 호환성 검사** — Windows에서 `npm run review:dsh:candidate`로 0.4.0-rc.1의 웹·데스크톱을 확인합니다. `-- web desktop installed-web installed-desktop smoke resume` 중 필요한 항목만 지정할 수 있습니다. 임시 빌드는 시험 종료 시 삭제합니다. 앱 프로필은 각각 격리하며 메시지는 로컬 모의 서버로 전송합니다. 웹 기억 시험만 임시 매니페스트에 루프백 권한을 미리 지정합니다. 개별 성공 기록과 이 후보 빌드는 게시 증거로 인정하지 않습니다.

**정식 패키지 검사**

1. 지원 버전은 0.3.0-rc.4, 0.4.0-alpha.1, 0.4.0-rc.1입니다. Windows는 기본 설치 경로 또는 `SMS_DSH_DESKTOP`의 공식 실행 파일을 사용합니다. Linux 웹은 PATH의 `dsh` 또는 `SMS_DSH_CLI`가 필요합니다. Linux에는 `xdg-user-dir`과 Playwright 의존성이 필요합니다. Linux 데스크톱은 해당 버전 공식 실행 파일을 직접 지정한 경우에만 시험하세요.
2. `verify:dsh`와 `matrix:dsh`는 실행 전에 `SMS_TEST_DSH_VERSION`을 `0.4.0-alpha.1` 또는 `0.4.0-rc.1`로 지정해야 합니다. 버전이 없으면 이전 성공 기록과 실패한 재시험이 섞이지 않도록 시작 전에 중단합니다. 한 번만 `npm run build`, `npm run audit:packages`, `npm run build:dsh`를 실행하고 .output의 ZIP 두 개와 TGZ를 그대로 공유합니다. `npm run verify:dsh`는 현재 OS에서만 새로 빌드하고 실행합니다. 두 OS 결과를 모으기 전에는 0.4 세대 게시 검사를 통과하지 못합니다. 다른 환경에서 다시 빌드한 파일은 섞지 않습니다.
3. 0.4.0-alpha.1과 0.4.0-rc.1 각각에 대해 `SMS_TEST_DSH_VERSION`을 실제 실행할 버전으로 지정합니다. Windows 웹·데스크톱·Firefox, Linux 웹·Firefox를 한 번에 하나씩 실행합니다. 환경별 시험은 `npm run matrix:dsh -- web`, `npm run matrix:dsh -- firefox`, `npm run matrix:dsh -- desktop`입니다. 부하를 줄이려면 한 번에 하나씩 실행합니다. Firefox는 BiDi로 DOM 조합 이벤트와 한글 키를 재현합니다. OS 한글 IME는 별도 확인 대상입니다. 지표는 localStorage에 요청한 값의 UTF-8 바이트입니다. 1 KiB는 원본과 같아야 하고 10 KiB·100 KiB·1 MiB의 합은 매회 패턴별로 75% 이상 줄어야 합니다.
4. `.output/dsh-release/save-my-ssd-1.103.14/measurements/<후보 해시>/<OS>/<종류>/` 아래의 전체 디렉터리를 미완료 표시(`*.pending`)까지 포함해 모은 뒤 세 환경을 모두 시험한 OS에서 `npm run stage:dsh`를 실행합니다. 각 회차의 표본 크기, 요청량 합계, Firefox 전환 결과와 중앙값을 재검산합니다. 실행 실패·버전 불일치·해시 변경은 게시를 차단합니다. 실패한 환경의 기록을 삭제하거나 다른 파일의 결과로 대체하지 마세요. 이전 시도는 .previous로 남습니다. 측정하지 않은 환경은 호환표에서 unverified로 표시합니다.
5. `npm run smoke:dsh`로 깨끗한 프로필에서 설치 직후 꺼짐, 기억 설정 후 재시작 시 자동 재개, 기억 해제 후 재시작 시 꺼짐, 제거를 확인합니다. 소스 릴리스의 **게시 전** 단계에서 검증한 브라우저 패키지와 함께 `0disoft-dsh-save-my-ssd-1.103.14.tgz` 및 `save-my-ssd-1.103.14-dsh.json`을 첨부합니다. 두 파일 모두 생략하면 기존 브라우저 배포만 수행합니다.
6. 공개 저장소에 DSH 첨부를 지원하는 워크플로가 먼저 반영돼 있어야 합니다. Mozilla 승인 후 export.sh는 원본 ZIP과 XPI를 구분하고 서명된 XPI가 Firefox 임시 프로필에서 활성화되는지 검사합니다. 별도의 `DSH-SHA256SUMS`로 TGZ와 호환표를 검증합니다. 게시 준비 보고서를 보관한 환경에서 공개 릴리스의 TGZ와 이 서명 목록을 같은 폴더에 내려받고 `npm run smoke:dsh -- <폴더>`로 검증 후 설치 시험합니다. 게시 전 측정한 TGZ 해시와 다르거나 서명·재설치 검증이 실패하면 해당 TGZ의 배포를 중단합니다. 브라우저 자동 업데이트는 기존 SHA256SUMS와 주소를 유지합니다. 플러그인은 수동 설치 대상입니다.

### DSH 측정 보고서 v2

Chrome ZIP, Firefox ZIP, 데스크톱 TGZ 순서로 각각의 SHA-256을 소문자 16진수로 표현하고 콜론으로 연결한 뒤 SHA-256으로 해시해 후보를 구분합니다. 같은 후보를 여러 OS에 복사할 때는 measurements 아래의 OS별 디렉터리를 통째로 병합하세요. 작업이 끝나기 전에 중단된 환경도 게시를 막습니다. 구형 단일 파일은 보관용이며 승격에 재사용하지 않습니다. 버전·엔진별로 보관합니다. 0.4 세대는 마지막 실행 순서와 관계없이 `environments`에 rc.1, `companion`에 alpha.1을 분리해 기록합니다. 두 빌드의 각 5개 조합을 모두 검산합니다. 진행 중 표시(.pending), 누락 또는 중복된 보조 엔진 기록도 게시를 차단합니다.

**긴 초안의 단일 이모지 입력 검증**

ZIP과 TGZ를 빌드한 뒤 `npm run bench:dsh:emoji -- web` 또는 `npm run bench:dsh:emoji -- desktop`을 실행합니다. 격리한 DSH에서 10 KiB 영문 초안 끝에 영문 6자와 단일 이모지 6개를 교대로 입력합니다. 일반·급속·혼합마다 브라우저가 신뢰한 서로게이트 쌍 입력 6회를 확인합니다. 입력창·저장값·새로고침 후 복원이 모두 일치하고 모든 패턴에서 기본 저장보다 UTF-8 요청량이 감소해야 합니다.

기본 저장과 설치본을 세 쌍 비교한 결과는 `.output/save-my-ssd-1.103.14-emoji-<환경>.json`에 기록합니다. 이 시험은 기존 1 KiB 동일성 및 긴 초안 75% 감소 판정과 별개이며 게시용 기록을 대체하지 않습니다.

**DSH 시험 목록 관리**

- ZIP 두 개와 TGZ를 만든 뒤 `npm run plan:dsh`를 실행합니다. 후보 해시와 버전·OS·실행 환경별 미충족 사유를 출력하고, 남은 항목이 있으면 종료 코드 1을 반환합니다. 기존 기록과 보고서는 변경하지 않습니다. 같은 OS·실행 환경에서는 필수 버전 간 엔진 번호도 일치해야 합니다. 같은 버전의 엔진 파일이 여러 개면 통과하지 않습니다.
- 새 앱은 `npm run review:dsh:candidate -- --version 0.5.0-test.1 --asset /assets/index-HASH.js web`처럼 실제 버전과 자산 경로를 넣어 임시 빌드에서 시험합니다. 지원 중인 버전은 자산을 생략할 수 있습니다. 인수가 없으면 현재 대표 버전을 사용합니다. 임시 결과는 게시 근거로 사용하지 않습니다.
- 지원이 승인되면 `adapters/dsh-builds.ts`의 정확한 자산 매핑과 `.github/firefox/dsh-matrix.json`의 지원 목록(supported)을 맞춥니다. 이전 정책은 유지하고 적용 시작 버전(since) 순으로 항목을 추가합니다. 게시 필수 버전(required)과 환경(targets)의 모든 조합을 시험하며 대표 버전(primary)은 필수 목록에 포함합니다.
- 두 버전은 기존 schema 2의 companion을 유지합니다. 그 밖의 조합은 schema 3의 companions에 대표 버전을 제외한 결과를 버전별로 기록합니다. 게시 검사기는 릴리스 태그로 저장소 정책을 선택하고 TGZ 지원 목록과 보고서를 각각 대조합니다.

JS와 Python은 `.github/firefox/dsh-contract.json`의 동일한 경계 사례를 독립적으로 검산합니다. `node --experimental-strip-types --test tests/dsh-release.test.mjs`와 `python -B .github/firefox/test_dsh.py`를 함께 실행하세요.

## 의존성 보안 업데이트

GitHub의 Dependabot alerts와 Dependabot security updates를 켜 둡니다. `.github/dependabot.yml`은 루트 npm과 `tools/desktop`의 Go 모듈에서 보안 수정만 자동 요청합니다. 일반 버전 업데이트 PR 한도는 0입니다. 생태계별로 보안 수정을 묶어 검증합니다.

- PR 검증은 읽기 전용입니다. `npm ci`, `npm audit`, `npm run check`, `npm test`(pretest에서 Chrome·Firefox 빌드), `npm run audit:packages`, Go 모듈 검증·vet·테스트, 서명·배포·병합 정책 테스트가 모두 성공해야 합니다.
- 성공한 검증이 끝나면 별도 워크플로가 기본 브랜치의 코드로 PR을 다시 확인합니다. 같은 저장소의 서명된 Dependabot 커밋만 허용하며 npm 또는 Go 의존성 파일 이외의 변경은 자동 병합하지 않습니다. PR 코드를 쓰기 권한으로 실행하지 않습니다. 병합은 확인한 커밋 SHA로만 요청합니다. 병합 성공 시에만 반환된 커밋 SHA로 Security patch release를 실행합니다.
- 패치가 없거나 의존성 범위 밖이라 PR을 생성할 수 없는 경고, 소스 수정이 필요한 업데이트, 워크플로 변경은 수동 검토합니다. 테스트가 실패하면 원인을 확인해 수정합니다. 검증 중 main이 앞서갔다면 Dependabot PR에 `@dependabot rebase`를 요청해 최신 상태에서 검증을 다시 실행합니다. 긴급 중지는 Actions에서 **Merge verified security fixes**만 비활성화하면 됩니다.

### 보안 패치 자동 배포

1. `.github/workflows/security-patch.yml`은 main에 반영된 보안 수정 커밋을 확인합니다. 최신 정식 릴리스에 포함되지 않은 경우 패치 번호, 잠금 파일, 안내 문서와 변경 이력을 갱신합니다. Ubuntu 24.04에서 읽기 전용으로 `npm audit`와 `npm run verify`를 실행합니다.
2. 별도 게시 작업에서 ZIP 4개의 SHA-256과 소스의 버전 파일을 대조합니다. main과 태그를 원자적으로 푸시하고 초안에 올린 파일 6개의 해시까지 일치하면 정식 게시합니다. main이 먼저 바뀌어 푸시가 거절되면 최신 main에서 재실행합니다.
3. GitHub 기본 토큰으로 게시하면 release 이벤트가 후속 작업을 실행하지 않으므로 `firefox-sign.yml`을 직접 호출합니다. Mozilla 승인 대기는 기존 시간별 점검이 이어받습니다. 최종 성공은 공개 저장소의 Publish downloads와 최신 자산을 확인합니다.
4. 실패 시 Actions → Security patch release에서 main을 선택하고 `fix_sha`에 **기존 보안 수정의 전체 병합 SHA**를 넣습니다. 이미 게시된 수정이면 버전을 올리지 않고 서명·배포 확인만 재요청합니다. 태그 푸시 직후 중단됐다면 해당 패치 커밋이 main 끝에 있을 때 같은 버전으로 재개합니다. 미게시 패치가 남아 있으면 먼저 그 릴리스를 완료하세요.
