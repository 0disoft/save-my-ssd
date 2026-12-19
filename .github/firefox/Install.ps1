# Run from a trusted checkout as the Windows user who will sign releases.
$ErrorActionPreference='Stop'
$u=Join-Path $env:LOCALAPPDATA 'SaveMySSD\Signing'
$python=(Get-Command python.exe -CommandType Application).Source
& $python -I -c "import sys; sys.exit(sys.version_info < (3,10))"
if($LASTEXITCODE){throw 'Python 3.10 or newer required'}
$rights=gh api repos/0disoft/save-my-ssd --jq .permissions.push
if($LASTEXITCODE -or $rights -ne 'true'){throw 'Use gh auth login with repository write access'}
& $python -B "$PSScriptRoot\test_sign.py"
if($LASTEXITCODE){throw 'Signing tests failed'}
$task=Get-ScheduledTask -TaskName 'SaveMySSD-Signing' -ErrorAction SilentlyContinue
if($task -and ($task.State -eq 'Running' -or $task.Actions.WorkingDirectory -ne $u)){
    throw 'Existing signing task is busy or belongs to another installation'
}
New-Item -ItemType Directory -Force -Path $u | Out-Null
foreach($file in 'sign.py','Run.ps1'){
    Copy-Item -LiteralPath (Join-Path $PSScriptRoot $file) -Destination $u -Force
}
if(!(Test-Path "$u\mozilla.dpapi")){
    powershell.exe -NoProfile -STA -File "$u\Run.ps1" -Setup
    if(!(Test-Path "$u\mozilla.dpapi")){throw 'No verified Mozilla credentials saved'}
}
powershell.exe -NoProfile -NonInteractive -File "$u\Run.ps1" -Verify
if($LASTEXITCODE){throw 'Mozilla verification failed. Run Run.ps1 -Setup to replace the local key.'}
if($task){
    Get-ScheduledTaskInfo $task.TaskName | Format-List LastTaskResult,NextRunTime
    return
}
$name='SaveMySSD-Signing'
$user=[Security.Principal.WindowsIdentity]::GetCurrent().Name
$action=New-ScheduledTaskAction -Execute "$env:SystemRoot\System32\WindowsPowerShell\v1.0\powershell.exe" -Argument ('-NoLogo -NonInteractive -NoProfile -WindowStyle Hidden -File "'+$u+'\Run.ps1"') -WorkingDirectory $u
$trigger=New-ScheduledTaskTrigger -Once -At (Get-Date).AddMinutes(10) -RepetitionInterval (New-TimeSpan -Minutes 15)
$login=New-ScheduledTaskTrigger -AtLogOn -User $user
$settings=New-ScheduledTaskSettingsSet -StartWhenAvailable -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -MultipleInstances IgnoreNew -ExecutionTimeLimit (New-TimeSpan -Minutes 12)
$principal=New-ScheduledTaskPrincipal -UserId $user -LogonType Interactive -RunLevel Limited
Register-ScheduledTask -TaskName $name -Action $action -Trigger @($trigger,$login) -Settings $settings -Principal $principal -Description 'Submit Firefox releases for unlisted signing and attach verified XPIs to 0disoft/save-my-ssd.' | Select-Object TaskName,State
Start-ScheduledTask -TaskName $name
Start-Sleep 5
Get-ScheduledTaskInfo $name | Format-List LastRunTime,LastTaskResult,NextRunTime
Get-Content "$u\signing.log" -Tail 4
