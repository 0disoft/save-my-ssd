@BASE@ / Windows x64

자동 실행
1. Node.js 22 이상(npm 포함)과 Firefox를 설치합니다. 처음 실행할 때 인터넷 연결이 필요합니다.
2. ZIP을 보관할 폴더에 모두 풀고 Start.cmd를 실행합니다. 브라우저가 열릴 때까지 명령 창을 유지합니다.
3. Chrome for Testing과 Firefox가 각각 별도 프로필로 열립니다. 기존 로그인은 공유되지 않습니다.
   한쪽만 실행하려면 PowerShell에서 .\Start.cmd chrome 또는 .\Start.cmd firefox를 실행합니다.

Chrome for Testing은 Playwright @PLAYWRIGHT@로 준비하며 전용 프로필을 사용합니다.
Firefox는 Mozilla web-ext 10.10.0으로 매번 새 임시 프로필을 사용합니다. 종료 후에는 다시 실행하세요.
일상 계정용 프로필에는 개발용 설정을 적용하지 마세요. 사이트 자동 실행과 통계 보관은 기본적으로 꺼져 있습니다.

일반 Google Chrome에 설치
chrome://extensions 에서 개발자 모드를 켜고 압축해제된 확장 프로그램 로드로 Chrome 폴더를 선택합니다.
등록 후에는 폴더를 이동하거나 지우지 마세요. 일반 Chrome에서는 최초 등록을 CLI로 할 수 없습니다.
Firefox 미서명판은 영구 설치할 수 없습니다.

이 패키지에는 정식 Chrome 및 Firefox 파일이 들어 있습니다. Draft Preview는 포함하지 않습니다.
