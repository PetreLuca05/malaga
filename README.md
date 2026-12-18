# Malaga

A small app that runs in the background, with a purple icon in the menu bar (Mac) or tray (Windows).
Open its window from the icon ("Open Malaga"): the overlay switch, Read screen with the latest
text and everything read earlier, the shortcuts, setup (API key, Screen Recording) and Update.
Closing the window keeps it running; at login it starts in the menu bar without the window.

- **Overlay**: a red frame and a "Watching" label on every display. Clicks go through it,
  and screenshots and screen recordings leave it out.
- **Screen OCR**: photographs the display under the mouse, has Claude read the text on it,
  and shows the text in a card in the bottom-left corner. "Copy last screen text" in the
  icon's menu puts it on the clipboard.
- **Shortcuts**, from any app:

  | | Mac | Windows |
  |---|---|---|
  | Show overlay | ⌃⌥⌘W | Ctrl+Alt+Shift+W |
  | Hide overlay | ⌃⌥⌘H | Ctrl+Alt+Shift+H |
  | Read the screen (OCR) | ⌃⌥⌘O | Ctrl+Alt+Shift+O |

- **Update**: the Update button (or "Update to the newest version" in the icon's menu) gets the newest version
  from GitHub (PetreLuca05/malaga) and restarts. Needs git.

## API key for OCR

Copy `.env.example` to `.env` and put your Anthropic API key after `ANTHROPIC_API_KEY=`.
`.env` is never committed.

## Mac

    bash install-mac.sh

Then allow Malaga under System Settings › Privacy & Security › Screen Recording.
To remove it: `bash uninstall-mac.sh`.

## Windows

    powershell -ExecutionPolicy Bypass -File .\install-windows.ps1

## Run without installing

    cd app && npm install && npm start
