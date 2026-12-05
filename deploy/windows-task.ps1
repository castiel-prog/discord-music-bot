<#
  Run the bot 24/7 on Windows using Task Scheduler (no extra software needed).

  .\deploy\windows-task.ps1 install     # start at boot (even before login), hidden, auto-restart
  .\deploy\windows-task.ps1 status      # is it running? + last log lines
  .\deploy\windows-task.ps1 restart     # e.g. after editing .env or pulling new code
  .\deploy\windows-task.ps1 stop
  .\deploy\windows-task.ps1 logs        # follow the log live (Ctrl+C to quit)
  .\deploy\windows-task.ps1 uninstall
#>
param([ValidateSet('install', 'uninstall', 'status', 'restart', 'stop', 'start', 'logs')][string]$Action = 'status')

$ErrorActionPreference = 'Stop'
$TaskName = 'DiscordMusicBot'
$Root = Split-Path -Parent $PSScriptRoot
$LogFile = Join-Path $Root 'logs\bot.log'

function Get-NodePath {
  $node = (Get-Command node -ErrorAction SilentlyContinue).Source
  if (-not $node) { throw 'Node.js not found on PATH.' }
  return $node
}

$PidFile = Join-Path $Root 'logs\pids.json'

function Get-BotPids {
  if (-not (Test-Path $PidFile)) { return @() }
  $p = Get-Content $PidFile -Raw | ConvertFrom-Json
  return @($p.watchdog, $p.bot) | Where-Object { $_ -and (Get-Process -Id $_ -ErrorAction SilentlyContinue | Where-Object ProcessName -eq 'node') }
}

function Stop-BotProcesses {
  # Background processes recorded by the watchdog, plus any manual runs from a terminal.
  Get-BotPids | ForEach-Object { Stop-Process -Id $_ -Force -ErrorAction SilentlyContinue }
  Get-CimInstance Win32_Process -Filter "Name='node.exe'" |
    Where-Object { $_.CommandLine -match 'run-forever\.js|src[\\/]index\.js' } |
    ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }
}

switch ($Action) {
  'install' {
    if (-not (Test-Path (Join-Path $Root '.env'))) { throw "No .env in $Root - create it first." }
    $node = Get-NodePath
    $taskAction = New-ScheduledTaskAction -Execute $node -Argument 'scripts\run-forever.js' -WorkingDirectory $Root
    $trigger = New-ScheduledTaskTrigger -AtStartup
    $trigger.Delay = 'PT30S' # give the network a moment after boot
    # S4U: runs whether or not you're logged in, without storing your password, and without a window.
    $principal = New-ScheduledTaskPrincipal -UserId "$env:USERDOMAIN\$env:USERNAME" -LogonType S4U -RunLevel Limited
    $settings = New-ScheduledTaskSettingsSet -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -StartWhenAvailable `
      -ExecutionTimeLimit ([TimeSpan]::Zero) -RestartCount 999 -RestartInterval (New-TimeSpan -Minutes 1) -MultipleInstances IgnoreNew
    Register-ScheduledTask -TaskName $TaskName -Action $taskAction -Trigger $trigger -Principal $principal -Settings $settings `
      -Description 'Discord music bot (auto-start, auto-restart)' -Force | Out-Null
    Stop-BotProcesses
    Start-ScheduledTask -TaskName $TaskName
    Write-Host "Installed and started '$TaskName'. Logs: $LogFile"
  }
  'uninstall' {
    Stop-ScheduledTask -TaskName $TaskName -ErrorAction SilentlyContinue
    Unregister-ScheduledTask -TaskName $TaskName -Confirm:$false -ErrorAction SilentlyContinue
    Stop-BotProcesses
    Write-Host "Removed '$TaskName'."
  }
  'stop' {
    Stop-ScheduledTask -TaskName $TaskName -ErrorAction SilentlyContinue
    Stop-BotProcesses
    Write-Host 'Stopped.'
  }
  'start' { Start-ScheduledTask -TaskName $TaskName; Write-Host 'Started.' }
  'restart' {
    Stop-ScheduledTask -TaskName $TaskName -ErrorAction SilentlyContinue
    Stop-BotProcesses
    Start-Sleep -Seconds 2
    Start-ScheduledTask -TaskName $TaskName
    Write-Host 'Restarted.'
  }
  'logs' { Get-Content $LogFile -Tail 30 -Wait -Encoding UTF8 }
  'status' {
    $task = Get-ScheduledTask -TaskName $TaskName -ErrorAction SilentlyContinue
    if (-not $task) { Write-Host 'Not installed.'; break }
    $alive = @(Get-BotPids)
    Write-Host "Task: $($task.State)   Running processes: $($alive.Count) of 2 (watchdog + bot)"
    if (Test-Path $LogFile) { Get-Content $LogFile -Tail 12 -Encoding UTF8 }
  }
}
