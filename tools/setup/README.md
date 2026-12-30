# Windows에서 설치하기

Windows x64에서 Git, GitHub CLI, Node.js 22 이상(npm 포함), 데스크톱 Firefox가 필요합니다.
GitHub CLI를 사용하는 이 개발자용 설치 방식에서는 `gh auth login`을 마치고 Firefox를 닫으세요.
평소 사용하는 Windows 계정으로 실행하세요. Mozilla 서명 키는 필요 없습니다.

## 처음 설치

`save-my-ssd` 하위 폴더가 없는 위치에서 PowerShell 또는 명령 프롬프트로 아래 중 한 줄을 실행합니다.

### Chrome for Testing + Firefox

```powershell
cmd /d /c "gh repo clone 0disoft/save-my-ssd -- --depth 1 && powershell -NoProfile -File save-my-ssd\tools\setup\Install.ps1 -Testing"
```

Chrome for Testing과 Playwright를 설치해 전용 프로필에서 개발자 모드를 켜고 확장을 활성화합니다.
다음부터 바탕 화면의 **Save My SSD - Chrome** 바로가기로 여세요.
일반 Chrome의 로그인과 설정은 공유하지 않습니다. 설치 대상은 확장이며 Chrome for Testing 자체는 고정 버전을 사용합니다.

### 기존 Chrome + Firefox

```powershell
cmd /d /c "gh repo clone 0disoft/save-my-ssd -- --depth 1 && powershell -NoProfile -File save-my-ssd\tools\setup\Install.ps1"
```

일반 Google Chrome이 설치돼 있어야 합니다. 등록되지 않은 경우 열린 확장 관리 화면에서 개발자 모드를 켜고
**압축해제된 확장 프로그램을 로드**로 `%LOCALAPPDATA%\SaveMySSD\Chrome`을 선택하세요.
설치기는 최대 5분간 등록을 기다립니다. [Chrome 137 이후 일반 Chrome의 CLI 제약](https://groups.google.com/a/chromium.org/g/chromium-extensions/c/1-g8EFx2BBY) 때문에 첫 등록은 직접 해야 합니다.
자동 업데이트를 위해 개발자 모드를 계속 켜 두세요.

## 재실행과 프로필 선택

이미 복제했다면 저장소 루트에서 `powershell -NoProfile -File tools\setup\Install.ps1`을 실행합니다.
전용 모드는 `-Testing`을 붙이세요. 일반 Chrome은 마지막으로 사용한 프로필을 선택하며 `-ChromeProfile "Profile 1"`로 지정할 수 있습니다.
Firefox는 기본 프로필에 Mozilla 서명 XPI를 영구 설치합니다. 설치 경로가 여러 개라면
`-FirefoxProfile "프로필의 전체 경로"`를 추가하세요. Firefox를 한 번도 실행한 적이 없으면 초기화 창이 열릴 수 있습니다.
최신판 서명 대기 중에는 사용 가능한 이전 서명본을 유지하고 다음 검사에서 재확인합니다.

## 업데이트 확인

사용자별 `SaveMySSD-Updates` 작업 하나가 로그인 시와 30분마다 최신 정식 릴리스의 확장 파일과 SHA-256을 확인합니다.
마지막으로 설치한 Chrome 모드와 Firefox 프로필 한 쌍을 관리합니다. GitHub CLI 로그인은 유지하세요.
일반 Chrome은 실행 중 확장을 다시 로드합니다. Chrome for Testing과 Firefox는 해당 브라우저가 닫혀 있는 검사 시점에 업데이트합니다.
작업은 사용자의 브라우저를 강제 종료하지 않습니다. 사이트 권한과 사이트별 자동 최적화는 별도로 설정하세요.

```powershell
Get-ScheduledTaskInfo SaveMySSD-Updates
Get-Content "$env:LOCALAPPDATA\SaveMySSD\DesktopUpdater\updates.log" -Tail 10
```

수동 검사는 `Start-ScheduledTask SaveMySSD-Updates`, 아래 예약 자동 복구를 사용하지 않는 경우 자동 업데이트 중지는 `Disable-ScheduledTask SaveMySSD-Updates`로 실행합니다.
확장을 삭제하려면 먼저 예약 작업을 중지하고 브라우저의 확장 관리 화면에서 제거하세요.

### 예약 자동 복구 (선택)

기존 일반 Chrome과 Firefox용 예약을 보호하려면 저장소 루트에서 아래 명령을 한 번 실행합니다. 설치된 `Updater`와 `DesktopUpdater`를 지원합니다.

```powershell
powershell.exe -NoProfile -File .\tools\setup\RepairSchedule.ps1 -Enable
```

`SaveMySSD-Updates-ScheduleCheck`가 로그인 시와 30분마다 예약을 확인합니다. 활성화 직후에도 확인하고 첫 예약 점검은 약 1분 후 실행합니다. 업데이트 예약이 삭제되거나 비활성화되면 복구하고 약 1분 뒤 첫 업데이트를 실행합니다. 정상 예약의 다음 실행 시간은 유지합니다. 복구 이력은 `%LOCALAPPDATA%\SaveMySSD\schedule-check.log`에 남습니다. 점검 작업 자체가 사라지면 활성화 명령을 다시 실행하세요.

복구만 끄려면 첫 줄을, 자동 업데이트까지 중단하려면 두 줄 모두 실행하세요.

```powershell
& "$env:LOCALAPPDATA\SaveMySSD\RepairSchedule.ps1" -Disable
Disable-ScheduledTask -TaskName SaveMySSD-Updates
```
