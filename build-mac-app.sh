#!/bin/bash
# Makes "Background Watcher.app" in ~/Applications from the app folder, with the eye as its icon,
# so it opens from Spotlight and Launchpad. Called by install-mac.sh; safe to run again.
set -e
HERE="$(cd "$(dirname "$0")" && pwd)"
DEST="$HOME/Applications/Background Watcher.app"
# Electron is downloaded and unpacked outside Documents: iCloud syncing of Documents breaks the
# app bundle's internal links, which is why the copy in the app folder kept coming out incomplete.
VERSION=33.2.1
ARCH=$( [ "$(uname -m)" = "arm64" ] && echo arm64 || echo x64 )
CACHE="$HOME/Library/Caches/background-watcher"
ZIP="$CACHE/electron-v$VERSION-darwin-$ARCH.zip"
mkdir -p "$CACHE" "$HOME/Applications"
if ! unzip -tq "$ZIP" >/dev/null 2>&1; then
  echo "Downloading Electron $VERSION (about 100 MB)..."
  curl -fL --progress-bar -o "$ZIP" "https://github.com/electron/electron/releases/download/v$VERSION/electron-v$VERSION-darwin-$ARCH.zip"
fi
UNPACK="$(mktemp -d)"
ditto -x -k "$ZIP" "$UNPACK"
[ -f "$UNPACK/Electron.app/Contents/Info.plist" ] || { echo "The Electron download is damaged; delete $ZIP and run again."; exit 1; }
rm -rf "$DEST"
mv "$UNPACK/Electron.app" "$DEST"

# The app inside only points at the real code in the Background Watcher folder, so edits there count.
mkdir -p "$DEST/Contents/Resources/app"
cat > "$DEST/Contents/Resources/app/package.json" <<EOF
{ "name": "background-watcher", "productName": "Background Watcher", "version": "1.0.0", "main": "main.js" }
EOF
printf 'require(%s);\n' "$(printf '%s' "$HERE/app/main.js" | python3 -c 'import json,sys;print(json.dumps(sys.stdin.read()))')" > "$DEST/Contents/Resources/app/main.js"

# Name and icon.
PL="$DEST/Contents/Info.plist"
/usr/libexec/PlistBuddy -c "Set :CFBundleName Background Watcher" "$PL"
/usr/libexec/PlistBuddy -c "Set :CFBundleDisplayName Background Watcher" "$PL" 2>/dev/null || /usr/libexec/PlistBuddy -c "Add :CFBundleDisplayName string Background Watcher" "$PL"
/usr/libexec/PlistBuddy -c "Set :CFBundleIdentifier com.petreluca.backgroundwatcher" "$PL"
/usr/libexec/PlistBuddy -c "Add :LSUIElement bool true" "$PL" 2>/dev/null || /usr/libexec/PlistBuddy -c "Set :LSUIElement true" "$PL"
ICONSET="$(mktemp -d)/eye.iconset"; mkdir -p "$ICONSET"
for s in 16 32 128 256 512; do
  sips -z $s $s "$HERE/app/icons/app.png" --out "$ICONSET/icon_${s}x${s}.png" >/dev/null
  sips -z $((s*2)) $((s*2)) "$HERE/app/icons/app.png" --out "$ICONSET/icon_${s}x${s}@2x.png" >/dev/null
done
iconutil -c icns "$ICONSET" -o "$DEST/Contents/Resources/electron.icns"

# Changing the bundle breaks Electron's signature, so sign it again for this Mac only.
codesign --force --deep --sign - "$DEST" >/dev/null 2>&1 || true
touch "$DEST"
echo "Made $DEST"
