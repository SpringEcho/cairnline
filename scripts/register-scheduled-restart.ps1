#requires -Version 5.1
# Register a one-shot Windows Scheduled Task that runs restart-dsh.ps1 once.
# ASCII only, CRLF. The task runs as the current interactive user without a password.
[CmdletBinding()]
param(
  [Parameter(Mandatory=$true)][string]$TaskName,
  [int]$DelaySeconds = 90,
  [string]$Profile = 'web',
  [string]$RemoveProfileOverrideMarker = ''
)
$ErrorActionPreference = 'Stop'
$restartScript = Join-Path $PSScriptRoot "restart-dsh.ps1"
if (-not (Test-Path -LiteralPath $restartScript)) { throw "Missing restart helper: $restartScript" }
$psExe = Join-Path $env:SystemRoot "System32\WindowsPowerShell\v1.0\powershell.exe"
$argParts = @('-NoProfile','-ExecutionPolicy','Bypass','-File',('"' + $restartScript + '"'),'-Profile',$Profile,'-RestartOnlyIfRunning','-SelfDeleteTask',('"' + $TaskName + '"'))
if ($RemoveProfileOverrideMarker) {
  $argParts += '-RemoveProfileOverrideMarker'
  $argParts += ('"' + $RemoveProfileOverrideMarker + '"')
}
$argLine = $argParts -join ' '
$at = (Get-Date).AddSeconds($DelaySeconds)
$action = New-ScheduledTaskAction -Execute $psExe -Argument $argLine -WorkingDirectory $PSScriptRoot
$trigger = New-ScheduledTaskTrigger -Once -At $at
$settings = New-ScheduledTaskSettingsSet -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -StartWhenAvailable -MultipleInstances IgnoreNew -ExecutionTimeLimit (New-TimeSpan -Minutes 5)
$identity = [System.Security.Principal.WindowsIdentity]::GetCurrent().Name
$principal = New-ScheduledTaskPrincipal -UserId $identity -LogonType Interactive -RunLevel Limited
$task = Register-ScheduledTask -TaskName $TaskName -Action $action -Trigger $trigger -Settings $settings -Principal $principal -Description "Cairnline one-shot DSH restart (self-deleting)" -Force
$info = Get-ScheduledTaskInfo -TaskName $TaskName
Write-Output ('registered=' + $TaskName)
Write-Output ('triggerAt=' + $at.ToString('yyyy-MM-dd HH:mm:ss'))
Write-Output ('state=' + $task.State)
Write-Output ('identity=' + $identity)
Write-Output ('action=' + $psExe + ' ' + $argLine)
