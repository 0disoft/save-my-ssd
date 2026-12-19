@echo off
setlocal EnableExtensions DisableDelayedExpansion
pushd "%~dp0" || exit /b 1
node Manage.mjs "%~1"
if errorlevel 1 goto failed
if "%~1"=="" goto launch
if /i "%~1"=="chrome" goto launch
if /i "%~1"=="firefox" goto launch
popd
exit /b 0
:launch
popd
"%LOCALAPPDATA%\SaveMySSD\Portable\current\Launch.cmd" "%~1"
:failed
echo Check Node.js 22+, extract the complete archive and close both portable browsers before updating.
popd
if "%~1"=="" pause
exit /b 1
