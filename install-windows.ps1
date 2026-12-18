# Run once in PowerShell, from this folder:  powershell -ExecutionPolicy Bypass -File .\install-windows.ps1
# Installs Malaga in the tray and starts it at every sign-in.
$ErrorActionPreference = "Stop"
$here = Split-Path -Parent $MyInvocation.MyCommand.Path
if (-not (Get-Command npm -ErrorAction SilentlyContinue)) {
    Write-Host "Node.js is missing. Install it with: winget install OpenJS.NodeJS.LTS, then run this again."
    exit 1
}

Push-Location "$here\app"; npm install --silent; Pop-Location
$electron = "$here\app\node_modules\electron\dist\electron.exe"
$options = New-ScheduledTaskSettingsSet -StartWhenAvailable -DontStopIfGoingOnBatteries -AllowStartIfOnBatteries
$action = New-ScheduledTaskAction -Execute $electron -Argument "`"$here\app`" --hidden"
Register-ScheduledTask -TaskName "Malaga" -Action $action -Trigger (New-ScheduledTaskTrigger -AtLogOn) -Settings $options -Force | Out-Null
Start-ScheduledTask -TaskName "Malaga"
Write-Host "Installed. The purple icon is in your tray; it starts at every sign-in."
Write-Host "Shortcuts: Ctrl+Alt+Shift+W show overlay, Ctrl+Alt+Shift+H hide overlay, Ctrl+Alt+Shift+O read the screen (OCR)."
Write-Host "For OCR, put your Anthropic API key in $here\.env (see .env.example)."
Write-Host "To remove it: Unregister-ScheduledTask -TaskName 'Malaga'"
