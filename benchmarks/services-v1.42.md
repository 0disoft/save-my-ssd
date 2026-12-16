# v1.42 환경별 시험 · 2026-12-17

임시 비로그인 창에서 전송 없이 실행했습니다. Chrome 158.0.8127.108과 Firefox 162.0을 사용했습니다. 각 숫자는 한 차례 측정한 최상위 문서의 메서드 호출입니다. 워커, 브라우저 내부 저장 및 물리 디스크 쓰기를 포함하지 않습니다.

| 환경 | Chrome IndexedDB put / localStorage set | Firefox IndexedDB put / localStorage set |
|---|---:|---:|
| ChatGPT | 0 / 7 | 0 / 8 |
| Gemini | 0 / 0 | 0 / 0 |
| Grok | 0 / 11 | 0 / 11 |
| Claude | 입력창 시간 초과 | 입력창 시간 초과 |
| DeepSeek | 입력창 시간 초과 | 입력창 시간 초과 |

- `npm run review:guest`에서 ChatGPT는 짧은 영문 입력과 한글 512자 삽입을 수용했습니다. 두 브라우저 모두 mobile-textarea였고 대상 DB를 확인하지 못했습니다. Chrome에서 기존 서명에 필요한 파일은 3개 중 0개만 일치했고 Firefox에는 실사이트 서명이 없습니다.
- `npm run review:services`에서 나머지 네 사이트는 2만 자 삽입 후 350ms 간격으로 10자를 입력하는 방식입니다. Grok에서 localStorage 완료 추정량은 양쪽 모두 2,354 B였습니다. 입력 전에도 Chrome 15회, Firefox 7회가 관측됐습니다. 입력과의 인과관계는 미확인입니다.
- `npm run review:accounts -- chrome` 또는 `firefox`는 별도 시험 계정 두 개가 필요한 수동 기준 시험입니다. 새 임시 창에서 시험용 기존 대화에 무작위 표식을 넣고 계정 전환 후 복원을 확인합니다. 전송 시험은 추가로 `--send`를 지정하고 화면에서 확인해야 합니다. 계정 전환 자체는 시험자가 확인합니다. 이 시험만으로 정책을 승인하지 않습니다.
- `npm run review:policies`로 신규 승인에 부족한 근거를 확인합니다. 5쌍 이상에서 입력 수가 같고, 80% 이상의 쌍에서 완료 건수가 20% 이상 줄고, 총 CPU 시간이 증가하지 않고 프로세스 쓰기 합계가 줄어야 합니다. 실패와 복원 불일치는 허용하지 않습니다. 코드 지문은 자료와 구현의 일치 여부를 검사합니다. 실측의 진위를 보증하지 않습니다.
- `node benchmarks/adaptive-soak.mjs`는 합성 Chromium 문서에서 한 시간씩 시계를 전진시켜 8번 깨웁니다. 실제 키 입력 이벤트와 IndexedDB 완료, 초안 일치 및 타이머 원복을 검사합니다. 실시간 장기 운용과 설치판 비용 평가는 별개입니다.
- Firefox 설치판에서 로컬 시험 페이지에 자동 모드를 설정하고 정책 승인을 주지 않은 경우 250 KiB 입력 11건이 모두 완료됐고 조정은 0건이었습니다. 재현하려면 SMS_ENGINE=mozilla, SMS_MODE=adaptiveControl로 `npm run installed`를 실행합니다.

신규 사이트와 기존 대화, Firefox의 초안 조정은 보류했습니다. 기존 Chrome 새 채팅 정책도 과거에 확인한 자산과 저장 조건이 모두 일치할 때만 실행됩니다.