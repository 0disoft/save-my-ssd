# Save My SSD 1.103.0 출시 검수

> 아래 검수 기록과 해시는 화면 개편 전(0a96b6c) 기준입니다. 개편 후 패키지의 출시 증빙으로 재사용하지 않습니다.

대상은 31ed054에서 시작한 1.94–1.103 로드맵이다. 일반 Chrome의 기존 ChatGPT 승인과 Gemini 실험 동의를 유지한다. Firefox의 두 서비스는 진단 전용이다. 새 정책의 승격과 DSH 게시를 보류한다.

| 단계 | 검수 결과 | 확인한 구현과 한계 |
| --- | --- | --- |
| 1.94 | 충족 | scripts/preview-archive.mjs와 scripts/preview.mjs에서 파일 순서·시간·압축·도구 정보를 고정하거나 기록한다. 두 번 빌드한 22개 파일과 ZIP 해시가 일치했다. JS 77,428 / 77,452 B, 공유 정책 10,387 / 10,500 B다. |
| 1.95 | 충족 | scripts/review-matrix.mjs의 packageInventory와 core/policies.ts의 approvals, ui/timing.ts를 대조했다. Chrome 정식 1개와 실험 1개, Firefox 정식 0개다. 팝업과 설정 양쪽이 패키지별 상한을 표시한다. |
| 1.96 | 충족 | core/history-limits.ts의 decision과 entrypoints/options/history.ts의 showImpact가 같은 판단을 사용한다. 최근 7일과 30일, 회귀·미완료·동의·캐시 무효화·추가 쓰기 여부를 검사했다. |
| 1.97 | 구현 충족, 게시 보류 | benchmarks/dsh-release.mjs의 scanMeasurements와 .github/firefox/dsh.py가 정책 행렬을 검증한다. 세 번째 모의 빌드, 누락·중복·엔진·후보 불일치와 과거 형식을 시험했다. 게시 필수 10개 조합은 전부 미제출이다. |
| 1.98 | Windows 표본 충족 | adapters/dsh-renderer.ts와 optimizers/dsh-draft.ts에서 단일 코드 포인트와 정확한 접미사를 대조한다. 4,096 단위 경계, 2초 상한과 조합·삭제·충돌 시 즉시 처리 규칙을 유지한다. |
| 1.99 | 검증 경로 구현, 승인 전 | scripts/candidate-build.mjs와 scripts/candidate.mjs에서 두 서비스의 후보 ZIP을 따로 동결·재빌드했다. Preview와 후보의 누락·교차 중복·버전 차이를 검사한다. 승인된 실사이트 후보를 실제 게시한 결과는 없다. |
| 1.100 | 기존 정책 유지 | scripts/trials.mjs의 drainedPair와 drainedRapid가 두 예약과 마지막 완료를 검사한다. 모의 급속 입력은 2→2로 20% 감소 기준을 입증하지 못했다. |
| 1.101 | 실험 유지 | adapters/stable-gemini.ts의 같은 키 동기 조회와 다른 키 격리를 검사했다. 병행 시험에서 급속 대조군이 3회 저장돼 실패했다. 입력별 실제 간격을 검사하도록 보강한 뒤 단독 재실행은 1→1, 조정 0회였다. 최초 실패 원인은 확정되지 않았다. 실사이트 4개 서명의 검증은 별개다. |
| 1.102 | 진단 유지 | scripts/gecko-proof.mjs와 benchmarks/gecko-package.mjs가 수집·설치·브라우저를 대조한다. Firefox 162.0.2에서 ZIP 신규 설치와 1.102.0→1.103.0 교체 후 권한·통계·철회를 확인했다. 미서명 자료는 거부됐다. |
| 1.103 | 재현 완료, 수정·승격 보류 | benchmarks/gecko-lifecycle.mjs와 scripts/trials.mjs에서 동기 저장과 트랜잭션 완료를 구분한다. 최신 ZIP에서도 경합 시 3회 모두 유실됐다. 안전한 수정 전후 대조와 독립 검토가 없으므로 gecko-close-unresolved를 유지한다. |

## 현행 파일과 검증 범위

- 일반 Chrome ZIP SHA-256 0772dc2af5d7a3946d1ae873b1fb1827d972687fc5753ea2412636dfbed23eda
- Firefox ZIP SHA-256 842b0692b8c9193fa192c5cfb7686604eabe7274220b47cf4e7c15937e229784
- Draft Preview ZIP SHA-256 487e84d26e8334e65c5d36478a2d1df9bf0fd01a9ace1e87fbf153c5a37c678e
- DSH TGZ SHA-256 d9d7c291a3fb8b447020e00291ab636502a2ccb31f09a6303badef48a5d38823

Windows DSH 0.4.0-rc.1 웹 Chromium 160.0.8195.19와 데스크톱 152.0.7977.169에서 임시 프로필과 로컬 모의 서버로 시험했다. 10 KiB 초안에 이모지를 포함한 12회 입력을 일반·급속·혼합별로 3회씩 비교했다. 두 환경 모두 세 패턴의 요청 바이트 감소율 중앙값이 91.65%다. 각 환경의 조정군 9건 모두 12회에서 1회로 줄었고 저장값과 재개 후 입력창이 일치했다. 이 값은 물리 디스크 쓰기 감소율이 아니다. 기본 크기별 게시 검증과 Linux 결과를 대신하지 않는다.

Firefox의 기존 모의 시나리오 18개가 통과했다. 별도 review:gecko-contention은 실패했다. 경합 없는 지연 저장과 경합 중 기본 저장은 각각 3/3 통과했고 경합 중 지연 저장은 0/3 통과했다. [10단계 원본 기록](firefox-v1.103.md)의 ZIP은 안내 문구 변경 전 파일이다. 이번 재검증은 위 Firefox ZIP으로 실행했다.

Chrome 모의 설치는 격리 프로필과 임시 호스트 권한을 이용했다. 두 사이트 모두 Preview와 정식 후보 4개 서명씩 실계정 자료가 필요하다. 정식 서명별 일반·급속·혼합 각 5쌍 이상과 별도 전환 검증을 요구한다. 실제 계정 전송, Mozilla 서명, 공개 배포는 수행하지 않았다.
