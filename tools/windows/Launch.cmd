@echo off
setlocal EnableExtensions DisableDelayedExpansion
pushd "%~dp0" || exit /b 1
if not exist Chrome\manifest.json goto failed
if not exist Firefox\manifest.json goto failed
if /i "%~1"=="firefox" goto firefox
if /i "%~1"=="chrome" goto chrome
if not "%~1"=="" goto usage
:chrome
set "PLAYWRIGHT_BROWSERS_PATH=%LOCALAPPDATA%\ms-playwright"
set "CFT=%PLAYWRIGHT_BROWSERS_PATH%\@BUILD@\chrome-win64\chrome.exe"
if exist "%CFT%" goto launch
echo Downloading Chrome for Testing using Playwright...
call npx.cmd --yes playwright@@PLAYWRIGHT@ install --no-shell chromium
if errorlevel 1 goto failed
if not exist "%CFT%" goto failed
:launch
echo Starting Chrome for Testing with @BASE@ in a separate profile...
start "" "%CFT%" "--user-data-dir=%LOCALAPPDATA%\SaveMySSD\Portable\profiles\chrome" "--load-extension=%CD%\Chrome" --no-first-run --no-default-browser-check chrome://extensions/
if errorlevel 1 goto failed
if /i "%~1"=="chrome" goto done
:firefox
echo Starting Firefox with @BASE@ as a temporary add-on...
call npx.cmd --yes web-ext@10.10.0 run --no-input --no-reload --no-config-discovery --source-dir Firefox --firefox-profile "%LOCALAPPDATA%\SaveMySSD\Portable\profiles\firefox" --keep-profile-changes --start-url about:debugging#/runtime/this-firefox
if errorlevel 1 goto failed
:done
popd
exit /b 0
:usage
echo Usage: Start.cmd [chrome^|firefox]
popd
exit /b 2
:failed
echo Please extract the entire ZIP, install Node.js 22+ with npm and Firefox, and check your connection.
popd
pause
exit /b 1
