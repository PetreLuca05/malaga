# Work log

Notes every hour which projects you touched, and drafts what you worked on each day.
No input after the one-time install. Days without commits are logged too, because it
watches changed files, not commits.

- `~/WorkLog/<day>-<computer>.md`: what changed each hour, per project (files, branch,
  commits, lines not committed yet).
- `~/WorkLog/<day>-<computer>-draft.md`: written once the day is over: a catchy title,
  what you did in plain words, then "Under the hood" with the technical side. Claude writes
  it with an Anthropic API key; without one you get a plain summary. A day with nothing
  gets a draft that says so.

## What Claude may see, per project

Each project folder has a level:

- `off`: not logged at all
- `names`: file names, line counts and commit messages only. Every project not listed.
- `code`: also the code changes. Secret files (.env, keys, certificates, .xcconfig) are
  left out, and anything that looks like a key or password is blanked.

    python3 ~/Documents/"Background Watcher"/worklog.py set TapLedger code
    python3 ~/Documents/"Background Watcher"/worklog.py set Docvex off
    python3 ~/Documents/"Background Watcher"/worklog.py levels

The levels live in `worklog.json` under "projects"; you can also edit them there. Changes
count from the next hourly run.

Folders watched are in `worklog.json` (missing ones are skipped). Build and cache folders
such as node_modules, DerivedData and build are ignored.

## Mac

    bash ~/Documents/"Background Watcher"/install-mac.sh

Then give python3 Full Disk Access as the installer says, or it cannot see Documents.
To stop: `bash ~/Documents/"Background Watcher"/uninstall-mac.sh`.

## Windows

Copy this folder to the PC (for example to `C:\Users\<you>\worklog`), then in PowerShell:

    powershell -ExecutionPolicy Bypass -File .\install-windows.ps1
