# Save My SSD

Chrome과 Firefox에서 현재 탭의 저장소 API를 확인하는 확장 프로그램입니다. v0.1.0에서는 기존 채팅 입력창을 그대로 사용합니다. 이전 시제품의 별도 초안 편집기는 제거했습니다.

## 사용 방법

1. ChatGPT, Gemini, Claude, Grok 또는 DeepSeek 웹사이트를 엽니다.
2. 도구 모음에서 Save My SSD를 클릭합니다.
3. 팝업에서 IndexedDB, localStorage, sessionStorage의 확인 결과를 봅니다. 사이트 권한이나 브라우저 설정을 변경한 경우 팝업을 다시 열거나 **현재 탭 다시 확인**을 누릅니다.

**API 확인됨**은 확장의 격리된 실행 환경에서 세 API 객체에 접근할 수 있다는 뜻입니다. 사이트가 실제로 이 API를 사용하는지, 데이터 저장이 성공하는지 또는 얼마나 쓰는지는 알 수 없습니다. 일부 API가 차단되면 항목별로 표시합니다. 지원 대상 밖이거나 탭 정보에 접근할 수 없으면 검사를 실행하지 않습니다.

v0.1.0에는 저장 활동 계측이나 자동 최적화 기능이 없습니다. [서비스별 실측 기록](STORAGE.md)은 별도 환경에서 수행한 조사 결과입니다.

## 권한과 개인정보

- `activeTab`으로 사용자가 확장을 연 탭의 주소를 일시 확인합니다. `sites.ts`에 등록된 HTTPS 호스트만 검사합니다.
- `scripting`으로 해당 탭의 최상위 문서에서 API 객체의 노출 여부만 확인합니다. 저장된 키나 값, 채팅 내용, 입력창을 읽거나 변경하지 않습니다.
- 팝업을 열거나 다시 확인할 때만 실행합니다. 상시 실행 스크립트, 백그라운드 작업, 통계 보관, 외부 전송은 없습니다.

## 로컬 설치

먼저 `npm ci`와 `npm run build`를 실행합니다. 배포 ZIP을 사용하는 경우 브라우저에 맞는 파일을 풀고 해당 폴더를 사용합니다.

- Chrome에서 `chrome://extensions`를 열고 개발자 모드를 켠 뒤 **압축해제된 확장 프로그램 로드**로 `.output/chrome-mv3`를 선택합니다.
- Firefox에서 `about:debugging#/runtime/this-firefox`를 열고 **임시 부가 기능 로드**로 `.output/firefox-mv3/manifest.json`을 선택합니다. 재시작하면 제거됩니다.

## 검증

Node.js 26과 npm을 사용했습니다.

```sh
npm ci
npx playwright install chromium firefox
npm run check
npm test
```

`npm test`는 두 브라우저의 MV3 패키지를 새로 빌드합니다. 사이트 판별과 권한 오류, 탭 전환, API별 제한, 패키지 권한을 검사합니다. Chromium에서는 빌드한 확장의 도구 모음 팝업을 열고, Firefox에서는 빌드한 팝업을 모의 확장 API와 연결합니다. 두 테스트 모두 모의 웹페이지에서 수행하며 실제 계정에는 접근하지 않습니다.
