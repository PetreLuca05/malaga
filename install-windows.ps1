# Run once in PowerShell, from this folder:  powershell -ExecutionPolicy Bypass -File .\install-windows.ps1
# Runs worklog.py every hour with Task Scheduler, also after sign-in.
$ErrorActionPreference = "Stop"
$here = Split-Path -Parent $MyInvocation.MyCommand.Path
$python = (Get-Command pythonw.exe -ErrorAction SilentlyContinue).Source
if (-not $python) {
    Write-Host "Python is not installed. Installing it with winget..."
    winget install -e --id Python.Python.3.12 --accept-source-agreements --accept-package-agreements
    $python = (Get-ChildItem "$env:LOCALAPPDATA\Programs\Python" -Recurse -Filter pythonw.exe | Select-Object -First 1).FullName
}
New-Item -ItemType Directory -Force -Path "$HOME\WorkLog" | Out-Null

if (-not [Environment]::GetEnvironmentVariable("ANTHROPIC_API_KEY", "User")) {
    $key = Read-Host "Anthropic API key for the daily drafts (Enter to skip)"
    if ($key) { [Environment]::SetEnvironmentVariable("ANTHROPIC_API_KEY", $key, "User") }
}

# The Projects Vault: every Claude Code session on this PC logs to Documents\Projects Vault
$py = $python -replace "pythonw.exe$", "python.exe"
& $py "$here\vault.py" install-hook
& $py "$here\vault.py" rebuild

$action = New-ScheduledTaskAction -Execute $python -Argument "`"$here\worklog.py`""
$hourly = New-ScheduledTaskTrigger -Once -At (Get-Date) -RepetitionInterval (New-TimeSpan -Hours 1)
$logon = New-ScheduledTaskTrigger -AtLogOn
$options = New-ScheduledTaskSettingsSet -StartWhenAvailable -DontStopIfGoingOnBatteries -AllowStartIfOnBatteries
Register-ScheduledTask -TaskName "WorkLog" -Action $action -Trigger @($hourly, $logon) -Settings $options -Force | Out-Null
Start-ScheduledTask -TaskName "WorkLog"
# The Background Watcher app in the tray, started at sign-in.
if (Get-Command npm -ErrorAction SilentlyContinue) {
    Push-Location "$here\app"; npm install --silent; Pop-Location
    $electron = "$here\app\node_modules\electron\dist\electron.exe"
    $appAction = New-ScheduledTaskAction -Execute $electron -Argument "`"$here\app`""
    Register-ScheduledTask -TaskName "WorkLog App" -Action $appAction -Trigger (New-ScheduledTaskTrigger -AtLogOn) -Settings $options -Force | Out-Null
    Start-ScheduledTask -TaskName "WorkLog App"
    Write-Host "The eye is in your tray: click it to open Background Watcher."
} else { Write-Host "Node.js is missing, so the app was not installed (winget install OpenJS.NodeJS.LTS). The watcher still runs." }
Write-Host "Installed. It runs now and then every hour. Logs and drafts go to $HOME\WorkLog."
Write-Host "To stop it: Unregister-ScheduledTask -TaskName WorkLog"
