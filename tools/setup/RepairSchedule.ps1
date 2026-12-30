[CmdletBinding(DefaultParameterSetName='Help')]
param(
  [Parameter(Mandatory,ParameterSetName='Enable')][switch]$Enable,
  [Parameter(Mandatory,ParameterSetName='Disable')][switch]$Disable,
  [Parameter(Mandatory,ParameterSetName='Check')][switch]$Check
)
$ErrorActionPreference='Stop'
if(!$Enable -and !$Disable -and !$Check){throw 'Specify -Enable or -Disable'}
$root=Join-Path $env:LOCALAPPDATA 'SaveMySSD'
$scriptFile=Join-Path $root 'RepairSchedule.ps1'
$name='SaveMySSD-Updates'
$checker="$name-ScheduleCheck"
$shell="$env:SystemRoot\System32\WindowsPowerShell\v1.0\powershell.exe"
$flags='-NoLogo -NonInteractive -NoProfile -WindowStyle Hidden -File '
$user=[Security.Principal.WindowsIdentity]::GetCurrent()
$checkArgs=$flags+'"'+$scriptFile+'" -Check'

function Assert-OwnedTask($task,$directory,$arguments) {
  if(!$task){return}
  $owner=$task.Principal.UserId
  if($owner -notlike 'S-1-*'){
    $owner=([Security.Principal.NTAccount]$owner).Translate([Security.Principal.SecurityIdentifier]).Value
  }
  if($owner -ne $user.User.Value -or $task.Principal.RunLevel -ne 'Limited' -or
     $task.Actions.Count -ne 1 -or $task.Actions[0].Execute -ne $shell -or
     $task.Actions[0].WorkingDirectory -ne $directory -or $task.Actions[0].Arguments -ne $arguments){
    throw "Unexpected scheduled task: $($task.TaskName)"
  }
}

function Register-UpdateTimer($taskName,$directory,$arguments,$description) {
  $action=New-ScheduledTaskAction -Execute $shell -Argument $arguments -WorkingDirectory $directory
  $clock=New-ScheduledTaskTrigger -Once -At (Get-Date).AddMinutes(1) -RepetitionInterval (New-TimeSpan -Minutes 30)
  $login=New-ScheduledTaskTrigger -AtLogOn -User $user.Name
  $settings=New-ScheduledTaskSettingsSet -StartWhenAvailable -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -MultipleInstances IgnoreNew -ExecutionTimeLimit (New-TimeSpan -Minutes 5)
  $principal=New-ScheduledTaskPrincipal -UserId $user.Name -LogonType Interactive -RunLevel Limited
  Register-ScheduledTask -TaskPath '\' -TaskName $taskName -Action $action -Trigger @($clock,$login) -Settings $settings -Principal $principal -Description $description -Force | Out-Null
}

# Serialize opt-out with a scheduled check that may already be starting.
$guard=[IO.File]::Open("$root\schedule-check.lock",'OpenOrCreate','ReadWrite','None')
try {
  $tasks=Get-ScheduledTask -TaskPath '\'
  $watch=$tasks | Where-Object TaskName -eq $checker
  Assert-OwnedTask $watch $root $checkArgs
  if($Disable){
    if($watch){Unregister-ScheduledTask -TaskPath '\' -TaskName $checker -Confirm:$false}
    return
  }
  if($Check -and (!$watch -or !$watch.Settings.Enabled)){return}
  $task=$tasks | Where-Object TaskName -eq $name
  # The original installer used Updater. Newer installs use DesktopUpdater.
  $dir=if($task){$task.Actions[0].WorkingDirectory}
       elseif(Test-Path -LiteralPath "$root\DesktopUpdater\config.json"){"$root\DesktopUpdater"}
       else{"$root\Updater"}
  if($dir -notin @("$root\DesktopUpdater","$root\Updater") -or
      !(Test-Path -LiteralPath "$dir\Update.ps1" -PathType Leaf)){throw 'Expected installed Save My SSD updater'}
  $updateArgs=$flags+'"'+$dir+'\Update.ps1"'
  Assert-OwnedTask $task $dir $updateArgs
  if($Enable){
    if($PSCommandPath -ne $scriptFile){Copy-Item -LiteralPath $PSCommandPath -Destination $scriptFile -Force}
    Register-UpdateTimer $checker $root $checkArgs 'Restore missing or disabled Save My SSD browser update schedule'
  }
  if($task -and $task.Settings.Enabled -and $task.Triggers.Count -eq 2 -and
      !($task.Triggers | Where-Object { !$_.Enabled }) -and
      ($task.Triggers | Where-Object { $_.Repetition.Interval -eq 'PT30M' }) -and
      ($task.Triggers | Where-Object { $_.CimClass.CimClassName -eq 'MSFT_TaskLogonTrigger' })){return}
  Register-UpdateTimer $name $dir $updateArgs 'Check stable Save My SSD releases for Chrome and Firefox'
  Add-Content -LiteralPath "$root\schedule-check.log" -Value "$(Get-Date -Format s) Restored $name ($dir)" -Encoding UTF8
} finally {
  $guard.Dispose()
}
