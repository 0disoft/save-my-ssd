# Firefox Gemini 새 채팅 검증 · 1.102.0

**진단 전용 유지.** 승인된 Firefox 호출 규칙과 이번 버전의 서명 설치 및 실계정 시험 자료가 없다. Chrome 승인 여부와 무관하다. 테스트용 규칙은 격리 복사본에서만 사용한다.

## 검토 순서

1. npm run build 이후 npm run review:gecko-build -- --account 를 대화형 터미널에서 실행한다. 별도 Firefox 프로필에 시험 계정으로 직접 로그인한다. 빈 Gemini 새 채팅에서 임시 입력·삭제를 허용할 때만 YES를 입력한다. 전송은 없다. 계정 확인은 작업자 확인이며 로그인 정보는 수집하지 않는다. 수집물은 검토용이며 자동으로 정책에 들어가지 않는다.
2. Firefox 호출 위치와 타이머 콜백을 독립 검토한다. 검토한 서명만 adapters/gecko-live.ts의 geckoGeminiRules에 반영하고 core/catalog.ts의 해당 정책 검토일과 증빙 경로를 확정한 뒤 npm run freeze:candidate -- firefox-gemini 를 실행한다. 규칙이 비어 있으면 중단된다. 이 ZIP은 비공개 시험용이다. 이때부터 같은 Firefox 세부 버전과 원본 ZIP을 유지한다.
3. npm run review:gecko-build -- --account --candidate 로 서명마다 다시 수집한다. 최초 탐색본은 후보 ZIP의 자료로 재사용할 수 없다. 첫 확인과 3초 이상 뒤 저장값·완료 횟수가 같고 임시 초안 삭제가 확인되어야 한다.
4. 원본 후보 ZIP으로 Mozilla 비공개 서명을 받은 후 npm run review:gecko-package -- --signed previous.xpi current.xpi --candidate 를 실행한다. Firefox가 서명을 확인해야 하며 새 설치와 업그레이드에서 권한·통계·철회가 모두 통과해야 한다. 설치 시험은 로컬 모의 페이지에서 실행한다. ZIP 임시 설치나 과거 서명본 리허설은 대체 자료가 아니다.
5. 같은 서명본에서 별도 승인을 받아 두 시험 계정, 실제 전송, 계정·대화·탭 전환, IME·붙여넣기·오프라인, 동기 조회·삭제·전체 삭제, 뒤로가기·복원·백그라운드·닫기·새로고침을 검증한다. 일반·빠른·혼합 각각 5쌍 이상 순서를 교대한다. 최초 및 3초 뒤 불일치·미완료·실패 0, 혼합 입력 UTF-8 요청량 감소 70% 이상, 빠른 입력 1→1 및 조정 0, CPU 증가 없음과 p95 추가 지연 10ms 이내를 확인한다. 실제 디스크 쓰기량과 구분한다.
6. 독립 검토한 단일 results 항목에 approval과 review를 담고 digest는 JSON.stringify(results)의 SHA-256으로 둔다. review.install은 설치 보고서, review.captures는 서명별 재수집 보고서 배열이다. review.builds의 혼합 행과 normal, rapid 각각에 installed(현재 XPI SHA-256), browserVersion, archive(원본 ZIP SHA-256), version, fingerprint, signature, build를 일치시킨다. scripts/trials.mjs의 기존 측정·전환 조건도 모두 적용된다.

```sh
npm run review:gecko-gemini -- --candidate --capture capture.json --install install.json --previous previous.xpi --current current.xpi --dossier review.json
```

서명이 여러 개면 --capture를 배열 순서대로 반복한다. blocked는 종료 코드 1이다. reviewed도 자동 승격하지 않는다. 검토 완료 후에만 geckoReviews에 등록하고 정식 빌드와 독립 재빌드의 원본 ZIP 해시를 다시 대조한다.

## 로컬 확인 기록

Windows Firefox 162.0.2에서 수명주기 모의 시험 18개, 1.101.0 → 1.102.0 임시 설치 및 1.78.0 → 1.78.1 서명본 리허설을 통과했다. 실제 1.102.0 서명본 결과는 없다.

후보 빌드 분기로 공통 빌드 스크립트 지문이 바뀌어 Chrome 시험판 핀을 갱신했다. 변경 전후 동일 버전의 정규화 ZIP SHA-256은 다음과 같이 동일했다. 정식 승인은 추가하지 않았다.

- Chrome ddc04b0273203a92f6142a54d12d0f2b48cb97894e49bbf4401f57ef2c5d03b7
- Firefox e2c6021862f6c1dd3eeb955f17841aaed7d3021bd8a2319be81036141d2a944a
- Chrome 시험판 13dbc14b97aab0763ebe3c0e350b0e51d9ddb83ee2aa574031c9747b8eb209bd
