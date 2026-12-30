package main

import (
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"syscall"
	"time"
)

const suffix = ".exe"

func installReplacement(exe, next, previous string) error {
	// ReplaceFileW preserves the task's path even while the old image runs.
	return powershell(`try {
  [IO.File]::Replace($env:SMS_NEXT,$env:SMS_TARGET,$env:SMS_BACKUP)
} catch {
  if (![IO.File]::Exists($env:SMS_TARGET) -and [IO.File]::Exists($env:SMS_BACKUP)) {
    [IO.File]::Move($env:SMS_BACKUP,$env:SMS_TARGET)
  }
  throw
}`, "SMS_NEXT="+next, "SMS_TARGET="+exe, "SMS_BACKUP="+previous)
}

func restoreInstaller(exe, previous string) error {
	return installReplacement(exe, previous, exe+".failed")
}

func lockFile(path string) (*os.File, error) {
	name, err := syscall.UTF16PtrFromString(path)
	if err != nil {
		return nil, err
	}
	// Zero share mode denies other opens until this non-inheritable handle closes.
	h, err := syscall.CreateFile(name, syscall.GENERIC_READ|syscall.GENERIC_WRITE,
		0, nil, syscall.OPEN_ALWAYS, syscall.FILE_ATTRIBUTE_NORMAL, 0)
	if err != nil {
		const sharingViolation syscall.Errno = 32
		if err == sharingViolation {
			return nil, errInstallBusy
		}
		return nil, fmt.Errorf("lock %s: %w", path, err)
	}
	return os.NewFile(uintptr(h), path), nil
}

func hide(c *exec.Cmd) { c.SysProcAttr = &syscall.SysProcAttr{HideWindow: true} }
func powershell(code string, pairs ...string) error {
	c := exec.Command("powershell.exe", "-NoProfile", "-NonInteractive", "-Command", "$ErrorActionPreference='Stop';"+code)
	hide(c)
	c.Env = append(os.Environ(), pairs...)
	out, err := c.CombinedOutput()
	if err != nil {
		return fmt.Errorf("Windows: %w %s", err, out)
	}
	return nil
}
func extractFirefox(root, file string) error {
	return powershell(`$s=Get-AuthenticodeSignature -LiteralPath $env:SMS_FILE
 if($s.Status -ne 'Valid' -or $s.SignerCertificate.Subject -notmatch 'CN=Mozilla Corporation'){throw 'Firefox signature failed'}
 $p=Start-Process -FilePath $env:SMS_FILE -ArgumentList ('/S /InstallDirectoryPath="'+$env:SMS_DEST+'" /DesktopShortcut=false /StartMenuShortcuts=false /MaintenanceService=false') -WindowStyle Hidden -Wait -PassThru
 if($p.ExitCode){throw 'Firefox installation failed'}`, "SMS_FILE="+file, "SMS_DEST="+filepath.Join(root, "firefox"))
}
func busy(bin, profile string) bool {
	return powershell(`$running=Get-CimInstance Win32_Process -Filter ("Name='"+$env:SMS_NAME+"'") | Where-Object {$_.ExecutablePath -eq $env:SMS_BIN -or ($_.CommandLine -and $_.CommandLine.Contains($env:SMS_PROFILE))};if($running){exit 1}`, "SMS_BIN="+bin, "SMS_NAME="+filepath.Base(bin), "SMS_PROFILE="+profile) != nil
}
func integrate(root, exe string, iso, remove bool) error {
	action := installUpdates
	if remove {
		action = removeUpdates
	}
	return schedule(root, exe, iso, action)
}

const peerGapScript = ` # Signed distance to the nearest occurrence across the half-hour boundary.
 function Get-PeerGap([DateTimeOffset]$at) {
  if(!$peerClock){return 900}
  $delta=$at.ToUnixTimeSeconds()-([DateTimeOffset]$peerClock.StartBoundary).ToUnixTimeSeconds()
  return (($delta % 1800 + 2700) % 1800) - 900
 }
`

func schedule(root, exe string, iso bool, action scheduleAction) error {
	// The two roots have independent install locks. Serialize the peer lookup
	// and registration so simultaneous repairs cannot both see an empty slot.
	guard, err := waitForPeer(root, "schedule", time.Minute)
	if err != nil {
		return err
	}
	defer guard.Close()
	name := "SaveMySSD-Public"
	if iso {
		name += "-Isolated"
	}
	return powershell(`$name=$env:SMS_NAME
 $isolated=$name.EndsWith('-Isolated')
 $peerName=if($isolated){'SaveMySSD-Public'}else{'SaveMySSD-Public-Isolated'}
 $mode=$env:SMS_MODE
 $argsText=($env:SMS_FLAGS+' -update').Trim()
 $delay=30
 if($mode -in 'enable','disable'){
  $name+='-ScheduleCheck'
  $peerName+='-ScheduleCheck'
  $argsText=($env:SMS_FLAGS+' -repair-schedule').Trim()
 }
 if($mode -in 'enable','check'){$delay=1}
 $tasks=Get-ScheduledTask -TaskPath '\'
 $peer=$tasks | Where-Object { $_.TaskName -eq $peerName -and $_.Settings.Enabled }
 $peerClock=$peer.Triggers | Where-Object { $_.Enabled -and $_.Repetition.Interval -eq 'PT30M' } | Select-Object -First 1
`+peerGapScript+` if($mode -in 'check','enable','disable'){
  $task=$tasks | Where-Object TaskName -eq $name
  if($task){
   if($task.Actions.Count -ne 1 -or $task.Actions[0].Execute -ne $env:SMS_BIN -or $task.Actions[0].Arguments.Trim() -ne $argsText){throw 'Unexpected task action'}
   if($mode -eq 'check' -and $task.Settings.Enabled -and $task.Triggers.Count -eq 2){
    $clock=$task.Triggers | Where-Object { $_.Enabled -and $_.Repetition.Interval -eq 'PT30M' }
    $login=$task.Triggers | Where-Object { $_.Enabled -and $_.CimClass.CimClassName -eq 'MSFT_TaskLogonTrigger' }
    if($clock -and $login -and (!$isolated -or $login.Delay -eq 'PT3M') -and
       [Math]::Abs((Get-PeerGap $clock.StartBoundary)) -ge 180){return}
   }
  }elseif($mode -eq 'disable'){return}
 }
 if($mode -in 'install','remove'){
 $desktop=[Environment]::GetFolderPath('DesktopDirectory')
 $suffix=if($name.EndsWith('-Isolated')){' (Isolated)'}else{''}
 foreach($browser in 'Chrome','Firefox'){
  $path=Join-Path $desktop ("Save My SSD - "+$browser+$suffix+".lnk")
  if($mode -eq 'remove'){
   if(Test-Path -LiteralPath $path){$l=(New-Object -ComObject WScript.Shell).CreateShortcut($path);if($l.TargetPath -eq $env:SMS_BIN){Remove-Item -LiteralPath $path}}
  }else{
   $l=(New-Object -ComObject WScript.Shell).CreateShortcut($path)
   $l.TargetPath=$env:SMS_BIN
   $l.Arguments=$env:SMS_FLAGS+' -open '+$browser.ToLower()
   $l.WindowStyle=7
   $l.Save()
  }
 }
 }
 if($mode -in 'remove','disable'){
  if(Get-ScheduledTask -TaskPath '\' | Where-Object TaskName -eq $name){
   Unregister-ScheduledTask -TaskName $name -TaskPath '\' -Confirm:$false
  }
 }else{
  $user=[Security.Principal.WindowsIdentity]::GetCurrent().Name
  $action=New-ScheduledTaskAction -Execute $env:SMS_BIN -Argument $argsText -WorkingDirectory $env:SMS_ROOT
  $at=(Get-Date).AddMinutes($delay)
  $gap=Get-PeerGap $at
  if([Math]::Abs($gap) -lt 180){$at=$at.AddSeconds(180-$gap)}
  $clock=New-ScheduledTaskTrigger -Once -At $at -RepetitionInterval (New-TimeSpan -Minutes 30)
  $login=New-ScheduledTaskTrigger -AtLogOn -User $user
  if($mode -eq 'enable'){$login.Delay=if($isolated){'PT5M'}else{'PT2M'}}
  elseif($isolated){$login.Delay='PT3M'}
  $settings=New-ScheduledTaskSettingsSet -StartWhenAvailable -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -MultipleInstances IgnoreNew -ExecutionTimeLimit (New-TimeSpan -Minutes 15)
  $principal=New-ScheduledTaskPrincipal -UserId $user -LogonType Interactive -RunLevel Limited
  Register-ScheduledTask -TaskName $name -Action $action -Trigger @($clock,$login) -Settings $settings -Principal $principal -Force | Out-Null
 }`, "SMS_ROOT="+root, "SMS_BIN="+exe, "SMS_NAME="+name, "SMS_FLAGS="+flags(iso), "SMS_MODE="+string(action))
}

func prepareRuntime(root string) error { return nil }
