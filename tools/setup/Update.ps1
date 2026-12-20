param([switch]$Setup)
$ErrorActionPreference='Stop'
$env:GH_PROMPT_DISABLED='1'
$repo='0disoft/save-my-ssd'
$fid='save-my-ssd@save-my-ssd.local'
Add-Type -AssemblyName System.IO.Compression.FileSystem

function Read-JsonFile($file) {
  Get-Content -LiteralPath $file -Encoding UTF8 -Raw | ConvertFrom-Json
}
function Write-UpdateLog($message) {
  $line="$(Get-Date -Format s) $message"
  Add-Content -LiteralPath $log -Value $line -Encoding UTF8
  Write-Output $line
}
function Get-Release {
  $raw=& $gh release view --repo $repo --json tagName,isDraft,isPrerelease,assets
  if($LASTEXITCODE -ne 0){throw 'GitHub CLI release lookup failed. Check gh auth login and repository access.'}
  $item=$raw | ConvertFrom-Json
  if($item.isDraft -or $item.isPrerelease -or $item.tagName -cnotmatch '^v[0-9]+\.[0-9]+\.[0-9]+$'){throw 'Expected stable release'}
  return $item
}
function Get-ChromeRegistration {
  if(!(Test-Path -LiteralPath $prefsPath)){return}
  $prefs=Read-JsonFile $prefsPath
  $entries=$prefs.extensions.settings.PSObject.Properties
  foreach($prop in $entries){
    if($prop.Name -cmatch '^[a-p]{32}$' -and $prop.Value.path -eq $folder){
      return [pscustomobject]@{
        Id=$prop.Name
        Version=$prop.Value.service_worker_registration_info.version
        Disabled=[bool]$prop.Value.disable_reasons
        Developer=($prefs.account_values.extensions.ui.developer_mode -or $prefs.extensions.ui.developer_mode)
      }
    }
  }
}
function Get-FirefoxRegistration($dir) {
  if(!(Test-Path -LiteralPath "$dir\extensions.json")){return}
  $a=(Read-JsonFile "$dir\extensions.json").addons | Where-Object id -eq $fid
  if(!$a){return}
  if(!$a.active -or $a.signedState -ne 2 -or $a.location -ne 'app-profile'){throw 'Check Firefox registration or disabled extension'}
  return $a.version
}
function Get-PackageFile($name) {
  $asset=$release.assets | Where-Object name -eq $name
  if(!$asset){return $null}
  if($asset.digest -notmatch '^sha256:[0-9a-f]{64}$' -or $asset.state -ne 'uploaded'){throw 'Invalid asset metadata'}
  $path=Join-Path $homeDir $name
  if(!(Test-Path -LiteralPath $path) -or ('sha256:'+(Get-FileHash -LiteralPath $path).Hash) -ne $asset.digest){
    & $gh release download $release.tagName --repo $repo --pattern $name --dir $PSScriptRoot --clobber
    if($LASTEXITCODE -ne 0){throw "Download failed $name"}
  }
  if(('sha256:'+(Get-FileHash -LiteralPath $path).Hash) -ne $asset.digest){throw "Digest mismatch $name"}
  $zip=[IO.Compression.ZipFile]::OpenRead($path)
  try {
    $reader=[IO.StreamReader]::new($zip.GetEntry('manifest.json').Open())
    try {$manifest=$reader.ReadToEnd() | ConvertFrom-Json} finally {$reader.Dispose()}
    if($manifest.version -cne $version -or $manifest.name -cne 'Save My SSD'){throw 'Unexpected manifest'}
    if($name.EndsWith('.xpi')){
      if($manifest.browser_specific_settings.gecko.id -cne $fid -or !$zip.GetEntry('META-INF/mozilla.rsa')){throw 'Expected signed Firefox package'}
    } elseif($manifest.background.service_worker -ne 'background.js' -or !$zip.GetEntry('background.js')){throw 'Expected Chrome package'}
  } finally {$zip.Dispose()}
  return $path
}
function Install-FirefoxPackage($dir,$file) {
  if(Get-NetTCPConnection -LocalPort 2828 -State Listen -ErrorAction SilentlyContinue){throw 'Firefox installer busy'}
  $argsLine='-headless -no-remote -profile "'+$dir+'" -marionette about:blank'
  Start-Process -FilePath $ff -ArgumentList $argsLine -WindowStyle Hidden
  for($i=0;$i -lt 30;$i++){
    Start-Sleep -Milliseconds 500
    $listener=Get-NetTCPConnection -LocalPort 2828 -State Listen -ErrorAction SilentlyContinue | Select-Object -First 1
    if($listener){break}
  }
  if(!$listener){throw 'Firefox installer did not start'}
  $owner=Get-CimInstance Win32_Process -Filter "ProcessId=$($listener.OwningProcess)"
  if(!$dir -or $owner.ExecutablePath -ne $ff -or !$owner.CommandLine.Contains($dir) -or !$owner.CommandLine.Contains('-headless')){throw 'Unexpected Firefox process'}
  & $config.node "$PSScriptRoot\install.cjs" $owner.ProcessId $file
  if($LASTEXITCODE -ne 0){throw 'Firefox install failed'}
  Wait-Process -Id $owner.ProcessId -Timeout 25 -ErrorAction SilentlyContinue
  if(Get-Process -Id $owner.ProcessId -ErrorAction SilentlyContinue){throw 'Waiting for Firefox shutdown'}
  if((Get-FirefoxRegistration $dir) -ne $version -or (Get-FileHash "$dir\extensions\$fid.xpi").Hash -ne (Get-FileHash $file).Hash){throw 'Firefox verification failed'}
}
function Update-Firefox {
  $installed=Get-FirefoxRegistration $profileDir
  if(!$installed -and !$Setup){throw 'Firefox extension removed; run setup again to install'}
  if($installed){
    Write-UpdateLog "Firefox active $installed"
    if([version]$installed -ge [version]$version){return}
  }
  $file=Get-PackageFile "save-my-ssd-$version-firefox.xpi"
  if(!$file){
    Write-UpdateLog 'Firefox awaiting signed XPI'
    if(!$Setup -or $installed){return}
    # The newest release may still be in Mozilla's review queue.
    $recent=& $gh api "repos/$repo/releases?per_page=100"
    if($LASTEXITCODE -ne 0){throw 'GitHub release history unavailable'}
    $previous=($recent | ConvertFrom-Json) | Where-Object {
      !$_.draft -and !$_.prerelease -and $_.tag_name -cmatch '^v[0-9]+\.[0-9]+\.[0-9]+$' -and
      [version]$_.tag_name.Substring(1) -lt [version]$version -and
      $_.assets.name -contains "save-my-ssd-$($_.tag_name.Substring(1))-firefox.xpi"
    } | Sort-Object {[version]$_.tag_name.Substring(1)} -Descending | Select-Object -First 1
    if(!$previous){throw 'No signed Firefox release available yet'}
    $release=@{tagName=$previous.tag_name;assets=$previous.assets}
    $version=$previous.tag_name.Substring(1)
    $file=Get-PackageFile "save-my-ssd-$version-firefox.xpi"
    Write-UpdateLog "Using latest signed Firefox release $version until approval"
  }
  $open=Get-Process firefox -ErrorAction SilentlyContinue | Where-Object Path -eq $ff
  if($open -and $Setup){
    Write-Host 'Please close Firefox normally. Waiting up to 5 minutes...'
    for($i=0;$i -lt 150 -and $open;$i++){
      Start-Sleep 2
      $open=Get-Process firefox -ErrorAction SilentlyContinue | Where-Object Path -eq $ff
    }
    if($open){throw 'Firefox is still running'}
  }
  if($open){Write-UpdateLog 'Firefox staged until closed';return}
  if($installed){
    Copy-Item -LiteralPath "$profileDir\extensions\$fid.xpi" -Destination "$homeDir\previous-firefox.xpi" -Force
  }
  Install-FirefoxPackage $profileDir $file
  Write-UpdateLog "Firefox installed $version"
}

function Publish-ChromeFolder($file) {
  $stage=Join-Path $homeDir ('stage-'+[guid]::NewGuid())
  $backup=Join-Path $homeDir ('previous-chrome-'+[guid]::NewGuid())
  [IO.Compression.ZipFile]::ExtractToDirectory($file,$stage)
  if((Read-JsonFile "$stage\manifest.json").version -ne $version){throw 'Incorrect Chrome version'}
  if(!(Test-Path -LiteralPath $folder)){
    [IO.Directory]::Move($stage,$folder)
    return
  }
  [IO.Directory]::Move($folder,$backup)
  try {[IO.Directory]::Move($stage,$folder)}
  catch {[IO.Directory]::Move($backup,$folder);throw}
  Write-UpdateLog "Chrome backup $backup"
}

function Wait-ChromeRegistration($seconds) {
  for($i=0;$i -lt $seconds;$i++){
    Start-Sleep 1
    $entry=Get-ChromeRegistration
    if($entry.Version -eq $version -and !$entry.Disabled){
      Write-UpdateLog "Chrome activated $version ($($entry.Id))"
      return
    }
  }
  throw 'Chrome activation not confirmed. Check chrome://extensions and retry.'
}
function Update-Chrome {
  $entry=Get-ChromeRegistration
  $installed=$null
  if(Test-Path -LiteralPath $folder){
    $installed=(Read-JsonFile "$folder\manifest.json").version
    if(!$installed -or [version]$installed -gt [version]$version){throw 'Refusing overwrite of unknown or newer version'}
  }
  Write-UpdateLog "Chrome registered $($entry.Version) files $installed"
  $testing=$config.testing
  $running=Get-Process chrome -ErrorAction SilentlyContinue | Where-Object {$_.Path -eq $chrome -and $_.MainWindowHandle -ne 0}
  if(!$testing -and (!$entry -or $entry.Disabled) -and !$Setup){throw 'Check Chrome registration or disabled extension'}
  if($installed -eq $version -and $entry.Version -eq $version -and !$entry.Disabled){
    Write-UpdateLog "Chrome active $version"
    if($testing -and !$running -and $Setup){Start-TestingChrome}
    return
  }
  if(!$installed -or $installed -ne $version){
    $file=Get-PackageFile "save-my-ssd-$version-chrome.zip"
    if(!$file){throw 'Chrome ZIP unavailable'}
    if($testing -and $running){
      if($Setup){throw 'Close Chrome for Testing and retry'}
      Write-UpdateLog 'Chrome for Testing staged until closed'
      return
    }
    if(!$testing -and $entry -and !$entry.Disabled -and !$entry.Developer){throw 'Chrome developer mode required'}
    Publish-ChromeFolder $file
  }
  if($testing){
    if($running){
      if($Setup){throw 'Close Chrome for Testing and retry'}
      Write-UpdateLog 'Chrome for Testing activation pending until closed'
      return
    }
    & $config.node "$PSScriptRoot\testing.cjs" $config.library $chrome $config.userData $folder $version
    if($LASTEXITCODE){throw 'Chrome for Testing activation failed'}
    Wait-ChromeRegistration 15
    if($Setup){Start-TestingChrome}
    return
  }
  $profileArg='--profile-directory="'+$config.chromeProfile+'"'
  if(!$entry -or $entry.Disabled){
    Write-Host "In chrome://extensions enable Developer mode, click Load unpacked and select $folder"
    Write-Host 'If already listed, enable Save My SSD. Waiting up to 5 minutes...'
    Start-Process -FilePath $chrome -ArgumentList "$profileArg chrome://extensions/" -WindowStyle Normal
    Wait-ChromeRegistration 300
    return
  }
  if(!$running -and !$Setup){Write-UpdateLog 'Chrome staged until open';return}
  $cid=$entry.Id
  $page=Join-Path $folder 'sms-update.html'
  $script=Join-Path $folder 'sms-update.js'
  try {
    Set-Content -LiteralPath $script -Encoding ascii -Value "if(chrome.runtime.id==='$cid' && !location.hash){location.hash='done';chrome.runtime.reload()} window.close();"
    Set-Content -LiteralPath $page -Encoding ascii -Value '<!doctype html><title>Save My SSD</title><script src="sms-update.js"></script>'
    Start-Process -FilePath $chrome -ArgumentList "$profileArg --app=chrome-extension://$cid/sms-update.html" -WindowStyle Hidden
    Wait-ChromeRegistration 45
  } finally {
    Remove-Item -LiteralPath $page,$script -ErrorAction SilentlyContinue
  }
}
function Start-TestingChrome {
  Start-Process -FilePath $chrome -ArgumentList $config.launchArgs -WindowStyle Normal
}

function Invoke-Update {
  if((Test-Path $log) -and (Get-Item $log).Length -gt 512KB){Move-Item $log "$log.old" -Force}
  $release=Get-Release
  $version=$release.tagName.Substring(1)
  Write-UpdateLog "Latest $version"
  if($Setup){
    Update-Firefox
    Update-Chrome
    return
  }
  $failed=$false
  try {Update-Chrome} catch {$failed=$true;Write-UpdateLog "Chrome error $_"}
  try {Update-Firefox} catch {$failed=$true;Write-UpdateLog "Firefox error $_"}
  if($failed){throw 'One or more updates unavailable'}
}

$homeDir=$PSScriptRoot
$log=Join-Path $homeDir 'updates.log'
$config=Read-JsonFile (Join-Path $homeDir 'config.json')
$gh=$config.gh
$chrome=$config.chrome
$ff=$config.firefox
$profileDir=$config.firefoxProfile
$folder=$config.folder
$prefsPath=Join-Path $config.userData "$($config.chromeProfile)\Secure Preferences"
try {
  $lock=[IO.File]::Open("$homeDir\update.lock",'OpenOrCreate','ReadWrite','None')
  Invoke-Update
} catch {Write-UpdateLog "Failed $_";throw}
finally {if($lock){$lock.Dispose()}}
