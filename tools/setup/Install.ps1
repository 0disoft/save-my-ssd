[CmdletBinding()]
param(
  [switch]$Testing,
  [string]$ChromeProfile,
  [string]$FirefoxProfile
)
$ErrorActionPreference='Stop'
$root=Join-Path $env:LOCALAPPDATA 'SaveMySSD'
$target=Join-Path $root 'DesktopUpdater'
$taskName='SaveMySSD-Updates'
$gh=(Get-Command gh.exe -CommandType Application | Select-Object -First 1).Source
$node=(Get-Command node.exe -CommandType Application | Select-Object -First 1).Source
$old=Get-ScheduledTask -TaskName $taskName -ErrorAction SilentlyContinue
if($old -and ($old.State -eq 'Running' -or $old.Actions.WorkingDirectory -notin @($target,"$root\Updater"))){
  throw 'Existing update task is running or belongs to another installation'
}
function Find-Browser($relative) {
  foreach($prefix in @($env:ProgramFiles,${env:ProgramFiles(x86)},$env:LOCALAPPDATA)){
    if($prefix -and (Test-Path -LiteralPath "$prefix\$relative" -PathType Leaf)){return "$prefix\$relative"}
  }
  throw "Install $relative first"
}

function Resolve-FirefoxProfile {
  if($FirefoxProfile){return (Resolve-Path -LiteralPath $FirefoxProfile).Path}
  $base=Join-Path $env:APPDATA 'Mozilla\Firefox'
  $ini=Join-Path $base 'installs.ini'
  if(!(Test-Path -LiteralPath $ini)){
    Write-Host 'Initializing Firefox. Close Firefox after the first launch.'
    Start-Process -FilePath $ff -WindowStyle Normal
    for($i=0;$i -lt 90 -and !(Test-Path -LiteralPath $ini);$i++){Start-Sleep 1}
  }
  $dirs=@(Get-Content -LiteralPath $ini -Encoding UTF8 | ForEach-Object {
    if($_ -match '^Default=(.+)$'){
      $path=$Matches[1]
      if(![IO.Path]::IsPathRooted($path)){$path=Join-Path $base $path}
      if(Test-Path -LiteralPath $path -PathType Container){(Resolve-Path -LiteralPath $path).Path}
    }
  } | Sort-Object -Unique)
  if($dirs.Count -ne 1){throw "Specify -FirefoxProfile with the full profile path. Found: $dirs"}
  return $dirs[0]
}

$ff=Find-Browser 'Mozilla Firefox\firefox.exe'
$firefoxDir=Resolve-FirefoxProfile
if(!(Test-Path -LiteralPath $firefoxDir -PathType Container)){throw 'Invalid Firefox profile'}
$folder=Join-Path $root 'Chrome'
$userData=Join-Path $env:LOCALAPPDATA 'Google\Chrome\User Data'
$launchArgs=''
if($Testing){
  if($ChromeProfile){throw 'Chrome for Testing uses a separate profile'}
  $folder=Join-Path $root 'TestingExtension'
  $userData=Join-Path $root 'TestingProfile'
  $ChromeProfile='Default'
  $engine=Join-Path $root 'playwright-1.66.0'
  $library=Join-Path $engine 'node_modules\playwright'
  if(!(Test-Path -LiteralPath "$library\package.json")){
    & npm.cmd install --prefix $engine --no-save --no-audit --no-fund --ignore-scripts playwright@1.66.0
    if($LASTEXITCODE -ne 0){throw 'Playwright installation failed'}
  }
  $env:PLAYWRIGHT_BROWSERS_PATH=Join-Path $env:LOCALAPPDATA 'ms-playwright'
  $chrome=Join-Path $env:PLAYWRIGHT_BROWSERS_PATH 'chromium-1259\chrome-win64\chrome.exe'
  if(!(Test-Path -LiteralPath $chrome)){
    & $node "$library\cli.js" install --no-shell chromium
    if($LASTEXITCODE -ne 0 -or !(Test-Path -LiteralPath $chrome)){throw 'Chrome for Testing download failed'}
  }
  $launchArgs='--user-data-dir="'+$userData+'" --load-extension="'+$folder+'" --no-first-run --no-default-browser-check'
} else {
  $chrome=Find-Browser 'Google\Chrome\Application\chrome.exe'
  if(!$ChromeProfile -and (Test-Path -LiteralPath "$userData\Local State")){
    $ChromeProfile=(Get-Content -LiteralPath "$userData\Local State" -Raw -Encoding UTF8 | ConvertFrom-Json).profile.last_used
  }
  if(!$ChromeProfile){$ChromeProfile='Default'}
  if($ChromeProfile -notmatch '^(Default|Profile [0-9]+)$'){throw 'Set -ChromeProfile to Default or Profile N'}
}

Write-Host "Firefox profile: $firefoxDir"
Write-Host "Chrome profile: $userData\$ChromeProfile"
$stage=Join-Path $root ('setup-'+[guid]::NewGuid())
New-Item -ItemType Directory -Path $stage -Force | Out-Null
foreach($file in 'Update.ps1','install.cjs','testing.cjs'){
  Copy-Item -LiteralPath "$PSScriptRoot\$file" -Destination $stage
}
@{gh=$gh;node=$node;firefox=$ff;firefoxProfile=$firefoxDir;chrome=$chrome;chromeProfile=$ChromeProfile;
  userData=$userData;folder=$folder;testing=[bool]$Testing;launchArgs=$launchArgs;library=$library} |
  ConvertTo-Json | Set-Content -LiteralPath "$stage\config.json" -Encoding UTF8
& "$stage\Update.ps1" -Setup
if($Testing){
  $link=(New-Object -ComObject WScript.Shell).CreateShortcut([IO.Path]::Combine([Environment]::GetFolderPath('DesktopDirectory'),'Save My SSD - Chrome.lnk'))
  $link.TargetPath=$chrome
  $link.Arguments=$launchArgs
  $link.Save()
}
$backup=Join-Path $root ('old-updater-'+[guid]::NewGuid())
$user=[Security.Principal.WindowsIdentity]::GetCurrent().Name
$action=New-ScheduledTaskAction -Execute "$env:SystemRoot\System32\WindowsPowerShell\v1.0\powershell.exe" -Argument ('-NoLogo -NonInteractive -NoProfile -WindowStyle Hidden -File "'+$target+'\Update.ps1"') -WorkingDirectory $target
$trigger=New-ScheduledTaskTrigger -Once -At (Get-Date).AddMinutes(30) -RepetitionInterval (New-TimeSpan -Minutes 30)
$login=New-ScheduledTaskTrigger -AtLogOn -User $user
$settings=New-ScheduledTaskSettingsSet -StartWhenAvailable -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -MultipleInstances IgnoreNew -ExecutionTimeLimit (New-TimeSpan -Minutes 5)
$principal=New-ScheduledTaskPrincipal -UserId $user -LogonType Interactive -RunLevel Limited
if(Test-Path -LiteralPath $target){[IO.Directory]::Move($target,$backup)}
try {
  [IO.Directory]::Move($stage,$target)
  Register-ScheduledTask -TaskName $taskName -Action $action -Trigger @($trigger,$login) -Settings $settings -Principal $principal -Description 'Check stable Save My SSD releases for Chrome and Firefox' -Force | Out-Null
} catch {
  if(Test-Path -LiteralPath $target){[IO.Directory]::Move($target,$stage)}
  if(Test-Path -LiteralPath $backup){[IO.Directory]::Move($backup,$target)}
  throw
}
Write-Host "Save My SSD installed. Updates at logon and every 30 minutes. Log: $target\updates.log"
