#!/bin/bash
# Run once:  bash install-mac.sh   (again after moving the folder)
# Makes "Malaga.app" in ~/Applications and starts it at every login.
set -e
HERE="$(cd "$(dirname "$0")" && pwd)"
mkdir -p "$HOME/Library/LaunchAgents"

bash "$HERE/build-mac-app.sh"
APP_BIN="$HOME/Applications/Malaga.app/Contents/MacOS/Electron"
APP_PLIST="$HOME/Library/LaunchAgents/com.petreluca.malaga.plist"
cat > "$APP_PLIST" <<PLIST
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
  <key>Label</key><string>com.petreluca.malaga</string>
  <key>ProgramArguments</key><array><string>$APP_BIN</string><string>--hidden</string></array>
  <key>RunAtLoad</key><true/>
</dict></plist>
PLIST
launchctl bootout "gui/$(id -u)" "$APP_PLIST" 2>/dev/null || true
launchctl bootstrap "gui/$(id -u)" "$APP_PLIST"

echo
echo "Installed. The purple icon is in your menu bar; it starts at every login."
echo "Shortcuts: ⌃⌥⌘W show overlay, ⌃⌥⌘H hide overlay, ⌃⌥⌘O read the screen (OCR)."
echo "For OCR: allow Malaga under System Settings > Privacy & Security > Screen Recording,"
echo "and put your Anthropic API key in $HERE/.env (see .env.example)."
