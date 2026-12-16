#!/bin/bash
# Run once:  bash ~/Documents/"Background Watcher"/install-mac.sh
# Runs worklog.py every hour (and at login) with launchd. Run it again after moving the folder.
set -e
HERE="$(cd "$(dirname "$0")" && pwd)"
PY="$(xcrun -f python3 2>/dev/null || command -v python3)"
PLIST="$HOME/Library/LaunchAgents/com.petreluca.worklog.plist"
mkdir -p "$HOME/WorkLog" "$HOME/Library/LaunchAgents"

if ! security find-generic-password -s worklog-anthropic >/dev/null 2>&1; then
  read -r -s -p "Anthropic API key for the daily drafts (Enter to skip, plain summaries instead): " KEY; echo
  if [ -n "$KEY" ]; then security add-generic-password -s worklog-anthropic -a worklog -w "$KEY"; echo "Key saved in your Keychain."; fi
fi

cat > "$PLIST" <<EOF
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
  <key>Label</key><string>com.petreluca.worklog</string>
  <key>ProgramArguments</key><array><string>$PY</string><string>$HERE/worklog.py</string></array>
  <key>StartInterval</key><integer>3600</integer>
  <key>RunAtLoad</key><true/>
  <key>LowPriorityIO</key><true/>
  <key>Nice</key><integer>10</integer>
  <key>StandardOutPath</key><string>$HOME/WorkLog/.worklog-out.txt</string>
  <key>StandardErrorPath</key><string>$HOME/WorkLog/.worklog-errors.txt</string>
</dict></plist>
EOF

# The Projects Vault: every Claude Code session on this Mac logs to ~/Documents/Projects Vault
"$PY" "$HERE/vault.py" install-hook
"$PY" "$HERE/vault.py" rebuild

launchctl bootout "gui/$(id -u)" "$PLIST" 2>/dev/null || true
launchctl bootstrap "gui/$(id -u)" "$PLIST"
# The Background Watcher app: the eye in the menu bar, opens the window when clicked.
OLD_EYE="$HOME/Library/LaunchAgents/com.petreluca.worklog-eye.plist"
launchctl bootout "gui/$(id -u)" "$OLD_EYE" 2>/dev/null || true
xcrun swiftc -O "$HERE/app/windows.swift" -o "$HERE/app/windows-helper" 2>/dev/null || echo "Could not build the window list helper; screenshots will use Electron's own capture."
if bash "$HERE/build-mac-app.sh"; then
  APP_BIN="$HOME/Applications/Background Watcher.app/Contents/MacOS/Electron"
  APP_PLIST="$HOME/Library/LaunchAgents/com.petreluca.worklog-app.plist"
  cat > "$APP_PLIST" <<EOF
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
  <key>Label</key><string>com.petreluca.worklog-app</string>
  <key>ProgramArguments</key><array><string>$APP_BIN</string></array>
  <key>RunAtLoad</key><true/>
</dict></plist>
EOF
  launchctl bootout "gui/$(id -u)" "$APP_PLIST" 2>/dev/null || true
  launchctl bootstrap "gui/$(id -u)" "$APP_PLIST"
  echo "The eye is in your menu bar: click it to open Background Watcher."
  echo "Background Watcher is in your Applications folder (Spotlight finds it)."
  echo "For screenshots, allow Background Watcher under System Settings > Privacy & Security > Screen Recording."
else
  echo "The Background Watcher app could not be made (see above). The hourly watcher still runs."
fi

echo
echo "Installed. It checks now and then every hour. Logs, drafts and screenshots go to ~/WorkLog."
echo
echo "One more step, once: macOS keeps background jobs out of Documents and Desktop."
echo "System Settings > Privacy & Security > Full Disk Access > + > press Cmd+Shift+G, paste:"
echo "  $PY"
echo "and switch it on. Then check ~/WorkLog/.worklog-errors.txt stays empty after the next run."
open "x-apple.systempreferences:com.apple.preference.security?Privacy_AllFiles" 2>/dev/null || true
