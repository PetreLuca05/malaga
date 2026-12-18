#!/bin/bash
# Stops Malaga and removes the app and its login item.
for L in com.petreluca.malaga; do
  launchctl bootout "gui/$(id -u)" "$HOME/Library/LaunchAgents/$L.plist" 2>/dev/null || true
  rm -f "$HOME/Library/LaunchAgents/$L.plist"
done
rm -rf "$HOME/Applications/Malaga.app"
echo "Removed."
