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
    # How every draft is written. Tuned for Google and AI search; change any of it in the app (Writing).
    "style": {
        "language": "English",            # or "Romanian", or "English and Romanian"
        "voice": "first person, warm and plain, never boastful",
        "audience": "potential clients and other developers",
        "length_words": 350,               # body length, roughly
        "title": "catchy",                 # catchy | descriptive | keyword-first
        "answer_first": True,              # open with 1-2 sentences saying what was built and why (what AI search quotes)
        "sections": ["What I did", "Under the hood"],
        "keywords": [],                    # phrases to use where they are true, e.g. "aplicatii web Bucuresti"
        "faq": False,                      # end with 2-3 short questions and answers
        "tags": True,                      # a line of 3-6 topic tags
        "meta_description": True,          # one line of at most 155 characters, for the page's description
        "slug": True,                      # a short URL slug
        "extra": "",                       # your own instructions, added last
    },
}

COMPUTER = socket.gethostname().split(".")[0]


def settings():
    path = HERE / "worklog.json"
    data = dict(DEFAULTS)
    if path.exists():
        data.update(json.loads(path.read_text(encoding="utf-8")))
    data["style"] = {**DEFAULTS["style"], **(data.get("style") or {})}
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
        "changes themselves (diffs). Write his build log for that day as Markdown.\n\n"
        + style_rules(conf["style"]) +
        "\nUse the diffs where given; where there are only file names, say 'probably' when guessing. "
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


def style_rules(st):
    """The writing settings, turned into instructions. One place, so every draft is written the same way."""
    titles = {"catchy": "a catchy title that stays true to what was done",
              "descriptive": "a plain, descriptive title saying exactly what was built",
              "keyword-first": "a title that starts with the main keyword, then what was built"}
    rules = [f"Language: {st['language']}. Voice: {st['voice']}. Written for {st['audience']}.",
             f"1. First line: '## ' and {titles.get(st['title'], titles['catchy'])}."]
    n = 2
    if st.get("answer_first"):
        rules.append(f"{n}. Then 1-2 sentences that answer on their own: what was built or fixed, for whom, and why it matters. "
                     "Search engines and AI assistants quote this part, so make it self-contained and specific.")
        n += 1
    for sec in st.get("sections") or []:
        rules.append(f"{n}. A section '### {sec}'.")
        n += 1
    rules.append(f"Body about {int(st.get('length_words') or 350)} words in total. Short paragraphs, concrete names "
                 "of languages, frameworks and tools, real numbers where the notes give them.")
    if st.get("keywords"):
        rules.append("Where they are true, use these phrases naturally, at most once each: " + ", ".join(st["keywords"]) + ".")
    if st.get("faq"):
        rules.append("End with '### Questions' and 2-3 short questions a client might search for, each answered in 1-2 sentences.")
    meta = []
    if st.get("tags"):
        meta.append("'Tags: ' and 3-6 topic tags")
    if st.get("meta_description"):
        meta.append("'Description: ' and one sentence of at most 155 characters")
    if st.get("slug"):
        meta.append("'Slug: ' and a short lowercase URL slug")
    if meta:
        rules.append("Last, each on its own line: " + "; ".join(meta) + ".")
    rules.append("Then a line 'Hours with activity: N'.")
    if st.get("extra"):
        rules.append("Also: " + st["extra"])
    return "\n".join(rules) + "\n"


def log_spending(conf, day, model, usage):
    """One line per Claude call in ~/WorkLog/spending.jsonl: tokens and what they cost."""
    tokens_in, tokens_out = usage.get("input_tokens", 0), usage.get("output_tokens", 0)
    price = conf["prices"].get(conf["model"]) or conf["prices"].get(model) or [0, 0]
    cost = tokens_in * price[0] / 1e6 + tokens_out * price[1] / 1e6
    line = {"time": dt.datetime.now().isoformat(timespec="seconds"), "day": day.isoformat(), "computer": COMPUTER,
            "model": model, "input_tokens": tokens_in, "output_tokens": tokens_out, "cost_usd": round(cost, 5)}
    with (conf["out"] / "spending.jsonl").open("a", encoding="utf-8") as f:
        f.write(json.dumps(line) + "\n")


# ---------- backfill: rebuild past days ----------

def backfill(conf, since, until=None, use_ai=False, max_ai=30, progress=print):
    """Rebuilds days before the watcher existed, from git history (every commit, with its date) and
    from file dates (the last time each file changed). Writes a draft for each day that has none,
    marked as rebuilt, and one Projects Vault entry per project and day. Never overwrites."""
    until = until or dt.date.today()
    start = dt.datetime.combine(since, dt.time()).timestamp()
    skip = set(conf["skip"])
    progress(f"Looking for projects in {len(conf['roots'])} folders...")
    days = {}   # day -> project name -> {"path", "commits", "files"}

    def slot(day, project):
        return days.setdefault(day, {}).setdefault(project.name, {"path": str(project), "commits": [], "files": set()})

    projects, repos = scan(conf, start)
    for repo in sorted(repos):
        if level(conf, repo) == "off":
            continue
        log = git(repo, "log", f"--since={since.isoformat()}", f"--until={until.isoformat()} 23:59", "--no-merges",
                  "--date=short", "--format=@@%ad|%h|%s", "--name-only")
        day = None
        for line in log.splitlines():
            if line.startswith("@@"):
                d, h, subject = (line[2:].split("|", 2) + ["", ""])[:3]
                day = dt.date.fromisoformat(d)
                slot(day, repo)["commits"].append(f"{h} {subject}")
            elif line.strip() and day:
                slot(day, repo)["files"].add(line.strip())
    for project, files in projects.items():
        if level(conf, project) == "off":
            continue
        for mtime, path in files:
            day = dt.date.fromtimestamp(mtime)
            if since <= day <= until:
                try:
                    slot(day, project)["files"].add(str(path.relative_to(project)))
                except ValueError:
                    pass
    progress(f"Found activity on {len(days)} days.")
    sys.path.insert(0, str(HERE))
    try:
        import vault
    except Exception:
        vault = None
    key = api_key() if use_ai else ""
    written = ai_used = 0
    for day in sorted(days):
        facts = {}
        for name, d in sorted(days[day].items(), key=lambda x: -len(x[1]["files"])):
            facts[name] = {"files_changed": len(d["files"]), "commits": d["commits"],
                           "some_files": sorted(d["files"])[:40], "active_hours": []}
            if vault:
                _, _, vmap = vault.conf()
                vname = vault.project_for(d["path"], vmap) or name
                tag = name[:12].replace(" ", "-")
                entry_dir = vault.conf()[1] / vname / "log"
                if not (entry_dir.exists() and list(entry_dir.glob(f"{day.isoformat()}-*-backfill-{tag}.md"))):
                    lines = [f"- Rebuilt from git history and file dates, not logged live."]
                    lines += [f"- Commit: {c.split(' ', 1)[-1]}" for c in d["commits"][:10]]
                    if d["files"]:
                        lines.append(f"- {len(d['files'])} files changed, e.g. " + ", ".join(Path(f).name for f in sorted(d["files"])[:8]))
                    vault.write_entry(vname, "backfill", "\n".join(lines),
                                      when=dt.datetime.combine(day, dt.time(23, 0)), tag=tag, rebuild=False)
        draft = conf["out"] / f"{day.isoformat()}-{COMPUTER}-draft.md"
        if draft.exists():
            continue
        title = f"# What I worked on, {day:%A %d %B %Y} (rebuilt from git history)\n\n"
        note = "_Rebuilt later from commits and file dates, not logged live, so hours are unknown._\n\n"
        body = plain(facts, [])
        if key and ai_used < max_ai and any(f["commits"] for f in facts.values()):
            try:
                body = ask_claude(conf, key, day, facts)
                ai_used += 1
            except Exception as error:
                note += f"_(Claude could not write this one: {error}.)_\n\n"
        draft.write_text(title + note + body + "\n", encoding="utf-8")
        written += 1
        progress(f"{day.isoformat()}: {', '.join(facts)}")
    if vault:
        vault.rebuild()
    progress(f"Done: {written} days rebuilt" + (f", {ai_used} written by Claude." if ai_used else "."))
    return written


# ---------- blog posts: one brief from everything that was logged ----------
# Posts live in the Projects Vault under _Blog/, so every computer's watcher sees the same posts.
# Daily drafts are copied to _Daily/ for the same reason.

def call_claude(conf, key, prompt, max_tokens=4000, what=None):
    body = json.dumps({"model": conf["model"], "max_tokens": max_tokens,
                       "messages": [{"role": "user", "content": prompt}]}).encode()
    request = urllib.request.Request(
        "https://api.anthropic.com/v1/messages", data=body, method="POST",
        headers={"x-api-key": key, "anthropic-version": "2023-06-01", "content-type": "application/json"})
    with urllib.request.urlopen(request, timeout=180) as response:
        data = json.loads(response.read())
    log_spending(conf, what or dt.date.today(), data.get("model", conf["model"]), data.get("usage", {}))
    return "".join(part.get("text", "") for part in data.get("content", [])).strip()


def vault_dir():
    sys.path.insert(0, str(HERE))
    import vault
    return vault.conf()[1]


def share_drafts(conf):
    """Copies this computer's daily drafts into the vault, so the other computers see them."""
    folder = vault_dir() / "_Daily"
    folder.mkdir(parents=True, exist_ok=True)
    for draft in conf["out"].glob(f"*-{COMPUTER}-draft.md"):
        target = folder / draft.name
        if not target.exists() or target.stat().st_mtime < draft.stat().st_mtime:
            target.write_bytes(draft.read_bytes())


def gather(start, end):
    """Everything logged between two dates: vault entries of every project (Claude Code, chats, notes,
    the site, rebuilt days) and the daily drafts of every computer."""
    v = vault_dir()
    parts = []
    for entry in sorted(v.glob("*/log/*.md")):
        if entry.parent.parent.name.startswith("_"):
            continue
        try:
            day = dt.date.fromisoformat(entry.name[:10])
        except ValueError:
            continue
        if start <= day <= end:
            parts.append(f"[{entry.parent.parent.name}] " + entry.read_text(encoding="utf-8").strip())
    for draft in sorted((v / "_Daily").glob("*-draft.md")):
        try:
            day = dt.date.fromisoformat(draft.name[:10])
        except ValueError:
            continue
        if start <= day <= end:
            parts.append(f"[Daily draft {draft.name[:-9]}]\n" + draft.read_text(encoding="utf-8").strip())
    return "\n\n---\n\n".join(parts)


def front(meta, body):
    head = "\n".join(f"{k}: {json.dumps(val, ensure_ascii=False)}" for k, val in meta.items())
    return f"---\n{head}\n---\n\n{body.strip()}\n"


def split_front(text):
    if text.startswith("---\n") and "\n---\n" in text[4:]:
        head, body = text[4:].split("\n---\n", 1)
        meta = {}
        for line in head.splitlines():
            if ": " in line:
                k, val = line.split(": ", 1)
                try:
                    meta[k] = json.loads(val)
                except ValueError:
                    meta[k] = val
        return meta, body.strip()
    return {}, text.strip()


POST_RULES = (
    "It goes on his business website (Lucra, PETRE LUCA S.R.L., he builds websites, apps and software) as a "
    "blog post whose main job is to be found on Google and quoted by AI assistants. Rules: one H1-level idea in "
    "the '## ' title (under 60 characters, the main keyword near the start); '### ' subheadings that say what each "
    "part is about; short paragraphs; concrete, checkable facts (names of technologies, what changed, numbers "
    "from the notes); no filler, no hype, nothing invented, nothing about clients' private data, no keys or "
    "passwords; internal-link ideas as [text](#) only where natural. "
)


def make_post(conf, start, end, key=None):
    key = key or api_key()
    material = gather(start, end)
    if not material:
        raise SystemExit("Nothing was logged in that period.")
    if len(material) > 120000:
        material = material[-120000:]
    period = f"{start:%d %B %Y} to {end:%d %B %Y}" if start != end else f"{start:%d %B %Y}"
    if not key:
        body = f"## What I built, {period}\n\n" + "\n\n".join(
            l for l in material.splitlines() if l.startswith(("- ", "### ", "[")))[:8000]
    else:
        prompt = ("Below is everything logged about a developer's work from " + period + ": his coding sessions with "
                  "Claude Code, his chats about his projects, notes, changes to his website and daily drafts. Write ONE "
                  "blog post that tells what he built and decided in that period, grouped by project, most important first.\n\n"
                  + POST_RULES + "\n\n" + style_rules(conf["style"]) + "\n\nThe notes:\n\n" + material)
        body = call_claude(conf, key, prompt, 4000, end)
    title = next((l[3:].strip() for l in body.splitlines() if l.startswith("## ")), f"What I built, {period}")
    meta = {"title": title, "from": start.isoformat(), "until": end.isoformat(),
            "created": dt.datetime.now().isoformat(timespec="minutes"), "computer": COMPUTER, "status": "draft"}
    folder = vault_dir() / "_Blog"
    folder.mkdir(parents=True, exist_ok=True)
    slug = re.sub(r"[^a-z0-9]+", "-", title.lower()).strip("-")[:60] or "post"
    path = folder / f"{end.isoformat()}-{slug}.md"
    path.write_text(front(meta, body), encoding="utf-8")
    return path


def revise_post(conf, path, instruction, seo=False):
    key = api_key()
    if not key:
        raise SystemExit("Add an Anthropic API key in the app first (AI and spending).")
    meta, body = split_front(Path(path).read_text(encoding="utf-8"))
    if seo:
        instruction = ("Optimize this post for Google and AI search without changing any fact: a title under 60 "
                       "characters with the main keyword first; an opening of 1-2 sentences that answers on its own; "
                       "clear '### ' subheadings phrased the way people search; the keywords below used naturally where "
                       "true; a 'Description:' line of at most 155 characters, 'Tags:' and 'Slug:' lines at the end; "
                       "cut repetition. Keywords: " + (", ".join(conf["style"].get("keywords") or []) or "(none given)"))
    prompt = ("Here is a blog post in Markdown. Change it as asked and return the whole post, nothing else.\n\n"
              + POST_RULES + "\n\nWhat to change: " + instruction + "\n\nThe post:\n\n" + body)
    new = call_claude(conf, key, prompt, 4000)
    title = next((l[3:].strip() for l in new.splitlines() if l.startswith("## ")), meta.get("title", ""))
    meta.update(title=title, edited=dt.datetime.now().isoformat(timespec="minutes"))
    Path(path).write_text(front(meta, new), encoding="utf-8")
    return path


def weekly_post(conf):
    """On Mondays, last week's post is drafted by itself (once, by whichever computer gets there first)."""
    today = dt.date.today()
    if today.weekday() != 0 or not conf.get("ai", True) or not conf.get("weekly_post", True) or not api_key():
        return
    start, end = today - dt.timedelta(days=7), today - dt.timedelta(days=1)
    folder = vault_dir() / "_Blog"
    if folder.exists() and any(p.name.startswith(end.isoformat()) for p in folder.glob("*.md")):
        return
    try:
        make_post(conf, start, end)
    except SystemExit:
        pass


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
    elif args[0] == "backfill" and len(args) >= 2:
        # python3 worklog.py backfill 2025-01-01 [2025-06-30] [--ai] [--max 30]
        conf = settings()
        conf["out"].mkdir(parents=True, exist_ok=True)
        dates = [a for a in args[1:] if a[:1].isdigit() and "-" in a]
        use_ai = "--ai" in args
        max_ai = int(args[args.index("--max") + 1]) if "--max" in args else 30
        backfill(conf, dt.date.fromisoformat(dates[0]), dt.date.fromisoformat(dates[1]) if len(dates) > 1 else None,
                 use_ai, max_ai, progress=lambda m: print(m, flush=True))
    elif args[0] == "post" and len(args) >= 3:
        # python3 worklog.py post 2026-12-08 2026-12-14
        conf = settings()
        print(make_post(conf, dt.date.fromisoformat(args[1]), dt.date.fromisoformat(args[2])))
    elif args[0] in ("revise", "seo") and len(args) >= 2:
        # python3 worklog.py revise <post file> "make it shorter"   |   python3 worklog.py seo <post file>
        conf = settings()
        print(revise_post(conf, args[1], " ".join(args[2:]), seo=args[0] == "seo"))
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
            conf_now = settings()
            share_drafts(conf_now)
            vault.sync()           # first pull, so a post the other computer already wrote is not written twice
            weekly_post(conf_now)
            vault.rebuild()
            vault.sync()
        except Exception as error:
            print(f"{dt.datetime.now():%Y-%m-%d %H:%M} vault: {error}", file=sys.stderr)
    except Exception as error:
        print(f"{dt.datetime.now():%Y-%m-%d %H:%M} worklog failed: {error}", file=sys.stderr)
        sys.exit(1)
