#!/usr/bin/env python3
"""Projects Vault: one folder of notes per project, filled in by every Claude you work with.

  ~/Documents/Projects Vault/
    README.md                 the index of projects
    Docvex/README.md          status, links, what it is (you or Claude edit this)
    Docvex/log.md             every entry, newest first (rebuilt automatically, don't edit)
    Docvex/log/<time>-<computer>-<source>.md   one file per entry, never edited after

Who writes entries:
  Claude Code (terminal, VS Code, the desktop app's Code tab) on this computer:
      a hook calls `vault.py hook` after Claude answers. At most every 30 minutes per session
      (and when a session ends) it reads what changed in that session and writes one entry.
  Claude chats (web, desktop, phone, voice) with this computer linked: Claude writes an entry
      file straight into the project's log folder, and updates the Projects hub doc.
  Claude Code on the web: its commits show up in the hourly work log when you pull them.
  You, by hand:  python3 vault.py note Docvex "Called two lawyers, both want the beta"

Entries are separate files, so two computers can share the vault through git without
conflicts:  python3 vault.py link https://github.com/<you>/projects-vault.git
Every hourly run of worklog.py then pulls, rebuilds the logs and pushes.

Standard library only. Keys and passwords in entries are blanked out.
"""
import datetime as dt
import json
import os
import platform
import socket
import subprocess
import sys
import time
import urllib.request
from pathlib import Path

HERE = Path(__file__).resolve().parent
HOME = Path.home()
STATE = HOME / ".worklog-vault"
COMPUTER = socket.gethostname().split(".")[0]

PROJECTS = {
    # Vault folder: words that, found in a folder path, mean that project (lower case).
    "Docvex": ["docvex"],
    "Rezi": ["mobilegame", "rezi"],
    "Deadground": ["deadground"],
    "TapLedger": ["tapledger"],
    "Background Watcher": ["background watcher", "worklog"],
    "Camera pen": ["asetest", "pl-01", "camera pen"],
    "Lucra": ["lucra"],
    "Restaurant POS": ["restaurant", "pos-app", "nfc"],
    "YouTube TV": ["samsung-tv", "youtube-tv"],
}
SOURCES = {"cli": "Claude Code (terminal)", "claude-vscode": "Claude Code (VS Code)",
           "claude-desktop": "Claude Code (desktop app)", "sdk-cli": "Claude Code", "chat": "Claude chat",
           "note": "Note", "watcher": "Background Watcher", "backfill": "Rebuilt from git history"}
EVERY_SECONDS = 30 * 60


def conf():
    data = {}
    path = HERE / "worklog.json"
    if path.exists():
        data = json.loads(path.read_text(encoding="utf-8"))
    vault = Path(os.path.expanduser(data.get("vault", "~/Documents/Projects Vault")))
    projects = dict(PROJECTS)
    projects.update(data.get("vault_projects", {}))
    return data, vault, projects


def redact(text):
    try:
        sys.path.insert(0, str(HERE))
        from worklog import redact as r
        return r(text)
    except Exception:
        return text


def project_for(path, projects):
    low = str(path).lower().replace("\\", "/")
    for name, words in projects.items():
        if any(w in low for w in words):
            return name
    # Not a known project: use the git folder's name, if there is one.
    p = Path(path)
    for parent in [p, *p.parents]:
        if (parent / ".git").exists() and parent != HOME:
            return parent.name
    return None


# ---------- entries ----------

def write_entry(project, source, text, when=None, tag="", rebuild=True):
    _, vault, _ = conf()
    when = when or dt.datetime.now()
    folder = vault / project / "log"
    folder.mkdir(parents=True, exist_ok=True)
    readme = vault / project / "README.md"
    if not readme.exists():
        readme.write_text(f"# {project}\n\nStatus: (not written yet)\n", encoding="utf-8")
    name = f"{when:%Y-%m-%d-%H%M}-{COMPUTER}-{source}{('-' + tag) if tag else ''}.md"
    body = f"### {when:%Y-%m-%d %H:%M} · {SOURCES.get(source, 'Claude Code')} · {COMPUTER}\n\n{redact(text).strip()}\n"
    (folder / name).write_text(body, encoding="utf-8")
    if rebuild:
        globals()["rebuild"](project)
    return folder / name


def rebuild(only=None):
    """log.md = every entry of the project, newest first. The index lists projects by last activity."""
    _, vault, _ = conf()
    if not vault.exists():
        return
    rows = []
    for proj in sorted(p for p in vault.iterdir() if p.is_dir() and not p.name.startswith((".", "_"))):
        entries = sorted((proj / "log").glob("*.md"), reverse=True) if (proj / "log").exists() else []
        if only in (None, proj.name):
            text = f"# {proj.name}: log\n\nNewest first. Rebuilt automatically from the files in log/; edit README.md instead.\n\n"
            text += "\n".join(e.read_text(encoding="utf-8") for e in entries)
            (proj / "log.md").write_text(text, encoding="utf-8")
        last = entries[0].name[:16] if entries else ""
        rows.append((last, proj.name, len(entries)))
    rows.sort(reverse=True)
    index = "# Projects Vault\n\nOne folder per project: README.md (status and links) and log.md (every entry, newest first).\n\n"
    index += "| Project | Last entry | Entries |\n| --- | --- | --- |\n"
    for last, name, n in rows:
        when = f"{last[:10]} {last[11:13]}:{last[13:15]}" if last else "none yet"
        index += f"| [{name}]({name.replace(' ', '%20')}/README.md) | {when} | {n} |\n"
    (vault / "README.md").write_text(index, encoding="utf-8")


# ---------- Claude Code hook ----------

def hook():
    """Called by Claude Code with the hook's JSON on stdin. Hands the work to a background
    process and returns at once, so Claude Code never waits."""
    raw = sys.stdin.read()
    if os.environ.get("WORKLOG_VAULT_CHILD"):
        return
    queue = STATE / "queue"
    queue.mkdir(parents=True, exist_ok=True)
    try:
        data = json.loads(raw)
    except Exception:
        return
    data["entrypoint"] = os.environ.get("CLAUDE_CODE_ENTRYPOINT", "cli")
    data["at"] = time.time()
    (queue / f"{time.time_ns()}.json").write_text(json.dumps(data), encoding="utf-8")
    args = [sys.executable, str(Path(__file__).resolve()), "process"]
    env = dict(os.environ, WORKLOG_VAULT_CHILD="1")
    kw = {"stdin": subprocess.DEVNULL, "stdout": subprocess.DEVNULL, "stderr": subprocess.DEVNULL, "env": env}
    if platform.system() == "Windows":
        kw["creationflags"] = 0x00000008 | 0x00000200  # detached, new process group
    else:
        kw["start_new_session"] = True
    subprocess.Popen(args, **kw)


def read_session(path, start):
    prompts, files, answers, end = [], [], [], start
    with open(path, encoding="utf-8", errors="replace") as f:
        f.seek(start)
        for line in f:
            end += len(line.encode("utf-8"))
            try:
                d = json.loads(line)
            except Exception:
                continue
            msg = d.get("message") or {}
            content = msg.get("content")
            if d.get("type") == "user" and isinstance(content, str):
                if content.strip() and not content.lstrip().startswith("<"):
                    prompts.append(content.strip()[:600])
            elif d.get("type") == "user" and isinstance(content, list):
                for c in content:
                    if c.get("type") == "text" and not c.get("text", "").lstrip().startswith("<"):
                        prompts.append(c["text"].strip()[:600])
            elif d.get("type") == "assistant" and isinstance(content, list):
                for c in content:
                    if c.get("type") == "tool_use" and c.get("name") in ("Edit", "Write", "MultiEdit", "NotebookEdit"):
                        fp = (c.get("input") or {}).get("file_path") or (c.get("input") or {}).get("notebook_path")
                        if fp and fp not in files:
                            files.append(fp)
                    elif c.get("type") == "text" and c.get("text", "").strip():
                        answers.append(c["text"].strip()[:1500])
    return prompts, files, answers, end


def summarize(project, prompts, files, answers):
    data, _, _ = conf()
    names = [Path(f).name for f in files]
    plain = []
    for p in prompts[:6]:
        plain.append("- Asked: " + " ".join(p.split())[:220])
    if names:
        plain.append("- Files changed: " + ", ".join(names[:15]) + (f" and {len(names) - 15} more" if len(names) > 15 else ""))
    plain = "\n".join(plain)
    if not data.get("ai", True):
        return plain
    try:
        sys.path.insert(0, str(HERE))
        from worklog import api_key, log_spending, settings
        key = api_key()
        if not key:
            return plain
        prompt = (f"A developer worked with Claude Code on the project {project}. Below are his requests, the "
                  "files that were changed and Claude's last replies. Write a log entry in English, as Markdown: "
                  "2 to 5 bullet points, each one short line saying what was done or decided and why, in plain words, "
                  "then a line 'Files: ' with the main file names. No keys, passwords or personal data. Do not invent.\n\n"
                  + json.dumps({"requests": prompts[-12:], "files": names[:40], "replies": answers[-4:]}, ensure_ascii=False))
        model = data.get("vault_model", "claude-haiku-5-5")
        body = json.dumps({"model": model, "max_tokens": 500, "messages": [{"role": "user", "content": prompt}]}).encode()
        req = urllib.request.Request("https://api.anthropic.com/v1/messages", data=body, method="POST",
                                     headers={"x-api-key": key, "anthropic-version": "2023-06-01", "content-type": "application/json"})
        with urllib.request.urlopen(req, timeout=60) as r:
            out = json.loads(r.read())
        c = settings()
        c["model"] = model
        c["out"].mkdir(parents=True, exist_ok=True)
        log_spending(c, dt.date.today(), out.get("model", model), out.get("usage", {}))
        text = "".join(p.get("text", "") for p in out.get("content", [])).strip()
        return text or plain
    except Exception:
        return plain


def process():
    queue = STATE / "queue"
    if not queue.exists():
        return
    lock = STATE / "process.lock"
    try:
        fd = os.open(lock, os.O_CREAT | os.O_EXCL)
        os.close(fd)
    except FileExistsError:
        if time.time() - lock.stat().st_mtime < 600:
            return
        lock.unlink(missing_ok=True)
        return process()
    try:
        _, _, projects = conf()
        sessions_file = STATE / "sessions.json"
        sessions = json.loads(sessions_file.read_text()) if sessions_file.exists() else {}
        for item in sorted(queue.glob("*.json")):
            try:
                d = json.loads(item.read_text(encoding="utf-8"))
            except Exception:
                item.unlink(missing_ok=True)
                continue
            sid, path, cwd = d.get("session_id", ""), d.get("transcript_path", ""), d.get("cwd", "")
            ending = d.get("hook_event_name") == "SessionEnd"
            s = sessions.get(sid, {"offset": 0, "last": 0})
            if not ending and time.time() - s["last"] < EVERY_SECONDS:
                item.unlink(missing_ok=True)
                continue
            project = project_for(cwd, projects)
            if project and path and Path(path).exists():
                prompts, files, answers, end = read_session(path, s["offset"])
                if prompts or files:
                    text = summarize(project, prompts, files, answers)
                    write_entry(project, d.get("entrypoint", "cli"), text, tag=sid[:6])
                s = {"offset": end, "last": time.time()}
            sessions[sid] = s
            item.unlink(missing_ok=True)
        cutoff = time.time() - 30 * 86400
        sessions = {k: v for k, v in sessions.items() if v.get("last", 0) > cutoff}
        sessions_file.write_text(json.dumps(sessions), encoding="utf-8")
    finally:
        lock.unlink(missing_ok=True)


# ---------- git sync between computers ----------

def git(vault, *args):
    return subprocess.run(["git", "-C", str(vault), *args], capture_output=True, text=True, timeout=120)


def sync():
    _, vault, _ = conf()
    if not (vault / ".git").exists() or not git(vault, "remote").stdout.strip():
        return
    git(vault, "add", "-A")
    git(vault, "commit", "-q", "-m", f"Vault entries from {COMPUTER}")
    git(vault, "pull", "-q", "--rebase", "--autostash")
    git(vault, "push", "-q")
    rebuild()


def link(url):
    _, vault, _ = conf()
    vault.mkdir(parents=True, exist_ok=True)
    (vault / ".gitignore").write_text("log.md\n*/log.md\n.DS_Store\n", encoding="utf-8")
    if not (vault / ".git").exists():
        git(vault, "init", "-q", "-b", "main")
    git(vault, "remote", "remove", "origin")
    git(vault, "remote", "add", "origin", url)
    git(vault, "add", "-A")
    git(vault, "commit", "-q", "-m", f"Vault from {COMPUTER}")
    git(vault, "pull", "-q", "--rebase", "--allow-unrelated-histories", "origin", "main")
    print(git(vault, "push", "-q", "-u", "origin", "main").stderr or "Linked.")
    rebuild()


# ---------- install the Claude Code hook ----------

def install_hook():
    settings_path = HOME / ".claude" / "settings.json"
    settings_path.parent.mkdir(parents=True, exist_ok=True)
    data = json.loads(settings_path.read_text(encoding="utf-8")) if settings_path.exists() else {}
    if settings_path.exists():
        (settings_path.parent / "settings.before-vault.json").write_text(settings_path.read_text(encoding="utf-8"), encoding="utf-8")
    command = f'"{sys.executable}" "{Path(__file__).resolve()}" hook'
    hooks = data.setdefault("hooks", {})
    for event in ("Stop", "SessionEnd"):
        groups = hooks.setdefault(event, [])
        groups[:] = [g for g in groups if not any("vault.py" in h.get("command", "") for h in g.get("hooks", []))]
        groups.append({"hooks": [{"type": "command", "command": command, "timeout": 10}]})
    settings_path.write_text(json.dumps(data, indent=2) + "\n", encoding="utf-8")
    print(f"Claude Code will log to the vault from now on ({settings_path}).")


def main(args):
    if not args:
        print(__doc__)
    elif args[0] == "hook":
        hook()
    elif args[0] == "process":
        process()
    elif args[0] == "note" and len(args) >= 3:
        print(write_entry(args[1], "note", " ".join(args[2:])))
    elif args[0] == "rebuild":
        rebuild()
    elif args[0] == "sync":
        sync()
    elif args[0] == "link" and len(args) == 2:
        link(args[1])
    elif args[0] == "install-hook":
        install_hook()
    else:
        print(__doc__)


if __name__ == "__main__":
    try:
        main(sys.argv[1:])
    except Exception as error:
        if sys.argv[1:2] != ["hook"]:
            raise
        print(f"vault: {error}", file=sys.stderr)
