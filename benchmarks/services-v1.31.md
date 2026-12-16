# 추가 서비스 적격성 검토 · 2026-12-16

`npm run review:services`는 Chrome과 Firefox의 임시 창에서 비로그인 상태를 측정합니다. 비어 있는 입력창에서만 실행합니다. 4.3초 대기 표본 이후 시험용 문자열 2만 자를 한 번에 넣고 350ms 간격으로 10자를 추가해 1.8초 후 집계합니다. 전송하지 않습니다. 입력 중 사이트가 자체적으로 서버와 통신할 수 있습니다. 측정 범위는 최상위 문서의 IndexedDB 메서드와 localStorage 메서드입니다.

| 환경 | 입력 구간 IndexedDB put | localStorage set | localStorage 완료량 추정 |
|---|---:|---:|---:|
| Gemini, Chrome 158 | 0 | 0 | 0 B |
| Gemini, Firefox 162 | 0 | 0 | 0 B |
| Grok, Chrome 158 | 0 | 11 | 2,354 B |

Grok은 유휴 구간에도 localStorage set 15회와 완료량 추정 3,677 B가 관측되었습니다. 호출만으로 초안 여부를 추론할 수 없습니다. Firefox Grok에서는 입력 포커스를 확인할 수 없었습니다. Claude와 DeepSeek는 두 브라우저 모두 제한 시간 안에 입력창을 확보하지 못했습니다. 결과가 없는 조건은 0으로 대체하지 않습니다.

한 번의 짧은 시험으로 장기 효과를 판단하지 않습니다. 추가 서비스 승인은 보류했습니다. 시험용 notes.example의 150/300/600ms 규칙은 실제 서비스의 증거가 아닙니다.
