#!/bin/bash
# Stops the hourly run. Your logs in ~/WorkLog stay.
PLIST="$HOME/Library/LaunchAgents/com.petreluca.worklog.plist"
launchctl bootout "gui/$(id -u)" "$PLIST" 2>/dev/null || true
rm -f "$PLIST"
EYE="$HOME/Library/LaunchAgents/com.petreluca.worklog-app.plist"
launchctl bootout "gui/$(id -u)" "$EYE" 2>/dev/null || true
rm -f "$EYE"
rm -rf "$HOME/Applications/Background Watcher.app"
echo "Stopped. ~/WorkLog is untouched."
