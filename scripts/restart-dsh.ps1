#requires -Version 5.1
# Cairnline helper: restart the local DSH web host. ASCII only, CRLF.
# Hardened 2026-12-20: do not depend on USERPROFILE/APPDATA being inherited
# (PTC/cua subprocesses may omit them); log stack traces; keep DSH_HOME explicit.
[CmdletBinding()]
param(
  [string]$Profile = 'web',
  [string]$NodeExe = '',
  [string]$DshBin = '',
  [string]$WorkDir = '',
  [string]$LogDir = '',
  [int]$Port = 3080,
  [int]$StartupTimeoutSec = 60,
  [int]$DelaySeconds = 0,
  [switch]$RestartOnlyIfRunning,
  [switch]$DryRun,
  [string]$SelfDeleteTask = '',
  [string]$RemoveProfileOverrideMarker = ''
)
$ErrorActionPreference = 'Stop'
$UserHome = $env:USERPROFILE
if ([string]::IsNullOrEmpty($UserHome)) { $UserHome = [Environment]::GetFolderPath('UserProfile') }
$AppDataDir = $env:APPDATA
if ([string]::IsNullOrEmpty($AppDataDir)) { $AppDataDir = [Environment]::GetFolderPath('ApplicationData') }
if ([string]::IsNullOrEmpty($UserHome)) { throw 'Cannot resolve user profile directory.' }
$DshHome = $env:DSH_HOME
if ([string]::IsNullOrEmpty($DshHome)) { $DshHome = Join-Path $UserHome '.dsh' }
if (-not $LogDir) { $LogDir = Join-Path $DshHome 'cairnline\logs' }
if (-not (Test-Path -LiteralPath $LogDir)) { New-Item -ItemType Directory -Path $LogDir -Force | Out-Null }
$LogFile = Join-Path $LogDir 'restart.log'
function Write-Log([string]$Message) {
  $line = '[{0}] {1}' -f (Get-Date -Format 'yyyy-MM-dd HH:mm:ss'), $Message
  Add-Content -LiteralPath $LogFile -Value $line -Encoding UTF8
}
$exitCode = 0
try {
  Write-Log ('Restart requested. PID={0} dryRun={1} onlyIfRunning={2} delay={3}s' -f $PID, $DryRun, $RestartOnlyIfRunning, $DelaySeconds)
  if (-not $DshBin) {
    $candidate = Join-Path $AppDataDir 'npm\node_modules\@deepseek-ai\dsh\lib\bin.js'
    if (Test-Path -LiteralPath $candidate) { $DshBin = $candidate } else { throw "DshBin not found. Pass -DshBin." }
  }
  if (-not $NodeExe) {
    if ($env:DSH_NODE_EXECUTABLE -and (Test-Path -LiteralPath $env:DSH_NODE_EXECUTABLE)) { $NodeExe = $env:DSH_NODE_EXECUTABLE }
    elseif (Test-Path -LiteralPath 'D:\dsh\tools\node-v26.15.0-win-x64\node.exe') { $NodeExe = 'D:\dsh\tools\node-v26.15.0-win-x64\node.exe' }
    else { $cmd = Get-Command node.exe -ErrorAction SilentlyContinue; if ($cmd) { $NodeExe = $cmd.Source } else { throw 'NodeExe not found. Pass -NodeExe.' } }
  }
  if (-not $WorkDir) {
    if ($PSScriptRoot) { $WorkDir = (Resolve-Path -LiteralPath (Join-Path $PSScriptRoot '..')).Path }
    else { throw "WorkDir not given and PSScriptRoot is unavailable." }
  }
  if (-not (Test-Path -LiteralPath $NodeExe)) { throw "NodeExe not found: $NodeExe" }
  if (-not (Test-Path -LiteralPath $DshBin)) { throw "DshBin not found: $DshBin" }
  if (-not (Test-Path -LiteralPath $WorkDir)) { throw "WorkDir not found: $WorkDir" }
  Write-Log ("Prerequisites OK. node={0} dsh={1} work={2} dshHome={3}" -f $NodeExe, $DshBin, $WorkDir, $DshHome)
  if ($DelaySeconds -gt 0) { Write-Log ("Sleeping {0}s before restart" -f $DelaySeconds); Start-Sleep -Seconds $DelaySeconds }
  $pattern = 'dsh[\\/]lib[\\/]bin\.js["'' ]?\s+(--profile\s+)?' + [regex]::Escape($Profile) + '\b'
  $find = { @(Get-CimInstance Win32_Process -Filter "Name='node.exe'" | Where-Object { $_.CommandLine -and ($_.CommandLine -match $pattern) }) }
  $running = & $find
  if ($running.Count -eq 0) {
    if ($RestartOnlyIfRunning) { Write-Log 'No running dsh web process; RestartOnlyIfRunning is set, skipping.'; exit 0 }
    Write-Log 'No running dsh web process found; starting a new one.'
  } else {
    $ids = ($running | Where-Object { $_.ProcessId -ne $PID } | ForEach-Object { $_.ProcessId }) -join ','
    Write-Log ('Found running dsh web pid(s): {0}' -f $ids)
    if ($DryRun) { Write-Log 'DryRun: prerequisites and process detection OK; not killing or starting anything.'; exit 0 }
    foreach ($proc in $running) {
      & taskkill.exe /PID $proc.ProcessId /T /F 2>&1 | Out-Null
    }
    $deadline = (Get-Date).AddSeconds(25)
    while ((Get-Date) -lt $deadline) {
      Start-Sleep -Milliseconds 500
      $left = & $find
      if ($left.Count -eq 0) { break }
    }
    $left = & $find
    if ($left.Count -gt 0) { throw ("Old dsh web process did not exit: " + (($left | ForEach-Object { $_.ProcessId }) -join ",")) }
    Write-Log 'Old dsh web process stopped.'
  }
  if ($DryRun) { Write-Log 'DryRun: prerequisites OK.'; exit 0 }
  if ($RemoveProfileOverrideMarker) {
    $patchFile = Join-Path $DshHome ('profiles\' + $Profile + '\cordis.patch.yml')
    if (Test-Path -LiteralPath $patchFile) {
      $patchText = [System.IO.File]::ReadAllText($patchFile)
      $markerIndex = $patchText.IndexOf($RemoveProfileOverrideMarker)
      if ($markerIndex -ge 0) {
        $prefix = $patchText.Substring(0, $markerIndex).TrimEnd()
        $newPatch = $prefix + "`r`n"
        [System.IO.File]::WriteAllText($patchFile, $newPatch, (New-Object System.Text.UTF8Encoding($false)))
        Write-Log ('Removed temporary profile override starting at marker: ' + $RemoveProfileOverrideMarker)
      } else {
        Write-Log 'Override marker not found; profile patch left unchanged.'
      }
    } else {
      throw ('Profile patch not found: ' + $patchFile)
    }
  }
  $stamp = Get-Date -Format 'yyyyMMdd-HHmmss'
  $outLog = Join-Path $LogDir ("dsh-web-{0}.out.log" -f $stamp)
  $errLog = Join-Path $LogDir ("dsh-web-{0}.err.log" -f $stamp)
  $env:USERPROFILE = $UserHome
  $env:APPDATA = $AppDataDir
  $env:DSH_HOME = $DshHome
  $argLine = [char]34 + $DshBin + [char]34 + ' --profile ' + $Profile
  $newProc = Start-Process -FilePath $NodeExe -ArgumentList $argLine -WorkingDirectory $WorkDir -WindowStyle Hidden -RedirectStandardOutput $outLog -RedirectStandardError $errLog -PassThru
  Write-Log ('Started dsh {0} as pid {1}. stdout={2} stderr={3}' -f $Profile, $newProc.Id, $outLog, $errLog)
  $ready = $false
  $deadline = (Get-Date).AddSeconds($StartupTimeoutSec)
  while ((Get-Date) -lt $deadline) {
    Start-Sleep -Milliseconds 700
    $newProc.Refresh()
    if ($newProc.HasExited) { Write-Log ("New dsh exited early with code {0}. See {1}" -f $newProc.ExitCode, $errLog); break }
    $client = New-Object System.Net.Sockets.TcpClient
    try {
      $task = $client.ConnectAsync('127.0.0.1', $Port)
      if ($task.Wait(600) -and $client.Connected) { $ready = $true }
    } catch { } finally { $client.Close() }
    if ($ready) { break }
  }
  if ($ready) {
    Write-Log ('dsh web is listening on 127.0.0.1:{0} (pid {1}).' -f $Port, $newProc.Id)
  } else {
    Write-Log ("Startup check failed: port {0} not listening within {1}s." -f $Port, $StartupTimeoutSec)
    $exitCode = 1
  }
} catch {
  Write-Log ('ERROR: ' + $_.Exception.Message)
  if ($_.ScriptStackTrace) { Write-Log ('STACK: ' + ($_.ScriptStackTrace -replace '\r?\n', ' | ')) }
  $exitCode = 1
} finally {
  if ($SelfDeleteTask) {
    & schtasks.exe /Delete /TN $SelfDeleteTask /F 2>&1 | Out-Null
    Write-Log ('Removed one-shot task {0}.' -f $SelfDeleteTask)
  }
}
exit $exitCode
