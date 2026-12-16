#!/usr/bin/env python3
"""Work log: runs every hour, notes which projects you touched, and drafts each day.

Every run looks at the files changed since the last run under your project folders,
groups them by project, adds what git knows (branch, new commits, uncommitted lines),
and appends it to ~/WorkLog/<day>-<computer>.md. Days without a commit are logged too,
because it watches files, not commits.

Each day that has ended gets a draft of what you worked on, <day>-<computer>-draft.md:
a catchy title, what you did in plain words, then the technical side. With an Anthropic API
key, Claude writes it; without one, a plain summary is written. A day with no activity still
gets a draft that says so.

Each project has a level, so you choose per project what Claude may see:
  off    not logged at all
  names  file names, line counts and commit messages only (the default)
  code   also the code changes (git diffs), minus secret files such as .env and keys,
         and with anything that looks like a key or password blanked out
Change a level with:  python3 worklog.py set TapLedger code
See them all with:    python3 worklog.py levels
They are kept in worklog.json next to this file, under "projects". Standard library only.
"""
import re
import datetime as dt
import json
import os
import platform
import socket
import subprocess
import sys
import urllib.request
from pathlib import Path

HERE = Path(__file__).resolve().parent
HOME = Path.home()

DEFAULTS = {
    # Folders that hold your projects. Missing ones are skipped.
    "roots": ["~/Documents", "~/Developer", "~/Desktop", "~/samsung-tv", "~/source/repos", "~/Projects"],
    "out": "~/WorkLog",
    "skip": ["node_modules", ".git", "build", "Build", "DerivedData", "dist", ".next", "Pods", ".venv", "venv",
             "__pycache__", "target", "out", "bin", "obj", ".cache", ".expo", ".gradle", "Library", ".Trash",
             "Temp", "Logs", ".build", ".swiftpm", "coverage", ".turbo", ".parcel-cache"],
    # Files ending like this are ignored, so builds and caches do not count as work.
    "skip_suffixes": [".log", ".tmp", ".lock", ".DS_Store", ".pyc", ".o", ".class", ".map"],
    "model": "claude-sonnet-5-5",
    # true: Claude writes the daily draft (needs an API key); false: free plain summary.
    "ai": True,
    # US dollars per million tokens, for the spending history. From Anthropic's pricing page, Dec 2026.
    "prices": {"claude-sonnet-5-5": [2, 10], "claude-haiku-5-5": [0.10, 0.50], "claude-opus-5-5": [4, 20]},
    # Per project folder name: "off", "names" or "code". Anything not listed is "names".
    "projects": {},
    # The most code, in characters, kept per project per hour and sent per day.
    "max_code_per_hour": 20000,
    "max_code_per_day": 60000,
    "max_files_per_project": 25,
}

COMPUTER = socket.gethostname().split(".")[0]


def settings():
    path = HERE / "worklog.json"
    data = dict(DEFAULTS)
    if path.exists():
        data.update(json.loads(path.read_text(encoding="utf-8")))
    data["roots"] = [Path(os.path.expanduser(r)) for r in data["roots"]]
    data["out"] = Path(os.path.expanduser(data["out"]))
    return data


def api_key():
    key = os.environ.get("ANTHROPIC_API_KEY", "").strip()
    if key:
        return key
    key_file = HOME / ".worklog-anthropic-key"
    if key_file.exists():
        return key_file.read_text(encoding="utf-8").strip()
    if platform.system() == "Darwin":
        try:
            return subprocess.run(["security", "find-generic-password", "-s", "worklog-anthropic", "-w"],
                                  capture_output=True, text=True, timeout=10).stdout.strip()
        except Exception:
            return ""
    return ""


SECRET_FILES = [":(exclude,glob)**/.env*", ":(exclude,glob)**/*.pem", ":(exclude,glob)**/*.key",
                ":(exclude,glob)**/*.p12", ":(exclude,glob)**/*.p8", ":(exclude,glob)**/*secret*",
                ":(exclude,glob)**/*credential*", ":(exclude,glob)**/*.xcconfig", ":(exclude,glob)**/*.keystore",
                ":(exclude,glob)**/*.mobileprovision", ":(exclude,glob)**/*.lock", ":(exclude,glob)**/package-lock.json"]
SECRET_TEXT = re.compile(
    r"(sk-ant-[\w-]+|sk-[A-Za-z0-9]{20,}|AKIA[0-9A-Z]{16}|eyJ[\w-]{20,}\.[\w-]+\.[\w-]+|-----BEGIN [A-Z ]*KEY-----[\s\S]*?-----END [A-Z ]*KEY-----"
    r"|(?i:(?:api[_-]?key|secret|password|passwd|token|private[_-]?key)\s*[:=]\s*)[\"']?[^\s\"',;]{8,})"
)


def redact(text):
    return SECRET_TEXT.sub("[hidden]", text)


def level(conf, project):
    levels = {k.lower(): v for k, v in conf["projects"].items()}
    return levels.get(project.name.lower(), "names")


def code_changes(conf, repo, since, limit):
    """Uncommitted changes plus the commits made since the last run, without secret files."""
    parts = [git(repo, "diff", "HEAD", "--no-color", "--", ".", *SECRET_FILES),
             git(repo, "log", f"--since=@{int(since)}", "-p", "--no-color", "--no-merges", "--format=commit %h %s", "--", ".", *SECRET_FILES)]
    text = redact("\n".join(p for p in parts if p))
    return text if len(text) <= limit else text[:limit] + "\n[cut here, too long]"


def git(repo, *args):
    try:
        result = subprocess.run(["git", "-C", str(repo), *args], capture_output=True, text=True, timeout=30)
        return result.stdout.strip() if result.returncode == 0 else ""
    except Exception:
        return ""


def project_of(path, root, repos):
    """The nearest git repository above the file, else the first folder under the root."""
    for parent in [path, *path.parents]:
        if parent in repos:
            return parent
        if parent == root:
            break
    relative = path.relative_to(root).parts
    return root / relative[0] if len(relative) > 1 else root


def scan(conf, since):
    skip = set(conf["skip"])
    suffixes = tuple(conf["skip_suffixes"])
    changed = {}  # project -> list of (mtime, path)
    repos = set()
    for root in conf["roots"]:
        if not root.is_dir():
            continue
        for current, dirs, files in os.walk(root, onerror=lambda e: None):
            current_path = Path(current)
            if ".git" in dirs:
                repos.add(current_path)
            dirs[:] = [d for d in dirs if d not in skip and not d.startswith(".")]
            for name in files:
                if name.startswith(".") or name.endswith(suffixes):
                    continue
                path = current_path / name
                try:
                    mtime = path.stat().st_mtime
                except OSError:
                    continue
                if mtime > since:
                    changed.setdefault((root, path), mtime)
    projects = {}
    for (root, path), mtime in changed.items():
        project = project_of(path, root, repos)
        if project == conf["out"] or conf["out"] in project.parents:
            continue
        projects.setdefault(project, []).append((mtime, path))
    return projects, repos


def run():
    conf = settings()
    out = conf["out"]
    out.mkdir(parents=True, exist_ok=True)
    state_path = out / f".state-{COMPUTER}.json"
    state = json.loads(state_path.read_text()) if state_path.exists() else {}
    now = dt.datetime.now()
    since = state.get("last_run", now.timestamp() - 3600)

    projects, repos = scan(conf, since)
    heads = state.get("heads", {})
    lines = []
    record = {"time": now.isoformat(timespec="minutes"), "computer": COMPUTER, "projects": []}

    # Repositories with new commits count even when no file changed since (for example a pull).
    for repo in repos:
        head = git(repo, "rev-parse", "HEAD")
        if head and heads.get(str(repo)) not in (None, head) and repo not in projects:
            projects[repo] = []
        if head:
            heads[str(repo)] = head

    for project in [p for p in projects if level(conf, p) == "off"]:
        del projects[project]

    for project in sorted(projects, key=lambda p: -max([m for m, _ in projects[p]] or [0])):
        files = sorted(projects[project], reverse=True)
        names = [str(p.relative_to(project)) for _, p in files[: conf["max_files_per_project"]]]
        entry = {"project": project.name, "path": str(project), "files": len(files), "names": names}
        text = [f"### {project.name}", f"`{project}`", f"- {len(files)} files changed"]
        if project in repos:
            branch = git(project, "rev-parse", "--abbrev-ref", "HEAD")
            commits = git(project, "log", f"--since=@{int(since)}", "--format=%h %s", "--no-merges")
            stat = git(project, "diff", "HEAD", "--shortstat")
            entry.update(branch=branch, commits=commits.splitlines(), uncommitted=stat)
            if level(conf, project) == "code":
                entry["code"] = code_changes(conf, project, since, conf["max_code_per_hour"])
            if branch:
                text.append(f"- branch `{branch}`")
            if stat:
                text.append(f"- not committed yet: {stat}")
            for commit in commits.splitlines():
                text.append(f"- commit {commit}")
        if names:
            more = f" and {len(files) - len(names)} more" if len(files) > len(names) else ""
            text.append("- " + ", ".join(names) + more)
        lines.append("\n".join(text))
        record["projects"].append(entry)

    day = now.date().isoformat()
    if lines:
        log = out / f"{day}-{COMPUTER}.md"
        header = "" if log.exists() else f"# Work log {day} ({COMPUTER})\n"
        with log.open("a", encoding="utf-8") as f:
            f.write(f"{header}\n## {now:%H:%M}\n\n" + "\n\n".join(lines) + "\n")
        with (out / f"{day}-{COMPUTER}.jsonl").open("a", encoding="utf-8") as f:
            f.write(json.dumps(record, ensure_ascii=False) + "\n")

    state["last_run"] = now.timestamp()
    state["heads"] = heads
    draft_finished_days(conf, state, now.date())
    state_path.write_text(json.dumps(state, indent=1))


def draft_finished_days(conf, state, today):
    """Every day before today gets a draft, also days the computer was off."""
    out = conf["out"]
    first = state.get("first_day") or today.isoformat()
    state.setdefault("first_day", first)
    day = dt.date.fromisoformat(state.get("drafted_until", first))
    while day < today:
        draft = out / f"{day.isoformat()}-{COMPUTER}-draft.md"
        if not draft.exists():
            draft.write_text(write_draft(conf, day), encoding="utf-8")
        day += dt.timedelta(days=1)
        state["drafted_until"] = day.isoformat()


def write_draft(conf, day):
    path = conf["out"] / f"{day.isoformat()}-{COMPUTER}.jsonl"
    records = [json.loads(l) for l in path.read_text(encoding="utf-8").splitlines() if l.strip()] if path.exists() else []
    title = f"# What I worked on, {day:%A %d %B %Y} ({COMPUTER})\n\n"
    if not records:
        return title + "No coding activity was recorded on this computer: no project files changed, or it was off.\n"
    hours = sorted({r["time"][11:13] for r in records})
    summary = {}
    for r in records:
        for p in r["projects"]:
            s = summary.setdefault(p["project"], {"files": 0, "names": set(), "commits": [], "hours": set(), "code": []})
            if p.get("code"):
                s["code"].append(p["code"])
            s["files"] += p["files"]
            s["names"].update(p.get("names", []))
            s["commits"] += [c for c in p.get("commits", []) if c not in s["commits"]]
            s["hours"].add(r["time"][11:13])
    facts = {}
    budget = conf["max_code_per_day"]
    for name, s in sorted(summary.items(), key=lambda x: -x[1]["files"]):
        facts[name] = {"files_changed": s["files"], "active_hours": sorted(s["hours"]),
                       "some_files": sorted(s["names"])[:40], "commits": s["commits"]}
        if s["code"] and budget > 0:
            # The latest hours say most about where the work ended up.
            code = "\n".join(reversed(s["code"]))[:budget]
            budget -= len(code)
            facts[name]["code_changes"] = code
    key = api_key() if conf.get("ai", True) else ""
    if key:
        try:
            return title + ask_claude(conf, key, day, facts) + "\n"
        except Exception as error:
            note = f"\n_(Claude could not write this one: {error}. Plain summary below.)_\n\n"
            return title + note + plain(facts, hours)
    return title + plain(facts, hours)


def plain(facts, hours):
    text = [f"Active in {len(hours)} of the hourly checks ({', '.join(h + ':00' for h in hours)}).", ""]
    for name, f in sorted(facts.items(), key=lambda x: -x[1]["files_changed"]):
        text.append(f"- **{name}**: {f['files_changed']} file changes"
                    + (f", {len(f['commits'])} commits" if f["commits"] else ", nothing committed"))
        for c in f["commits"][:8]:
            text.append(f"  - {c}")
    return "\n".join(text) + "\n"


def ask_claude(conf, key, day, facts):
    prompt = (
        "These are hourly notes from a developer's computer for one day: which projects changed, the names "
        "of some changed files, the hours they were active, commit messages, and for some projects the code "
        "changes themselves (diffs). Write his work log for that day in English, first person, as Markdown:\n"
        "1. A catchy title on the first line, starting with '## ', true to what was done.\n"
        "2. 'What I did': a short paragraph in plain language anyone could follow, no jargon.\n"
        "3. 'Under the hood': per project, the technical side: what was built or changed, how it works, "
        "notable decisions, languages and frameworks. Use the diffs where given; where there are only file "
        "names, say 'probably' when guessing.\n"
        "4. A last line 'Hours with activity: N'.\n"
        "Never quote keys, passwords, personal data or client names found in code. Do not invent results.\n\n"
        f"Day: {day.isoformat()}\n\n{json.dumps(facts, ensure_ascii=False, indent=1)}"
    )
    body = json.dumps({"model": conf["model"], "max_tokens": 2500,
                       "messages": [{"role": "user", "content": prompt}]}).encode()
    request = urllib.request.Request(
        "https://api.anthropic.com/v1/messages", data=body, method="POST",
        headers={"x-api-key": key, "anthropic-version": "2023-06-01", "content-type": "application/json"},
    )
    with urllib.request.urlopen(request, timeout=90) as response:
        data = json.loads(response.read())
    log_spending(conf, day, data.get("model", conf["model"]), data.get("usage", {}))
    return "".join(part.get("text", "") for part in data.get("content", []))


def log_spending(conf, day, model, usage):
    """One line per Claude call in ~/WorkLog/spending.jsonl: tokens and what they cost."""
    tokens_in, tokens_out = usage.get("input_tokens", 0), usage.get("output_tokens", 0)
    price = conf["prices"].get(conf["model"]) or conf["prices"].get(model) or [0, 0]
    cost = tokens_in * price[0] / 1e6 + tokens_out * price[1] / 1e6
    line = {"time": dt.datetime.now().isoformat(timespec="seconds"), "day": day.isoformat(), "computer": COMPUTER,
            "model": model, "input_tokens": tokens_in, "output_tokens": tokens_out, "cost_usd": round(cost, 5)}
    with (conf["out"] / "spending.jsonl").open("a", encoding="utf-8") as f:
        f.write(json.dumps(line) + "\n")


def command(args):
    path = HERE / "worklog.json"
    data = json.loads(path.read_text(encoding="utf-8")) if path.exists() else {}
    projects = data.setdefault("projects", {})
    if args[0] == "set" and len(args) == 3 and args[2] in ("off", "names", "code"):
        projects[args[1]] = args[2]
        path.write_text(json.dumps(data, indent=2, ensure_ascii=False) + "\n", encoding="utf-8")
        print(f"{args[1]}: {args[2]}")
    elif args[0] == "draft":
        # Writes (or rewrites) the draft for one day now: python3 worklog.py draft 2026-12-16
        conf = settings()
        conf["out"].mkdir(parents=True, exist_ok=True)
        day = dt.date.fromisoformat(args[1]) if len(args) > 1 else dt.date.today()
        path = conf["out"] / f"{day.isoformat()}-{COMPUTER}-draft.md"
        path.write_text(write_draft(conf, day), encoding="utf-8")
        print(path)
    elif args[0] == "levels":
        for name, value in sorted(projects.items(), key=lambda x: x[0].lower()):
            print(f"{name}: {value}")
        print("Every other project: names")
    else:
        print("Use:  python3 worklog.py set <project folder> off|names|code   or   python3 worklog.py levels")


if __name__ == "__main__":
    if len(sys.argv) > 1:
        command(sys.argv[1:])
        sys.exit(0)
    try:
        run()
        try:  # the Projects Vault: finish queued Claude Code entries, rebuild the logs, sync between computers
            import vault
            vault.process()
            vault.rebuild()
            vault.sync()
        except Exception as error:
            print(f"{dt.datetime.now():%Y-%m-%d %H:%M} vault: {error}", file=sys.stderr)
    except Exception as error:
        print(f"{dt.datetime.now():%Y-%m-%d %H:%M} worklog failed: {error}", file=sys.stderr)
        sys.exit(1)
