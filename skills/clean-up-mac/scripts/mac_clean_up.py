#!/usr/bin/env python3
"""clean-up-mac: find and remove coding clutter on a Mac without losing work.

Every deletion goes through one guard and one ledger. Nothing leaves the Mac
unless it can be rebuilt, an exact copy was verified first, or it belongs to a
throwaway category with a time limit. Everything else waits for the user's yes.

Standard library only, compatible with the Python 3.9 that ships with macOS.

Commands
  scan      read-only inventory, writes scan.json and prints a summary
  options   the plain-English depth options with sizes and time estimates
  plan      choose items for a depth and categories, writes a plan file
  approve   mark plan items as approved by id or category
  apply     carry out the approved items of a plan or ticked checklist
  checklist write the monthly Markdown checklist from a plan
  memory    stop leftover tool servers and old dev servers
  archive   archive one project to GitHub and the cloud folder, then remove it
  revive    bring an archived project back
  keep      protect a path from every rule
  schedule  install | remove | status for the launchd jobs
  run-scheduled  entry point for launchd (memory | weekly | monthly | checklist)
"""

import argparse
import datetime as dt
import gzip
import hashlib
import json
import os
import re
import shutil
import subprocess
import sys
import tarfile
import time
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

VERSION = "0.46.0"
DAY = 86400

# ---------------------------------------------------------------------------
# Defaults. A user's ~/.mac-clean-up/config.json overrides any key.
# ---------------------------------------------------------------------------

DEFAULT_CONFIG = {
    "project_roots": ["Developer", "Projects", "code", "dev", "src", "repos", "Documents", "Desktop"],
    # Absolute folders outside the home folder (for example projects on an external drive) that the
    # clean-up may also act inside. The folder itself is never removed, only things inside it.
    "extra_roots": [],
    "protected": ["Documents/Keep", "Pictures", "Library/Mobile Documents"],
    "keep_dir": "Documents/Keep",
    "cloud_archive": "Library/Mobile Documents/com~apple~CloudDocs/Mac Archive",
    "github": {"personal_account": "", "work_accounts": [], "archive_prefix": "archive-"},
    "drafts_roots": [],
    "backup_markers": ["Backups", "backup-", "-backup"],
    "video_work_patterns": ["renders/work", "mograph/out", "/_seg", "/_looktest", "storyboard/assets/cut-v"],
    "limits": {
        "worktree_idle_days": 7,
        "branch_local_only_days": 30,
        "stash_days": 60,
        "quiet_project_days": 30,
        "sleeping_project_days": 90,
        "explainer_unopened_days": 30,
        "desktop_screenshot_days": 14,
        "debug_capture_days": 21,
        "screen_recording_days": 60,
        "downloads_days": 45,
        "video_work_days": 60,
        "draft_days": 90,
        "backup_snapshot_days": 30,
        "codex_conversation_days": 60,
        "other_conversation_days": 90,
        "dev_server_hours": 24,
        "swap_warning_gb": 20,
        "agent_app_warning_days": 2,
        "codex_tmp_days": 1,
        "claude_cli_log_days": 30,
        "codex_thread_idle_days": 14,
        "codex_threads_per_run": 300,
        "agent_log_days": 7,
        "claude_session_warning_hours": 12,
        "docker_warning_hours": 24,
        "tool_server_warning_gb": 4,
    },
    # Claude Code project folders whose transcripts are machine-made runs, not conversations.
    "agent_log_projects": ["double-shot-latte"],
    # report_only covers every category except those in live_categories.
    "schedule": {"report_only": True, "installed_on": "", "live_categories": [], "daily_time": "13:45"},
    "conversations": "auto",
    "checklist_valid_days": 10,
}
DOC_EXTENSIONS = (".docx", ".doc", ".pdf", ".pptx", ".xlsx", ".csv", ".zip", ".skill", ".key", ".pages", ".numbers")

REGENERABLE = {
    "node_modules": ("package.json",),
    ".next": ("package.json",),
    ".turbo": ("package.json",),
    ".expo": ("package.json", "app.json", "app.config.js", "app.config.ts"),
    ".venv": ("pyproject.toml", "requirements.txt", "setup.py", "uv.lock", "Pipfile"),
    "venv": ("pyproject.toml", "requirements.txt", "setup.py", "uv.lock", "Pipfile"),
    "Pods": ("Podfile",),
    ".gradle": ("build.gradle", "build.gradle.kts", "settings.gradle"),
    "DerivedData": (),
    "__pycache__": (),
    ".pytest_cache": (),
}
WALK_SKIP = {"node_modules", ".git", ".next", ".venv", "venv", "Pods", ".gradle", "__pycache__",
             "dist", "build", ".turbo", ".expo", "DerivedData", ".cache", "Library", ".Trash"}
DEBUG_CAPTURE_DIRS = {".playwright-mcp", "test-results", "playwright-report", ".maestro-output"}
PRESERVING_DIR = re.compile(r"backup|preservation|^pre-apply-|^logs$|^archive", re.I)
UUID = re.compile(r"([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})")
EXPLAINER_NAME = re.compile(r"explain|diagram|recap|walkthrough|overview|visual-?plan|plan-review|diff-review|fact-check", re.I)
APP_DIRS = re.compile(r"/(src|app|pages|components|public|templates?|static|node_modules)/")
SCREENSHOT_NAME = re.compile(r"^(Screenshot|Screen Shot|Screen Recording|Simulator Screen|Simulator Screenshot|Simulator Recording|CleanShot)", re.I)
MCP_MARKERS = ("mcp", "/.claude/plugins/cache/", "/.codex/plugins/", "/_npx/", "codegraph", "node_repl")
DEV_SERVER = re.compile(r"next-server|next dev|vite(\s|$)|webpack-dev-server|expo start|react-native start|metro")
AGENT_APPS = {"ChatGPT": "Codex/ChatGPT", "Claude": "Claude", "Cursor": "Cursor"}

# ---------------------------------------------------------------------------
# Context
# ---------------------------------------------------------------------------


class Ctx:
    def __init__(self, home=None):
        self.home = Path(home or os.environ.get("MAC_CLEAN_UP_HOME") or Path.home()).resolve()
        self.test_mode = bool(home or os.environ.get("MAC_CLEAN_UP_HOME"))
        self.state = self.home / ".mac-clean-up"
        self.now = float(os.environ.get("MAC_CLEAN_UP_NOW") or time.time())
        self.config = self._load_config()
        self.limits = self.config["limits"]
        self.extra_roots = [Path(os.path.expanduser(str(x))).resolve() for x in self.config.get("extra_roots") or []
                            if os.path.isabs(os.path.expanduser(str(x)))]

    def allowed_roots(self):
        return [self.home] + self.extra_roots

    def extra_root_of(self, rp):
        for r in self.extra_roots:
            if str(rp).startswith(str(r) + os.sep):
                return r
        return None

    def _load_config(self):
        cfg = json.loads(json.dumps(DEFAULT_CONFIG))
        p = self.state / "config.json"
        if p.exists():
            user = json.loads(p.read_text())
            for k, v in user.items():
                if isinstance(v, dict) and isinstance(cfg.get(k), dict):
                    cfg[k].update(v)
                else:
                    cfg[k] = v
        return cfg

    def p(self, rel):
        return (self.home / rel) if not os.path.isabs(str(rel)) else Path(rel)

    def days_ago(self, ts):
        return (self.now - ts) / DAY

    def cloud(self):
        c = self.p(self.config["cloud_archive"])
        return c if c.parent.exists() else None

    def protected(self):
        out = [self.p(x).resolve() for x in self.config["protected"]]
        out.append(self.p(self.config["keep_dir"]).resolve())
        out.append(self.state.resolve())
        for line in self._keep_list():
            out.append(Path(line).resolve())
        return out

    def _keep_list(self):
        f = self.state / "keep.txt"
        return [l.strip() for l in f.read_text().splitlines() if l.strip()] if f.exists() else []


UNREADABLE = set()


def ls(path):
    """List a folder; folders macOS privacy settings hide from this process are recorded and skipped."""
    try:
        return list(Path(path).iterdir())
    except OSError:
        UNREADABLE.add(str(path))
        return []


def run(cmd, cwd=None, timeout=60, check=False):
    try:
        r = subprocess.run(cmd, cwd=cwd, capture_output=True, text=True, timeout=timeout)
    except (subprocess.TimeoutExpired, FileNotFoundError, NotADirectoryError):
        return None
    if check and r.returncode != 0:
        return None
    return r


def git(repo, *args, timeout=30):
    r = run(["git", "-C", str(repo)] + list(args), timeout=timeout)
    return r.stdout.strip() if r and r.returncode == 0 else None


def du_bytes(path, timeout=120):
    r = run(["du", "-sk", str(path)], timeout=timeout)
    try:
        return int(r.stdout.split()[0]) * 1024 if r and r.stdout else 0
    except (ValueError, IndexError):
        return 0


def human(n):
    for unit in ("B", "KB", "MB", "GB", "TB"):
        if abs(n) < 1024 or unit == "TB":
            return ("%.1f %s" % (n, unit)) if unit in ("GB", "TB") else ("%d %s" % (n, unit))
        n /= 1024.0


def newest_mtime(path, limit=20000):
    """Newest mtime under path, skipping heavy dirs; bounded for speed."""
    best = 0.0
    seen = 0
    try:
        best = os.stat(path).st_mtime
    except OSError:
        return 0.0
    if not os.path.isdir(path):
        return best
    for d, ds, fs in os.walk(path):
        ds[:] = [x for x in ds if x not in WALK_SKIP]
        for f in fs:
            try:
                best = max(best, os.lstat(os.path.join(d, f)).st_mtime)
            except OSError:
                pass
            seen += 1
            if seen >= limit:
                return best
    return best


def last_opened(paths):
    """macOS 'last opened' dates (kMDItemLastUsedDate) in batches of 200."""
    override = os.environ.get("MAC_CLEAN_UP_LASTUSED_JSON")
    if override:
        data = json.loads(Path(override).read_text())
        return {p: data.get(p) for p in paths}
    out = {}
    paths = [str(p) for p in paths]
    for i in range(0, len(paths), 200):
        batch = paths[i:i + 200]
        r = run(["mdls", "-raw", "-name", "kMDItemLastUsedDate"] + batch, timeout=60)
        values = r.stdout.split("\0") if r else []
        for p, v in zip(batch, values + [""] * len(batch)):
            v = v.strip()
            if not v or v == "(null)":
                out[p] = None
            else:
                try:
                    out[p] = time.mktime(time.strptime(v[:19], "%Y-%m-%d %H:%M:%S"))
                except ValueError:
                    out[p] = None
    return out


def process_table():
    fake = os.environ.get("MAC_CLEAN_UP_PS_JSON")
    if fake:
        return json.loads(Path(fake).read_text())
    r = run(["ps", "-Ao", "pid=,ppid=,etime=,rss=,command="], timeout=30)
    rows = []
    for line in (r.stdout.splitlines() if r else []):
        parts = line.split(None, 4)
        if len(parts) < 5:
            continue
        pid, ppid, etime, rss, cmd = parts
        rows.append({"pid": int(pid), "ppid": int(ppid), "seconds": etime_seconds(etime), "rss": int(rss) * 1024, "command": cmd})
    return rows


def etime_seconds(e):
    days = 0
    if "-" in e:
        d, e = e.split("-", 1)
        days = int(d)
    parts = [int(x) for x in e.split(":")]
    while len(parts) < 3:
        parts.insert(0, 0)
    h, m, s = parts
    return days * DAY + h * 3600 + m * 60 + s


def process_cwds():
    fake = os.environ.get("MAC_CLEAN_UP_CWDS_JSON")
    if fake:
        return json.loads(Path(fake).read_text())
    r = run(["lsof", "-d", "cwd", "-Fn"], timeout=60)
    return sorted({l[1:] for l in (r.stdout.splitlines() if r else []) if l.startswith("n/")})


def launchd_pids():
    if os.environ.get("MAC_CLEAN_UP_PS_JSON"):
        return set()
    r = run(["launchctl", "list"], timeout=20)
    pids = set()
    for line in (r.stdout.splitlines()[1:] if r else []):
        first = line.split("\t", 1)[0]
        if first.isdigit():
            pids.add(int(first))
    return pids


def referenced_paths(ctx):
    """Strings that point into the home folder from tool-server configs, launch agents and running processes.

    Paths can contain spaces ("Python Projects"), so values are read whole: JSON strings,
    quoted TOML strings, plist <string> values and full process command lines. A project
    counts as used when its folder appears inside any of these strings.
    """
    roots = [str(r) + "/" for r in ctx.allowed_roots()]
    found = set()

    def add(value):
        if isinstance(value, str) and any(r in value for r in roots):
            found.add(value)

    def walk_json(node):
        if isinstance(node, dict):
            for v in node.values():
                walk_json(v)
        elif isinstance(node, list):
            for v in node:
                walk_json(v)
        else:
            add(node)

    def mcp_sections(node):
        # ~/.claude.json lists every project ever opened; only its tool-server sections matter.
        if isinstance(node, dict):
            for k, v in node.items():
                if k == "mcpServers":
                    walk_json(v)
                else:
                    mcp_sections(v)
        elif isinstance(node, list):
            for v in node:
                mcp_sections(v)

    for name, only_mcp in ((".claude.json", True), (".cursor/mcp.json", False), (".claude/settings.json", True),
                           ("Library/Application Support/Claude/claude_desktop_config.json", False)):
        f = ctx.home / name
        try:
            data = json.loads(f.read_text())
        except (OSError, ValueError):
            continue
        (mcp_sections if only_mcp else walk_json)(data)
    toml = ctx.home / ".codex/config.toml"
    try:
        # Only [mcp_servers...] tables describe running servers; [projects."<path>"] only marks trusted folders.
        section = ""
        for line in toml.read_text().splitlines():
            stripped = line.strip()
            if stripped.startswith("["):
                section = stripped
                continue
            if section.startswith("[mcp_servers"):
                for m in re.finditer(r'"((?:[^"\\]|\\.)*)"|\'([^\']*)\'', line):
                    add(m.group(1) or m.group(2))
    except OSError:
        pass
    agents = ctx.home / "Library/LaunchAgents"
    for plist_file in (sorted(agents.glob("*.plist")) if agents.is_dir() else []):
        if plist_file.name.startswith("com.shva.mac-clean-up."):
            continue
        try:
            for value in re.findall(r"<string>([^<]*)</string>", plist_file.read_text(errors="ignore")):
                add(value)
        except OSError:
            pass
    for row in process_table():
        # The clean-up's own command line names the project it is working on; it does not count as use.
        if "mac_clean_up.py" not in row["command"] and row["pid"] != os.getpid():
            add(row["command"])
    return found


def is_referenced(path, refs):
    for prefix in {str(path).rstrip("/"), os.path.realpath(str(path)).rstrip("/")}:
        if any(r == prefix or (prefix + "/") in r or r.endswith(prefix) for r in refs):
            return True
    return False


def tools_present(ctx):
    forced = os.environ.get("MAC_CLEAN_UP_TOOLS")
    names = ["gh", "brew", "npm", "pnpm", "yarn", "bun", "uv", "pip3", "conda", "go", "cargo", "pod",
             "xcrun", "docker", "ollama", "git"]
    if forced is not None:
        return {n: (n in forced.split(",")) for n in names + ["claude", "codex", "cursor", "hermes"]}
    found = {n: bool(shutil.which(n)) for n in names}
    found["xcode"] = (ctx.home / "Library/Developer/Xcode").exists()
    found["android"] = (ctx.home / "Library/Android").exists()
    found["claude"] = (ctx.home / ".claude").exists()
    found["claude_app"] = Path("/Applications/Claude.app").exists()
    found["codex"] = (ctx.home / ".codex").exists()
    found["cursor"] = (ctx.home / ".cursor").exists()
    found["hermes"] = (ctx.home / ".hermes").exists()
    found["lmstudio"] = (ctx.home / ".lmstudio").exists()
    found["screen_studio"] = (ctx.home / "Screen Studio Projects").exists()
    found["playwright"] = (ctx.home / "Library/Caches/ms-playwright").exists()
    found["icloud"] = (ctx.home / "Library/Mobile Documents/com~apple~CloudDocs").exists()
    return found


# ---------------------------------------------------------------------------
# Items
# ---------------------------------------------------------------------------
# tier: auto (safe on the schedule), ask (needs a yes), info (listed only)

CATEGORIES = [
    ("memory", "Leftover tool servers and old dev servers", "memory"),
    ("caches", "Developer caches", "quick"),
    ("threads", "Codex chats not used for a while (archived, not deleted)", "quick"),
    ("agent-logs", "Logs of automatic agent runs", "quick"),
    ("worktrees", "Old worktrees", "standard"),
    ("branches", "Merged and old branches", "standard"),
    ("rebuildable", "Rebuildable folders in quiet projects", "standard"),
    ("explainers", "Old explainer pages and visualizations", "standard"),
    ("screenshots", "Old screenshots and debugging captures", "standard"),
    ("conversations", "Old Codex and Claude conversations", "deep"),
    ("projects", "Sleeping projects to archive", "deep"),
    ("stashes", "Old stashes", "deep"),
    ("recordings", "Old screen recordings", "deep"),
    ("downloads", "Old items in Downloads", "deep"),
    ("videos", "Video working files", "deep"),
    ("drafts", "Side files of old writing drafts", "deep"),
    ("backups", "Old backup snapshots", "deep"),
    ("unpushed", "Work that exists only on this Mac", "deep"),
]
DEPTHS = ["memory", "quick", "standard", "deep"]
CATEGORY_LABEL = {c: l for c, l, _ in CATEGORIES}
CATEGORY_DEPTH = {c: d for c, _, d in CATEGORIES}


def item(category, tier, action, path, size, why, **meta):
    """size is bytes, or a path (or list of paths) whose size is measured later in parallel."""
    raw = "%s|%s|%s" % (category, action, path)
    if isinstance(size, (str, Path)):
        meta["_size_paths"] = [str(size)]
        size = 0
    elif isinstance(size, list):
        meta["_size_paths"] = [str(x) for x in size]
        size = 0
    return {"id": hashlib.sha1(raw.encode()).hexdigest()[:10], "category": category, "tier": tier,
            "action": action, "path": str(path), "size": int(size or 0), "why": why, "meta": meta}


def fill_sizes(items, workers=8):
    paths = sorted({p for i in items for p in i["meta"].get("_size_paths", [])})
    with ThreadPoolExecutor(max_workers=workers) as pool:
        sizes = dict(zip(paths, pool.map(du_bytes, paths)))
    for i in items:
        sp = i["meta"].pop("_size_paths", None)
        if sp:
            i["size"] = sum(sizes.get(p, 0) for p in sp)


# ---------------------------------------------------------------------------
# Scanners
# ---------------------------------------------------------------------------


def find_repos(ctx):
    roots = [ctx.p(r) for r in ctx.config["project_roots"]]
    roots += [ctx.home / ".codex/worktrees"]
    repos = set()
    for root in roots:
        if not root.is_dir():
            continue
        base_depth = str(root).count(os.sep)
        for d, ds, fs in os.walk(root):
            if ".git" in ds or ".git" in fs:
                common = git(d, "rev-parse", "--path-format=absolute", "--git-common-dir")
                if common:
                    repos.add(str(Path(common).parent))
            ds[:] = [x for x in ds if x not in WALK_SKIP and not x.startswith(".")]
            if d.count(os.sep) - base_depth >= 4:
                ds[:] = []
    return sorted(repos)


def is_ancestor(repo, sha, base):
    r = run(["git", "-C", repo, "merge-base", "--is-ancestor", sha, base], timeout=20)
    return bool(r) and r.returncode == 0


BASE_NAMES = ("main", "master", "staging", "development", "develop")


def refs_text(repo):
    return git(repo, "for-each-ref", "--format=%(refname:short)\t%(objectname)\t%(committerdate:unix)", "refs/heads") or ""


def refs_lines(text):
    return [tuple(l.split("\t")) for l in text.splitlines() if l.count("\t") == 2]


def default_bases(repo):
    refs = set((git(repo, "for-each-ref", "--format=%(refname:short)", "refs/heads", "refs/remotes/origin") or "").split())
    return [prefix + b for b in BASE_NAMES for prefix in ("", "origin/") if prefix + b in refs]


def worktree_list(repo):
    out = git(repo, "worktree", "list", "--porcelain") or ""
    rows, cur = [], {}
    for line in out.splitlines() + [""]:
        if not line:
            if cur:
                rows.append(cur)
            cur = {}
        elif line.startswith("worktree "):
            cur["path"] = line[9:]
        elif line.startswith("branch refs/heads/"):
            cur["branch"] = line[18:]
        elif line.startswith("locked"):
            cur["locked"] = True
        elif line.startswith("prunable"):
            cur["prunable"] = True
        elif line == "bare":
            cur["bare"] = True
    return rows


def pr_heads(repo, remote):
    """Branch tips GitHub keeps under a pull request, merged or closed: {sha: (number, state)}.

    A squash merge or a closed pull request leaves the branch unreachable from main, but
    GitHub still holds its commits under the pull request, so the branch is not local-only.
    """
    fake = os.environ.get("MAC_CLEAN_UP_PR_JSON")
    if fake:
        rows = json.loads(Path(fake).read_text()).get(repo, [])
    else:
        if "github.com" not in remote or not shutil.which("gh"):
            return {}
        r = run(["gh", "pr", "list", "--state", "all", "--limit", "1000", "--json", "number,headRefOid,state"], cwd=repo, timeout=60)
        if not r or r.returncode != 0:
            return {}
        try:
            rows = json.loads(r.stdout or "[]")
        except ValueError:
            return {}
    return {x["headRefOid"]: (x.get("number"), (x.get("state") or "").lower()) for x in rows
            if x.get("headRefOid") and (x.get("state") or "").upper() in ("MERGED", "CLOSED")}


def path_in_use(path, cwds):
    # A path reached through a shortcut (symlink) must match a session open at its real location, and the reverse.
    prefixes = {str(path).rstrip("/") + "/", os.path.realpath(str(path)).rstrip("/") + "/"}
    return any((c + "/").startswith(p) or (os.path.realpath(c) + "/").startswith(p) for c in cwds for p in prefixes)


def scan_repos(ctx, cwds, deep, used_paths=None):
    repos = find_repos(ctx)
    used_paths = referenced_paths(ctx) if used_paths is None else used_paths
    with ThreadPoolExecutor(max_workers=8) as pool:
        results = list(pool.map(lambda r: scan_one_repo(ctx, r, cwds, deep, repos, used_paths), repos))
    items = [i for its, _ in results for i in its]
    return items, [info for _, info in results]


def scan_one_repo(ctx, repo, cwds, deep, all_repos=(), used_paths=()):
    items = []
    L = ctx.limits
    nested = [r for r in all_repos if r != repo and r.startswith(repo + os.sep)]
    if True:
        rp = Path(repo)
        last = int(git(repo, "log", "-1", "--all", "--format=%ct") or 0)
        try:
            last = max(last, int(os.stat(rp / ".git/index").st_mtime))
        except OSError:
            pass
        if not last:
            last = int(newest_mtime(repo, limit=5000))
        idle = ctx.days_ago(last) if last else 0
        remote = git(repo, "remote", "get-url", "origin") or ""
        bases = default_bases(repo)
        wts = worktree_list(repo)
        checked = {w.get("branch") for w in wts if w.get("branch")}
        info = {"path": repo, "idle_days": round(idle, 1), "remote": remote}

        # worktree entries whose folder is gone
        if any(w.get("prunable") for w in wts[1:]):
            n = sum(1 for w in wts[1:] if w.get("prunable"))
            items.append(item("worktrees", "auto", "run_command", "%s#prune" % repo, 0,
                              "%d worktree entries point at folders that no longer exist. Git forgets them; no files change." % n,
                              repo=repo, command=["git", "-C", repo, "worktree", "prune"]))

        # worktrees (skip the main one)
        for w in wts[1:]:
            wp = w.get("path", "")
            if not wp or not os.path.isdir(wp):
                continue
            wt_last = max(int(git(wp, "log", "-1", "--format=%ct") or 0), int(newest_mtime(os.path.join(git(wp, "rev-parse", "--absolute-git-dir") or wp, "index"))))
            wt_idle = ctx.days_ago(wt_last) if wt_last else 9999
            if wt_idle < L["worktree_idle_days"]:
                continue
            dirty = len((git(wp, "status", "--porcelain") or "").splitlines())
            if path_in_use(wp, cwds) or w.get("locked"):
                items.append(item("worktrees", "info", "none", wp, 0, "A session or lock is using this worktree, so it stays.", repo=repo))
                continue
            size = wp
            if dirty:
                items.append(item("worktrees", "ask", "stash_and_remove_worktree", wp, size,
                                  "Idle %d days with %d unsaved changes. The changes would be stashed in the project first." % (wt_idle, dirty),
                                  repo=repo, branch=w.get("branch", "")))
            else:
                items.append(item("worktrees", "auto", "remove_worktree", wp, size,
                                  "Idle %d days with no unsaved changes. Its branch stays." % wt_idle, repo=repo, branch=w.get("branch", "")))

        # branches
        refs = git(repo, "for-each-ref", "--format=%(refname:short)\t%(objectname)\t%(committerdate:unix)", "refs/heads") or ""
        merged_into = {}
        for b in bases:
            for name in (git(repo, "for-each-ref", "--merged", b, "--format=%(refname:short)", "refs/heads") or "").split():
                merged_into.setdefault(name, b)
        has_remotes = bool(git(repo, "for-each-ref", "--count=1", "--format=x", "refs/remotes"))
        local_only = None
        unmerged = [l for l in refs_lines(refs_text(repo)) if l[0] not in merged_into and l[0] not in checked and l[0] not in BASE_NAMES]
        if has_remotes and unmerged:
            # Remote-tracking refs can be stale; trust them only after a successful fetch.
            fetched = run(["git", "-C", repo, "fetch", "--all", "--prune", "--quiet"], timeout=90)
            if fetched and fetched.returncode == 0:
                local_only = set((git(repo, "log", "--branches", "--not", "--remotes", "--format=%H", timeout=120) or "").split())
        prs = pr_heads(repo, remote) if unmerged else {}
        for line in refs.splitlines():
            try:
                br, sha, ts = line.split("\t")
            except ValueError:
                continue
            if br in checked or br in ("main", "master", "staging", "development", "develop"):
                continue
            merged = merged_into.get(br)
            if merged:
                items.append(item("branches", "auto", "delete_branch", "%s#%s" % (repo, br), 0, "Already merged into %s." % merged, repo=repo, branch=br, sha=sha))
                continue
            if local_only is not None and sha not in local_only:
                items.append(item("branches", "auto", "delete_branch", "%s#%s" % (repo, br), 0,
                                  "Not merged, but its remote has every commit (checked after a fetch).", repo=repo, branch=br, sha=sha))
                continue
            if sha in prs:
                number, state = prs[sha]
                items.append(item("branches", "auto", "delete_branch", "%s#%s" % (repo, br), 0,
                                  "Identical to pull request #%s on GitHub (%s), which keeps these commits." % (number, state),
                                  repo=repo, branch=br, sha=sha))
                continue
            age = ctx.days_ago(int(ts or 0))
            unique = git(repo, "rev-list", "--count", sha, "--not", *(bases + ["--remotes"])) or "?"
            if age >= L["branch_local_only_days"]:
                items.append(item("branches", "ask", "delete_branch", "%s#%s" % (repo, br), 0,
                                  "%s commits exist only on this Mac, last touched %d days ago. A bundle copy is saved before it goes." % (unique, age),
                                  repo=repo, branch=br, sha=sha, local_only=True))
            elif deep:
                items.append(item("unpushed", "info", "none", "%s#%s" % (repo, br), 0,
                                  "%s commits exist only on this Mac. Push them to keep a copy." % unique, repo=repo, branch=br))

        # stashes
        for line in (git(repo, "stash", "list", "--format=%gd\t%ct\t%H\t%gs") or "").splitlines():
            try:
                ref, ts, sha, msg = line.split("\t", 3)
            except ValueError:
                continue
            if ctx.days_ago(int(ts)) >= L["stash_days"]:
                items.append(item("stashes", "ask", "drop_stash", "%s#%s" % (repo, sha), 0,
                                  "Stash from %d days ago: %s" % (ctx.days_ago(int(ts)), msg[:80]), repo=repo, sha=sha, message=msg))

        # rebuildable folders in quiet projects, archive for sleeping projects
        if L["quiet_project_days"] <= idle < L["sleeping_project_days"] or (idle >= L["sleeping_project_days"]):
            for d, ds, fs in os.walk(repo):
                rel_depth = d[len(repo):].count(os.sep)
                for name in list(ds):
                    if name in REGENERABLE:
                        markers = REGENERABLE[name]
                        if not markers or any(os.path.exists(os.path.join(d, m)) for m in markers):
                            full = os.path.join(d, name)
                            if is_referenced(d, used_paths):
                                items.append(item("rebuildable", "info", "none", full, 0,
                                                  "A tool server, startup job or running process uses this project, so its packages stay.", repo=repo))
                            elif not path_in_use(full, cwds):
                                items.append(item("rebuildable", "auto", "delete_path", full, full,
                                                  "Project idle %d days. One install command rebuilds this." % idle, repo=repo))
                ds[:] = [x for x in ds if x not in WALK_SKIP and x not in REGENERABLE and not x.startswith(".")
                         and os.path.join(d, x) not in nested]
                if rel_depth >= 3:
                    ds[:] = []
        if idle >= L["sleeping_project_days"] and (nested or is_referenced(repo, used_paths)):
            items.append(item("projects", "info", "none", repo, 0,
                              "Untouched for %d days, but %s, so it is not offered for archiving." % (
                                  idle, "another project lives inside it" if nested else "a tool server or startup job uses it")))
        elif idle >= L["sleeping_project_days"] and not path_in_use(repo, cwds) and not wts[1:]:
            items.append(item("projects", "ask", "archive_project", repo, repo,
                              "Untouched for %d days. It would go to GitHub and the cloud folder, then leave this Mac." % idle,
                              remote=remote))
    return items, info


def scan_explainers(ctx, cwds):
    L, items, cands = ctx.limits, [], []
    diag = ctx.home / ".agent/diagrams"
    if diag.is_dir():
        cands += [("page", p) for p in diag.glob("*.html")]
    viz = ctx.home / ".codex/visualizations"
    if viz.is_dir():
        cands += [("folder", p) for p in viz.glob("*/*/*/*") if p.is_dir()]
    for root in ctx.config["project_roots"]:
        r = ctx.p(root)
        if not r.is_dir():
            continue
        for d, ds, fs in os.walk(r):
            ds[:] = [x for x in ds if x not in WALK_SKIP and not x.startswith(".")]
            for f in fs:
                if f.lower().endswith(".html") and EXPLAINER_NAME.search(f):
                    full = os.path.join(d, f)
                    if not APP_DIRS.search(full):
                        cands.append(("page", Path(full)))
    protected = ctx.protected()
    htmls = {}
    for kind, p in cands:
        if any(str(p).startswith(str(x)) for x in protected):
            continue
        # A page inside a backup, preservation or log folder is part of that copy; its age says nothing.
        rel_parts = Path(str(p)).relative_to(ctx.home).parts[:-1] if str(p).startswith(str(ctx.home) + os.sep) else ()
        if any(PRESERVING_DIR.search(part) for part in rel_parts):
            continue
        if kind == "folder":
            pages = [str(x) for x in p.rglob("*.html") if "node_modules" not in x.parts][:50]
            htmls[str(p)] = pages
        else:
            htmls[str(p)] = [str(p)]
    opened = last_opened(sorted({h for v in htmls.values() for h in v}))
    for kind, p in cands:
        key = str(p)
        if key not in htmls:
            continue
        mtime = newest_mtime(key)
        uses = [opened.get(h) for h in htmls[key] if opened.get(h)]
        last = max([mtime] + uses)
        if ctx.days_ago(last) < L["explainer_unopened_days"] or path_in_use(key, cwds):
            continue
        if kind == "page" and git(p.parent, "ls-files", "--error-unmatch", p.name) is not None:
            continue
        docs = []
        if kind == "folder":
            for d, ds, fs in os.walk(key):
                ds[:] = [x for x in ds if x not in WALK_SKIP]
                docs += [f for f in fs if f.lower().endswith(DOC_EXTENSIONS)]
        if docs:
            items.append(item("explainers", "ask", "delete_path", key, key,
                              "Not opened for %d days, but it holds %d documents (%s). Keep anything you need first." % (
                                  ctx.days_ago(last), len(docs), ", ".join(sorted(set(docs))[:3]))))
        else:
            items.append(item("explainers", "auto", "delete_path", key, key,
                              "Not opened or changed for %d days." % ctx.days_ago(last)))
    return items


def scan_screens(ctx):
    L, items = ctx.limits, []
    for folder in ("Desktop", "Downloads"):
        d = ctx.home / folder
        if not d.is_dir():
            continue
        for f in ls(d):
            if f.is_file() and SCREENSHOT_NAME.search(f.name):
                age = ctx.days_ago(f.stat().st_mtime)
                if age >= L["desktop_screenshot_days"]:
                    items.append(item("screenshots", "auto", "trash_path", f, f.stat().st_size, "Screenshot from %d days ago." % age))
    for root in ctx.config["project_roots"] + [".codex/worktrees"]:
        r = ctx.p(root)
        if not r.is_dir():
            continue
        for d, ds, fs in os.walk(r):
            for name in list(ds):
                full = os.path.join(d, name)
                if name in DEBUG_CAPTURE_DIRS or full.endswith("/outputs/screenshots"):
                    age = ctx.days_ago(newest_mtime(full))
                    tracked = git(d, "ls-files", name)
                    if age >= L["debug_capture_days"] and not tracked:
                        items.append(item("screenshots", "auto", "delete_path", full, full, "Debugging captures, last written %d days ago." % age))
            ds[:] = [x for x in ds if x not in WALK_SKIP and x not in DEBUG_CAPTURE_DIRS and not x.startswith(".")]
    rec = ctx.home / "Screen Studio Projects"
    if rec.is_dir():
        for p in ls(rec):
            age = ctx.days_ago(newest_mtime(p))
            if age >= L["screen_recording_days"]:
                items.append(item("recordings", "ask", "delete_path", p, p, "Screen recording project from %d days ago." % age))
    return items


def scan_personal_files(ctx, deep):
    if not deep:
        return []
    L, items = ctx.limits, []
    dl = ctx.home / "Downloads"
    if dl.is_dir():
        for p in ls(dl):
            if p.name.startswith(".") or SCREENSHOT_NAME.search(p.name):
                continue
            age = ctx.days_ago(newest_mtime(p))
            if age >= L["downloads_days"]:
                items.append(item("downloads", "ask", "trash_path", p, p, "In Downloads, untouched for %d days." % age))
    movies = ctx.home / "Movies"
    if movies.is_dir():
        for d, ds, fs in os.walk(movies):
            for name in list(ds) + fs:
                full = os.path.join(d, name)
                if any(pat in full for pat in ctx.config["video_work_patterns"]):
                    age = ctx.days_ago(newest_mtime(full))
                    if age >= L["video_work_days"]:
                        items.append(item("videos", "ask", "delete_path", full, full, "Video working file, untouched for %d days. Final renders are not listed." % age))
                    if name in ds:
                        ds.remove(name)
            ds[:] = [x for x in ds if not x.startswith(".")]
    for root in ctx.config["drafts_roots"]:
        r = ctx.p(root)
        if not r.is_dir():
            continue
        for p in ls(r):
            if not p.is_dir():
                continue
            age = ctx.days_ago(newest_mtime(p))
            side = [x for x in p.rglob("*") if x.is_file() and x.suffix.lower() in (".png", ".jpg", ".jpeg", ".ttf", ".otf", ".woff", ".woff2", ".html", ".mp4", ".gif")]
            if age >= L["draft_days"] and side:
                items.append(item("drafts", "ask", "delete_files", p, sum(x.stat().st_size for x in side),
                                  "Draft from %d days ago. Removes %d side files and keeps the text. Approve only if already published." % (age, len(side)),
                                  files=[str(x) for x in side]))
    for root in ctx.config["project_roots"]:
        r = ctx.p(root)
        if not r.is_dir():
            continue
        for p in ls(r):
            if p.is_dir() and any(m in p.name for m in ctx.config["backup_markers"]):
                for snap in [p] + [x for x in ls(p) if x.is_dir()]:
                    age = ctx.days_ago(newest_mtime(snap, limit=2000))
                    if snap != p and age >= L["backup_snapshot_days"]:
                        items.append(item("backups", "ask", "delete_path", snap, snap, "Backup snapshot from %d days ago." % age))
    return items


def scan_conversations(ctx, tools):
    L, items = ctx.limits, []
    sources = []
    if tools.get("codex"):
        sources += [("codex", ctx.home / ".codex/sessions", L["codex_conversation_days"]),
                    ("codex-archived", ctx.home / ".codex/archived_sessions", L["codex_conversation_days"])]
    if tools.get("claude"):
        sources.append(("claude", ctx.home / ".claude/projects", L["other_conversation_days"]))
    if tools.get("cursor"):
        sources.append(("cursor", ctx.home / ".cursor/projects", L["other_conversation_days"]))
    if tools.get("hermes"):
        sources.append(("hermes", ctx.home / ".hermes/sessions", L["other_conversation_days"]))
    cloud = ctx.cloud()
    for name, root, days in sources:
        if not root.is_dir():
            continue
        files, total = [], 0
        for p in root.rglob("*.jsonl"):
            try:
                st = p.stat()
            except OSError:
                continue
            if ctx.days_ago(st.st_mtime) >= days:
                files.append(str(p))
                total += st.st_size
        mode = ctx.config.get("conversations", "auto")
        if files and mode != "off":
            tier = "auto" if (cloud and mode == "auto") else "ask"
            why = "%d conversations older than %d days. They are compressed into the cloud folder, then removed here." % (len(files), days)
            if not cloud:
                why += " No cloud folder was found, so this needs your yes."
            items.append(item("conversations", tier, "archive_conversations", root, total, why, source=name, files=files))
    return items


def cache_items(ctx, tools):
    items = []
    h = ctx.home

    def cmd(tool, label, command, size_paths, prunes=False):
        if prunes:
            # Only unused entries go, so the whole folder size would overstate what is freed.
            items.append(item("caches", "auto", "run_command", label, 0,
                              "%s removes the entries no project uses. The space freed is not known in advance." % tool, command=command))
            return
        size = [str(h / p) for p in size_paths if (h / p).exists()]
        items.append(item("caches", "auto", "run_command", label, size, "Cleared by %s's own cleanup command." % tool, command=command))

    if tools.get("brew"):
        cmd("Homebrew", "Homebrew downloads and old versions", ["brew", "cleanup", "--prune=all", "-q"], [], prunes=True)
    if tools.get("npm"):
        cmd("npm", "npm cache", ["npm", "cache", "clean", "--force"], [".npm/_cacache"])
    if tools.get("pnpm"):
        cmd("pnpm", "pnpm store (unused packages)", ["pnpm", "store", "prune"], [], prunes=True)
    if tools.get("yarn"):
        cmd("yarn", "yarn cache", ["yarn", "cache", "clean"], ["Library/Caches/Yarn"])
    if tools.get("bun"):
        # -g: the job runs from the home folder, where bun would otherwise ask for a project
        cmd("bun", "bun cache", ["bun", "pm", "cache", "rm", "-g"], [".bun/install/cache"])
    if tools.get("uv"):
        cmd("uv", "uv cache (unused entries)", ["uv", "cache", "prune"], [], prunes=True)
    if tools.get("pip3"):
        cmd("pip", "pip cache", ["pip3", "cache", "purge"], ["Library/Caches/pip"])
    if tools.get("go"):
        cmd("Go", "Go build cache", ["go", "clean", "-cache"], ["Library/Caches/go-build"])
    if tools.get("pod"):
        cmd("CocoaPods", "CocoaPods cache", ["pod", "cache", "clean", "--all"], ["Library/Caches/CocoaPods"])
    if tools.get("xcrun"):
        cmd("Xcode", "Simulators that no longer have a runtime", ["xcrun", "simctl", "delete", "unavailable"], [])
    dd = h / "Library/Developer/Xcode/DerivedData"
    if dd.is_dir():
        for p in ls(dd):
            items.append(item("caches", "auto", "delete_path", p, p, "Xcode build output. Xcode rebuilds it."))
    ds = h / "Library/Developer/Xcode/iOS DeviceSupport"
    if ds.is_dir():
        versions = sorted(ls(ds), key=lambda x: x.stat().st_mtime)
        for p in versions[:-1]:
            items.append(item("caches", "auto", "delete_path", p, p, "Older iPhone support files. Xcode recreates them when that phone connects."))
    pw = h / "Library/Caches/ms-playwright"
    if pw.is_dir():
        groups = {}
        for p in ls(pw):
            groups.setdefault(re.sub(r"[-_]\d+$", "", p.name), []).append(p)
        for ps in groups.values():
            for p in sorted(ps, key=lambda x: x.name)[:-1]:
                items.append(item("caches", "auto", "delete_path", p, p, "Older Playwright browser. The newest one stays."))
    # ~/.codex/.tmp/marketplaces looks temporary but is the live root of each Codex plugin
    # marketplace; removing it breaks `codex plugin list` until a marketplace upgrade.
    logs = h / "Library/Caches/claude-cli-nodejs"
    if logs.is_dir():
        for p in ls(logs):
            if ctx.days_ago(newest_mtime(p)) >= ctx.limits["claude_cli_log_days"]:
                items.append(item("caches", "auto", "delete_path", p, p, "Old Claude Code tool-server logs."))
    if tools.get("docker") and docker_running():
        items.append(item("caches", "auto", "run_command", "Docker untagged images", 0,
                          "Images no tag points to. Docker rebuilds or downloads them when needed.",
                          command=["docker", "image", "prune", "-f"]))
        items.append(item("caches", "auto", "run_command", "Docker build cache", 0,
                          "Build steps Docker reruns on the next build.", command=["docker", "builder", "prune", "-f"]))
    if tools.get("docker"):
        items.append(item("caches", "ask", "run_command", "Docker unused images and containers", 0,
                          "Removes stopped containers and unused images. Running containers are untouched.",
                          command=["docker", "system", "prune", "-f"]))
    return items


def docker_running():
    if os.environ.get("MAC_CLEAN_UP_TOOLS") is not None:
        return "docker" in os.environ.get("MAC_CLEAN_UP_DOCKER_UP", "")
    r = run(["docker", "info", "--format", "{{.ServerVersion}}"], timeout=15)
    return bool(r) and r.returncode == 0


def scan_codex_threads(ctx, tools):
    """Codex chats with no activity for a while, archived through Codex's own command.

    Archiving hides a chat from the sidebar; Settings > Archived chats brings it back.
    Chats that a Codex automation runs in are left alone, because archiving one removes
    its scheduled task.
    """
    if not tools.get("codex"):
        return []
    L, items = ctx.limits, []
    sessions = ctx.home / ".codex/sessions"
    if not sessions.is_dir():
        return []
    newest = {}
    for p in sessions.rglob("rollout-*"):
        m = UUID.search(p.name)
        if not m:
            continue
        try:
            newest[m.group(1)] = max(newest.get(m.group(1), 0), p.stat().st_mtime)
        except OSError:
            continue
    automation = set()
    for f in (ctx.home / ".codex/automations").glob("*/automation.toml"):
        try:
            automation.update(UUID.findall(f.read_text(errors="ignore")))
        except OSError:
            pass
    names = {}
    idx = ctx.home / ".codex/session_index.jsonl"
    if idx.exists():
        for line in idx.read_text(errors="ignore").splitlines():
            try:
                row = json.loads(line)
                names[row["id"]] = row.get("thread_name") or ""
                updated = dt.datetime.strptime(row.get("updated_at", "")[:19], "%Y-%m-%dT%H:%M:%S")
                ts = updated.replace(tzinfo=dt.timezone.utc).timestamp()
                if row["id"] in newest:
                    newest[row["id"]] = max(newest[row["id"]], ts)
            except (ValueError, KeyError):
                continue
    # Only chats in Codex's chat list: older files from before that list cannot be archived
    # by codex and do not show in the sidebar anyway. A cap keeps the first runs short.
    for tid, ts in sorted(newest.items(), key=lambda x: -x[1]):
        idle = ctx.days_ago(ts)
        if idle < L["codex_thread_idle_days"] or tid in automation or tid not in names:
            continue
        label = names.get(tid) or tid
        items.append(item("threads", "auto", "run_command", "codex chat %s" % tid, 0,
                          "Codex chat \"%s\" not used for %d days. Settings > Archived chats in Codex brings it back." % (label[:60], idle),
                          command=["codex", "archive", tid], expect="Archived session", restore="codex unarchive %s" % tid))
        if len(items) >= L.get("codex_threads_per_run", 300):
            break
    return items


def scan_agent_logs(ctx):
    """Transcripts that a plugin writes for its own short automatic runs, not conversations."""
    L, items = ctx.limits, []
    root = ctx.home / ".claude/projects"
    if not root.is_dir():
        return []
    for d in ls(root):
        if not d.is_dir() or not any(m in d.name for m in ctx.config.get("agent_log_projects", [])):
            continue
        old = [f for f in d.glob("*.jsonl") if ctx.days_ago(f.stat().st_mtime) >= L["agent_log_days"]]
        if old:
            items.append(item("agent-logs", "auto", "delete_files", d, sum(f.stat().st_size for f in old),
                              "%d logs of automatic runs older than %d days." % (len(old), L["agent_log_days"]),
                              files=[str(f) for f in old]))
    return items


def memory_items(ctx):
    L, items = ctx.limits, []
    rows = process_table()
    managed = launchd_pids()
    for r in rows:
        cmd = r["command"]
        orphan = r["ppid"] == 1 and r["pid"] not in managed
        # The start time and command identify the process when the plan is applied; macOS reuses pids.
        ident = {"pid": r["pid"], "command": cmd, "started_at": round(ctx.now - r["seconds"])}
        if orphan and any(m in cmd for m in MCP_MARKERS) and "/Applications/" not in cmd:
            items.append(item("memory", "auto", "kill_process", "pid %d" % r["pid"], r["rss"],
                              "Tool server left running after its session ended (%s)." % short_cmd(cmd), **ident))
        elif DEV_SERVER.search(cmd) and r["seconds"] >= L["dev_server_hours"] * 3600:
            tier = "auto" if orphan else "ask"
            items.append(item("memory", tier, "kill_process", "pid %d" % r["pid"], r["rss"],
                              "Dev server running for %d hours%s." % (r["seconds"] // 3600, ", with no app or session attached" if orphan else ""),
                              **ident))
        elif orphan and "agent-browser" in cmd:
            items.append(item("memory", "auto", "kill_process", "pid %d" % r["pid"], r["rss"],
                              "Browser helper left running after its session ended.", **ident))
    return items


OWNER_APPS = (("/Applications/Claude.app/Contents/MacOS/Claude", "Claude app"),
              ("/Applications/ChatGPT.app/", "Codex app"),
              ("/Applications/Cursor.app/", "Cursor"))


def is_claude_session(cmd):
    return "claude-code/" in cmd and "/MacOS/claude " in cmd + " " and "disclaimer" not in cmd


def server_name(cmd):
    """A readable name for a tool server process: the package, the remote host, or the script."""
    m = re.search(r"npm exec (?:-y )?(\S+)", cmd)
    if m:
        return re.sub(r"(?<=.)@[^/@]*$", "", m.group(1))
    m = re.search(r"mcp-remote\S* (https?://[^/ ]+)", cmd)
    if m:
        return "mcp-remote " + m.group(1).split("//", 1)[1]
    m = re.search(r"/_npx/[^/]+/node_modules/\.bin/(\S+)", cmd)
    if m:
        return m.group(1)
    return short_cmd(cmd) or "%s (inline script)" % Path(cmd.split()[0]).name


def tool_servers(rows):
    """Running tool servers grouped by the app or session that owns them: copies and memory.

    Each conversation starts its own copy of every local tool server, so the cost grows with
    the number of open conversations, not with leftovers alone.
    """
    by_pid = {r["pid"]: r for r in rows}

    def owner(pid):
        seen = set()
        while pid in by_pid and pid not in seen and pid > 1:
            seen.add(pid)
            c = by_pid[pid]["command"]
            if is_claude_session(c):
                return "Claude Code sessions"
            for marker, label in OWNER_APPS:
                if c.startswith(marker):
                    return label
            pid = by_pid[pid]["ppid"]
        return ""

    groups = {}
    for r in rows:
        c = r["command"]
        if is_claude_session(c) or (c.startswith("/Applications/") and "cua_node" not in c):
            continue
        if not any(m in c for m in MCP_MARKERS + ("mcp-remote", "qmd mcp", "npm exec")):
            continue
        app = owner(r["ppid"])
        if not app:
            continue
        name = server_name(c)
        g = groups.setdefault((app, name), {"app": app, "server": name, "copies": 0, "bytes": 0})
        g["copies"] += 1
        g["bytes"] += r["rss"]
    out = sorted(groups.values(), key=lambda g: -g["bytes"])
    for g in out:
        g["memory"] = human(g["bytes"])
    return out


def short_cmd(cmd):
    parts = cmd.split()
    for p in parts[1:]:
        if "/" in p or p.endswith((".js", ".mjs", ".py")):
            return Path(p).name
    return Path(parts[0]).name if parts else cmd


def health(ctx):
    out = {"free_bytes": shutil.disk_usage(str(ctx.home)).free}
    r = run(["sysctl", "-n", "vm.swapusage"], timeout=10)
    m = re.search(r"used = ([\d.]+)M", r.stdout) if r else None
    out["swap_used_gb"] = round(float(m.group(1)) / 1024, 1) if m else None
    apps = []
    rows = process_table()
    for row in rows:
        for marker, label in AGENT_APPS.items():
            if row["command"].startswith("/Applications/%s.app/Contents/MacOS/" % marker) and row["ppid"] == 1:
                apps.append({"app": label, "days_open": round(row["seconds"] / DAY, 1)})
    out["agent_apps"] = apps
    servers = tool_servers(rows)
    out["tool_servers"] = servers[:15]
    out["tool_servers_bytes"] = sum(g["bytes"] for g in servers)
    long_open = [r for r in rows if is_claude_session(r["command"])
                 and r["seconds"] >= ctx.limits["claude_session_warning_hours"] * 3600]
    out["claude_sessions_open_long"] = len(long_open)
    vm = [r for r in rows if "com.apple.Virtualization.VirtualMachine" in r["command"]]
    docker = any("/Applications/Docker.app/" in r["command"] for r in rows)
    out["docker_hours"] = round(max(r["seconds"] for r in vm) / 3600, 1) if vm and docker else 0
    out["idle_teammates"] = idle_teammates(ctx)
    return out


def idle_teammates(ctx):
    """Agent-team members marked idle in teams changed during the last two days."""
    total = 0
    for f in (ctx.home / ".claude/teams").glob("*/config.json"):
        try:
            if ctx.days_ago(f.stat().st_mtime) > 2:
                continue
            members = json.loads(f.read_text()).get("members", [])
        except (OSError, ValueError):
            continue
        total += sum(1 for m in members if isinstance(m, dict) and m.get("isActive") is False)
    return total


def warnings(ctx, h):
    """One line per memory problem worth a notification. Nothing here is closed automatically."""
    L, out = ctx.limits, []
    if h.get("swap_used_gb") and h["swap_used_gb"] >= L["swap_warning_gb"]:
        out.append("Swap is at %s GB" % h["swap_used_gb"])
    for a in h.get("agent_apps", []):
        if a["days_open"] >= L["agent_app_warning_days"]:
            out.append("%s open %s days" % (a["app"], a["days_open"]))
    if h.get("claude_sessions_open_long", 0) >= 3:
        out.append("%d Claude Code sessions open over %d hours" % (h["claude_sessions_open_long"], L["claude_session_warning_hours"]))
    if h.get("docker_hours", 0) >= L["docker_warning_hours"]:
        out.append("Docker running %d hours" % h["docker_hours"])
    if h.get("tool_servers_bytes", 0) >= L["tool_server_warning_gb"] * 1024 ** 3:
        out.append("tool servers hold %s" % human(h["tool_servers_bytes"]))
    if h.get("idle_teammates", 0):
        out.append("%d idle agent-team teammates" % h["idle_teammates"])
    return out


def prerequisites(ctx, tools):
    out = []
    if not tools.get("gh"):
        out.append({"need": "GitHub CLI (gh) installed and signed in", "blocks": "archiving projects to GitHub"})
    else:
        r = run(["gh", "auth", "status"], timeout=20)
        if not r or r.returncode != 0:
            out.append({"need": "GitHub CLI signed in (gh auth login)", "blocks": "archiving projects to GitHub"})
    if not ctx.cloud():
        out.append({"need": "a cloud folder (iCloud Drive is the default)", "blocks": "archiving projects and old conversations"})
    if not ctx.config["github"].get("personal_account"):
        out.append({"need": "the GitHub account for archived projects (asked during setup)", "blocks": "archiving projects to GitHub"})
    return out


# ---------------------------------------------------------------------------
# scan / options / plan
# ---------------------------------------------------------------------------


def do_scan(ctx, depth="deep"):
    started = time.time()
    deep = depth == "deep"
    tools = tools_present(ctx)
    cwds = process_cwds()
    UNREADABLE.clear()

    def safe(fn, *args):
        # One unreadable folder must not stop the rest of the scan.
        try:
            return fn(*args)
        except OSError as exc:
            UNREADABLE.add("%s (%s)" % (getattr(exc, "filename", "") or fn.__name__, exc.strerror or exc))
            return [] if fn is not scan_repos else ([], [])
    items = safe(memory_items, ctx)
    if depth != "memory":
        items += safe(cache_items, ctx, tools) + safe(scan_codex_threads, ctx, tools) + safe(scan_agent_logs, ctx)
    if depth in ("standard", "deep"):
        repo_items, repos = safe(scan_repos, ctx, cwds, deep, referenced_paths(ctx))
        items += repo_items + safe(scan_explainers, ctx, cwds) + safe(scan_screens, ctx)
    else:
        repos = []
    if deep:
        items += safe(scan_conversations, ctx, tools) + safe(scan_personal_files, ctx, deep)
    items = [i for i in items if not is_protected(ctx, i)]
    fill_sizes(items)
    seen, unique = set(), []
    for i in items:
        if i["id"] not in seen:
            seen.add(i["id"])
            unique.append(i)
    result = {"version": VERSION, "home": str(ctx.home), "scanned_at": ctx.now, "depth": depth,
              "seconds": round(time.time() - started, 1), "tools": tools, "health": health(ctx),
              "prerequisites": prerequisites(ctx, tools), "repos": len(repos), "unreadable": sorted(UNREADABLE), "items": unique}
    ctx.state.mkdir(parents=True, exist_ok=True)
    (ctx.state / "scan.json").write_text(json.dumps(result, indent=1))
    return result


def is_protected(ctx, it):
    if it["action"] in ("run_command", "kill_process"):
        return False
    p = it["path"].split("#", 1)[0]
    try:
        rp = Path(p).resolve()
    except OSError:
        return True
    return any(str(rp) == str(x) or str(rp).startswith(str(x) + os.sep) for x in ctx.protected())


SECONDS_PER_GB = {"delete_path": 20, "trash_path": 5, "remove_worktree": 20, "stash_and_remove_worktree": 25,
                  "archive_project": 120, "archive_conversations": 25, "delete_files": 10}
FIXED_SECONDS = {"run_command": 8, "kill_process": 1, "delete_branch": 1, "drop_stash": 1, "archive_project": 45,
                 "delete_path": 1, "trash_path": 1, "remove_worktree": 3, "stash_and_remove_worktree": 5,
                 "archive_conversations": 10, "delete_files": 2}


def estimate_seconds(items):
    s = 0
    for i in items:
        s += FIXED_SECONDS.get(i["action"], 1) + SECONDS_PER_GB.get(i["action"], 0) * i["size"] / 1e9
    return int(s)


def fmt_minutes(s):
    if s < 90:
        return "about 1 minute"
    m = s / 60
    if m < 60:
        return "about %d minutes" % round(m)
    return "about %.1f hours" % (m / 60)


def depth_items(items, depth):
    allowed = DEPTHS[:DEPTHS.index(depth) + 1]
    return [i for i in items if CATEGORY_DEPTH[i["category"]] in allowed and i["tier"] != "info"]


def options(scan):
    items, out = scan["items"], []
    labels = {
        "memory": "Free up memory",
        "quick": "Quick tidy",
        "standard": "Standard clean",
        "deep": "Deep clean",
    }
    for d in DEPTHS:
        chosen = depth_items(items, d)
        auto = [i for i in chosen if i["tier"] == "auto"]
        ask = [i for i in chosen if i["tier"] == "ask"]
        mem = sum(i["size"] for i in chosen if i["category"] == "memory")
        disk = sum(i["size"] for i in chosen if i["category"] != "memory")
        out.append({"depth": d, "label": labels[d], "frees_disk": human(disk), "frees_memory": human(mem),
                    "time": fmt_minutes(estimate_seconds(chosen)), "automatic_items": len(auto), "needs_your_yes": len(ask)})
    cats = []
    for c, label, d in CATEGORIES:
        ci = [i for i in items if i["category"] == c and i["tier"] != "info"]
        if ci:
            cats.append({"category": c, "label": label, "depth": d, "items": len(ci), "size": human(sum(i["size"] for i in ci)),
                         "needs_your_yes": sum(1 for i in ci if i["tier"] == "ask")})
    return {"depths": out, "categories": cats, "prerequisites": scan["prerequisites"], "health": scan["health"],
            "unreadable": scan.get("unreadable", []),
            "info": [i for i in items if i["tier"] == "info"][:40]}


def make_plan(ctx, scan, depth, categories=None, scheduled=False):
    chosen = depth_items(scan["items"], depth)
    if categories:
        chosen = [i for i in chosen if i["category"] in categories]
    for i in chosen:
        i["approved"] = i["tier"] == "auto"
    plan = {"version": VERSION, "created_at": ctx.now, "depth": depth, "scheduled": scheduled, "home": str(ctx.home),
            "items": chosen, "estimate": fmt_minutes(estimate_seconds(chosen))}
    pdir = ctx.state / "plans"
    pdir.mkdir(parents=True, exist_ok=True)
    path = pdir / ("plan-%s.json" % dt.datetime.fromtimestamp(ctx.now).strftime("%Y%m%d-%H%M%S"))
    path.write_text(json.dumps(plan, indent=1))
    return path, plan


# ---------------------------------------------------------------------------
# Guard, ledger and actions
# ---------------------------------------------------------------------------


class Refused(Exception):
    pass


def guard(ctx, path):
    rp = Path(path).resolve()
    home = ctx.home
    if not (str(rp).startswith(str(home) + os.sep)) and ctx.extra_root_of(rp) is None:
        raise Refused("outside the home folder and the extra roots: %s" % rp)
    if rp == home or rp.parent == home and rp.name in ("Documents", "Desktop", "Downloads", "Library", "Movies", "Pictures", "Music"):
        raise Refused("refusing to remove a top-level folder: %s" % rp)
    for x in ctx.protected():
        if str(rp) == str(x) or str(rp).startswith(str(x) + os.sep):
            raise Refused("protected: %s" % rp)
    return rp


def ledger(ctx, entry):
    ctx.state.mkdir(parents=True, exist_ok=True)
    entry["at"] = dt.datetime.fromtimestamp(time.time()).isoformat(timespec="seconds")
    with open(ctx.state / "ledger.jsonl", "a") as f:
        f.write(json.dumps(entry) + "\n")


def rm_tree(ctx, path):
    rp = guard(ctx, path)
    if rp.is_dir() and not rp.is_symlink():
        shutil.rmtree(rp)
    elif rp.exists() or rp.is_symlink():
        rp.unlink()


def to_trash(ctx, path):
    rp = guard(ctx, path)
    trash = ctx.home / ".Trash"
    if ctx.extra_root_of(rp) is not None and not str(rp).startswith(str(ctx.home) + os.sep):
        # Use that drive's own Bin, so the move is a rename and not a copy onto the internal disk.
        mount = rp
        while not os.path.ismount(str(mount)) and mount.parent != mount:
            mount = mount.parent
        trash = mount / ".Trashes" / str(os.getuid())
    trash.mkdir(parents=True, exist_ok=True)
    dest = trash / rp.name
    n = 1
    while dest.exists():
        dest = trash / ("%s %d%s" % (rp.stem, n, rp.suffix))
        n += 1
    shutil.move(str(rp), str(dest))
    return dest


def save_ignored_files(ctx, worktree):
    """Pack files git ignores (.env files, outputs), minus rebuildable folders, before a worktree is removed."""
    files = (git(worktree, "ls-files", "--others", "--ignored", "--exclude-standard", "-z", timeout=120) or "").split("\0")
    files = [f for f in files if f and not any(part in REGENERABLE or part in WALK_SKIP for part in Path(f).parts)
             and os.path.isfile(os.path.join(worktree, f))]
    if not files:
        return ""
    dest = ctx.state / "worktree-files" / ("%s-%s.tar.gz" % (slug(Path(worktree).name), dt.date.fromtimestamp(ctx.now).isoformat()))
    dest.parent.mkdir(parents=True, exist_ok=True)
    with tarfile.open(dest, "w:gz") as tar:
        for f in files:
            tar.add(os.path.join(worktree, f), arcname=f)
    with tarfile.open(dest, "r:gz") as tar:
        if len(tar.getnames()) != len(files):
            raise RuntimeError("could not save the ignored files; skipped")
    return str(dest)


def act(ctx, it):
    a, m = it["action"], it.get("meta", {})
    if a == "delete_path":
        rm_tree(ctx, it["path"])
        return {"restore": "Rebuilt by the tool that made it, or not recoverable (throwaway category)."}
    if a == "trash_path":
        dest = to_trash(ctx, it["path"])
        return {"restore": "In the Bin: %s" % dest}
    if a == "delete_files":
        for f in m["files"]:
            rm_tree(ctx, f)
        return {"restore": "Side files only; the text files stay."}
    if a == "run_command":
        if os.environ.get("MAC_CLEAN_UP_TOOLS") is not None and m["command"][0] in ("codex", "docker"):
            return {"restore": m.get("restore") or "Test run: the command was not started."}
        r = run(m["command"], timeout=900)
        # Some commands print an error and still exit 0, so a command can name the text that proves success.
        if not r or r.returncode != 0 or (m.get("expect") and m["expect"] not in (r.stdout or "") + (r.stderr or "")):
            detail = ((r.stderr or r.stdout).strip().splitlines() or [""])[-1][:160] if r else "did not finish in time"
            raise RuntimeError("command failed: %s (%s)" % (" ".join(m["command"]), detail))
        return {"restore": m.get("restore") or "Cache; the tool downloads again when needed."}
    if a == "kill_process":
        # macOS reuses process numbers, so the process must still be the one the scan saw.
        now = {r["pid"]: r for r in process_table()}.get(int(m["pid"]))
        if not now:
            return {"restore": "Already gone."}
        started = round(ctx.now - now["seconds"]) if os.environ.get("MAC_CLEAN_UP_PS_JSON") else round(time.time() - now["seconds"])
        if now["command"] != m.get("command") or abs(started - m.get("started_at", started)) > 5:
            raise RuntimeError("process changed since the scan; skipped")
        if os.environ.get("MAC_CLEAN_UP_PS_JSON"):
            return {"restore": "Test run: the process table is simulated, so nothing was stopped."}
        try:
            os.kill(int(m["pid"]), 15)
        except ProcessLookupError:
            pass
        return {"restore": "Restart the app or session that needs it."}
    if a == "delete_branch":
        repo, br = m["repo"], m["branch"]
        sha = git(repo, "rev-parse", "refs/heads/" + br)
        if not sha:
            return {"restore": "Already gone."}
        if sha != m.get("sha", sha):
            raise RuntimeError("branch moved since the scan; skipped")
        bundle = ""
        if m.get("local_only"):
            dest = ctx.state / "branch-bundles" / ("%s-%s-%s.bundle" % (slug(Path(repo).name), slug(br), sha[:8]))
            dest.parent.mkdir(parents=True, exist_ok=True)
            if git(repo, "bundle", "create", str(dest), "refs/heads/" + br, timeout=300) is None or not dest.exists():
                raise RuntimeError("could not save a bundle copy of the branch; skipped")
            bundle = str(dest)
        if not git(repo, "branch", "-D", br):
            raise RuntimeError("git refused to delete the branch")
        if bundle:
            return {"restore": 'git -C "%s" fetch "%s" %s:%s' % (repo, bundle, br, br), "bundle": bundle}
        return {"restore": 'git -C "%s" branch %s %s' % (repo, br, sha)}
    if a == "drop_stash":
        repo, sha = m["repo"], m["sha"]
        for line in (git(repo, "stash", "list", "--format=%gd\t%H") or "").splitlines():
            ref, h = line.split("\t")
            if h == sha:
                git(repo, "stash", "drop", ref)
                return {"restore": 'git -C "%s" stash store -m restored %s' % (repo, sha)}
        return {"restore": "Already gone."}
    if a == "remove_worktree":
        guard(ctx, it["path"])
        if path_in_use(it["path"], process_cwds()):
            raise RuntimeError("a session started using it; skipped")
        kept = save_ignored_files(ctx, it["path"])
        if not git(m["repo"], "worktree", "remove", it["path"]) and os.path.exists(it["path"]):
            raise RuntimeError("git refused to remove the worktree")
        restore = 'git -C "%s" worktree add "%s" %s' % (m["repo"], it["path"], m.get("branch", ""))
        if kept:
            restore += ' && tar -xzf "%s" -C "%s"' % (kept, it["path"])
        return {"restore": restore, "kept_files": kept}
    if a == "stash_and_remove_worktree":
        guard(ctx, it["path"])
        if path_in_use(it["path"], process_cwds()):
            raise RuntimeError("a session started using it; skipped")
        kept = save_ignored_files(ctx, it["path"])
        msg = "clean-up-mac %s %s" % (dt.date.fromtimestamp(ctx.now).isoformat(), it["path"])
        if git(it["path"], "stash", "push", "-u", "-m", msg) is None:
            raise RuntimeError("could not stash the unsaved changes; skipped")
        sha = git(m["repo"], "rev-parse", "stash@{0}")
        if not git(m["repo"], "worktree", "remove", "--force", it["path"]) and os.path.exists(it["path"]):
            raise RuntimeError("git refused to remove the worktree")
        restore = 'git -C "%s" worktree add "%s" %s && git -C "%s" stash apply %s' % (m["repo"], it["path"], m.get("branch", ""), it["path"], sha)
        if kept:
            restore += ' && tar -xzf "%s" -C "%s"' % (kept, it["path"])
        return {"restore": restore, "kept_files": kept}
    if a == "archive_conversations":
        return archive_conversations(ctx, it)
    if a == "archive_project":
        return archive_project(ctx, it["path"])
    raise RuntimeError("unknown action %s" % a)


def archive_conversations(ctx, it):
    cloud = ctx.cloud()
    if not cloud:
        raise RuntimeError("no cloud folder")
    src_root = Path(it["path"])
    dest_root = cloud / "conversations" / it["meta"]["source"]
    moved = 0
    for f in it["meta"]["files"]:
        src = Path(f)
        if not src.exists():
            continue
        guard(ctx, src)
        dest = dest_root / (str(src.relative_to(src_root)) + ".gz")
        dest.parent.mkdir(parents=True, exist_ok=True)
        with open(src, "rb") as fi, gzip.open(dest, "wb", compresslevel=6) as fo:
            shutil.copyfileobj(fi, fo, 1024 * 1024)
        with gzip.open(dest, "rb") as check:
            n = 0
            while True:
                chunk = check.read(1024 * 1024)
                if not chunk:
                    break
                n += len(chunk)
        if n != src.stat().st_size:
            dest.unlink()
            raise RuntimeError("compressed copy did not match %s" % src)
        src.unlink()
        moved += 1
    evict(dest_root)
    return {"restore": "gunzip the files in %s" % dest_root, "moved": moved}


def evict(path):
    if os.environ.get("MAC_CLEAN_UP_HOME"):
        return
    run(["brctl", "evict", str(path)], timeout=120)


# ---------------------------------------------------------------------------
# Archive and revive
# ---------------------------------------------------------------------------


def install_hint(repo):
    r = Path(repo)
    if (r / "pnpm-lock.yaml").exists():
        return "pnpm install"
    if (r / "bun.lockb").exists() or (r / "bun.lock").exists():
        return "bun install"
    if (r / "yarn.lock").exists():
        return "yarn install"
    if (r / "package.json").exists():
        return "npm install"
    if (r / "uv.lock").exists() or (r / "pyproject.toml").exists():
        return "uv sync"
    if (r / "requirements.txt").exists():
        return "python3 -m venv .venv && .venv/bin/pip install -r requirements.txt"
    if (r / "Podfile").exists():
        return "pod install"
    return ""


def slug(name):
    return re.sub(r"[^A-Za-z0-9._-]+", "-", name).strip("-").lower() or "project"


def archive_project(ctx, repo):
    repo = str(guard(ctx, repo))
    cloud = ctx.cloud()
    if not cloud:
        raise RuntimeError("no cloud folder configured")
    if path_in_use(repo, process_cwds()):
        raise RuntimeError("a session is using this project")
    for d, ds, fs in os.walk(repo):
        if d != repo and (".git" in ds or ".git" in fs):
            raise RuntimeError("another project lives inside it (%s); archive or move that one first" % d)
        ds[:] = [x for x in ds if x not in WALK_SKIP]
    if is_referenced(repo, referenced_paths(ctx)):
        raise RuntimeError("a tool server, startup job or running process uses this project")
    name = slug(Path(repo).name)
    stamp = dt.date.fromtimestamp(ctx.now).isoformat()
    dest = cloud / "projects" / ("%s-%s" % (name, stamp))
    dest.mkdir(parents=True, exist_ok=True)

    # 1. every branch, tag and stash in one bundle
    bundle = dest / "history.bundle"
    if git(repo, "bundle", "create", str(bundle), "--all", timeout=900) is None or not bundle.exists():
        raise RuntimeError("could not create the git bundle")
    if git(repo, "bundle", "verify", str(bundle), timeout=300) is None:
        raise RuntimeError("the git bundle did not verify")

    # 2. files git does not track and uncommitted edits, minus rebuildable folders
    loose = (git(repo, "ls-files", "--others", "--modified", "-z", timeout=120) or "").split("\0")
    loose = [f for f in loose if f and not any(part in REGENERABLE for part in Path(f).parts)]
    tar_path = dest / "working-files.tar.gz"
    with tarfile.open(tar_path, "w:gz") as tar:
        for f in loose:
            full = os.path.join(repo, f)
            if os.path.isfile(full):
                tar.add(full, arcname=f)
    with tarfile.open(tar_path, "r:gz") as tar:
        if len(tar.getnames()) != len([f for f in loose if os.path.isfile(os.path.join(repo, f))]):
            raise RuntimeError("the working-files archive is incomplete")

    # 3. a private GitHub copy when an account is configured
    github_url = ""
    account = ctx.config["github"].get("personal_account")
    if account and shutil.which("gh") and not ctx.test_mode:
        target = "%s/%s%s" % (account, ctx.config["github"].get("archive_prefix", "archive-"), name)
        seen = run(["gh", "repo", "view", target], timeout=30)
        if not seen or seen.returncode != 0:
            run(["gh", "repo", "create", target, "--private", "--description", "Archived by clean-up-mac from %s" % repo], timeout=60)
        url = "https://github.com/%s.git" % target
        ok_all = run(["git", "-C", repo, "push", url, "--all"], timeout=1800)
        ok_tags = run(["git", "-C", repo, "push", url, "--tags"], timeout=600)
        if ok_all and ok_all.returncode == 0 and ok_tags and ok_tags.returncode == 0:
            local = set((git(repo, "for-each-ref", "--format=%(objectname)", "refs/heads") or "").split())
            remote = set(l.split()[0] for l in (run(["git", "ls-remote", "--heads", url], timeout=60).stdout or "").splitlines() if l)
            if local <= remote:
                github_url = "https://github.com/%s" % target

    entry = {"name": Path(repo).name, "slug": name, "original_path": repo, "archived_on": stamp,
             "original_remote": git(repo, "remote", "get-url", "origin") or "", "github_copy": github_url,
             "bundle": str(bundle), "working_files": str(tar_path), "install": install_hint(repo),
             "size_on_mac": du_bytes(repo)}
    (dest / "archive.json").write_text(json.dumps(entry, indent=1))

    # 4. record it, then remove the folder
    write_index(ctx, entry)
    shutil.rmtree(repo)
    evict(dest)
    return {"restore": "clean-up-mac revive %s" % name, "archive": str(dest), "github": github_url}


def read_index(ctx):
    f = ctx.state / "archive-index.json"
    return json.loads(f.read_text()) if f.exists() else []


def write_index(ctx, entry):
    entries = [e for e in read_index(ctx) if e["original_path"] != entry["original_path"]] + [entry]
    ctx.state.mkdir(parents=True, exist_ok=True)
    (ctx.state / "archive-index.json").write_text(json.dumps(entries, indent=1))
    lines = ["# Archived projects", "",
             "Each project below left this Mac. To bring one back, ask your coding agent, or run `clean-up-mac revive <name>`.", "",
             "| Project | Archived | Was at | GitHub copy | Reinstall |", "|---|---|---|---|---|"]
    for e in sorted(entries, key=lambda x: x["name"].lower()):
        lines.append("| %s | %s | `%s` | %s | `%s` |" % (e["name"], e["archived_on"], e["original_path"], e["github_copy"] or "none", e["install"] or "nothing"))
    (ctx.state / "archive-index.md").write_text("\n".join(lines) + "\n")
    cloud = ctx.cloud()
    if cloud:
        cloud.mkdir(parents=True, exist_ok=True)
        shutil.copy(ctx.state / "archive-index.json", cloud / "archive-index.json")


def find_archived(ctx, name):
    q = name.lower()
    entries = read_index(ctx)
    exact = [e for e in entries if e["slug"] == slug(name) or e["name"].lower() == q]
    return exact or [e for e in entries if q in e["name"].lower() or q in e["original_path"].lower()]


def ensure_downloaded(path, timeout=600):
    if not os.environ.get("MAC_CLEAN_UP_HOME"):
        run(["brctl", "download", str(path)], timeout=60)
    deadline = time.time() + timeout
    while time.time() < deadline:
        try:
            with open(path, "rb") as f:
                f.read(1)
            return True
        except OSError:
            time.sleep(3)
    return False


def revive(ctx, name, install=False):
    matches = find_archived(ctx, name)
    if not matches:
        raise RuntimeError("no archived project matches '%s'" % name)
    if len(matches) > 1:
        raise RuntimeError("several projects match: %s" % ", ".join(e["name"] for e in matches))
    e = matches[0]
    target = Path(e["original_path"])
    if target.exists():
        raise RuntimeError("%s already exists" % target)
    target.parent.mkdir(parents=True, exist_ok=True)
    for f in (e["bundle"], e["working_files"]):
        if not ensure_downloaded(f):
            raise RuntimeError("could not download %s from the cloud folder" % f)
    source = e["bundle"]
    r = run(["git", "clone", source, str(target)], timeout=1800)
    if not r or r.returncode != 0:
        if e.get("github_copy"):
            r = run(["git", "clone", e["github_copy"] + ".git", str(target)], timeout=1800)
        if not r or r.returncode != 0:
            raise RuntimeError("could not clone the project back")
    for line in (git(target, "for-each-ref", "--format=%(refname:short)", "refs/remotes/origin") or "").splitlines():
        b = line.split("/", 1)[1] if "/" in line else line
        if b != "HEAD" and not git(target, "rev-parse", "-q", "--verify", "refs/heads/" + b):
            git(target, "branch", b, line)
    git(target, "remote", "remove", "origin")
    if e.get("original_remote"):
        git(target, "remote", "add", "origin", e["original_remote"])
    with tarfile.open(e["working_files"], "r:gz") as tar:
        for member in tar.getmembers():
            dest = (target / member.name).resolve()
            if not str(dest).startswith(str(target.resolve())):
                raise RuntimeError("unsafe path in archive: %s" % member.name)
        tar.extractall(target)
    result = {"restored_to": str(target), "install": e.get("install", "")}
    if install and e.get("install"):
        r = run(["/bin/sh", "-c", e["install"]], cwd=str(target), timeout=1800)
        result["install_ok"] = bool(r and r.returncode == 0)
    entries = [x for x in read_index(ctx) if x["original_path"] != e["original_path"]]
    (ctx.state / "archive-index.json").write_text(json.dumps(entries, indent=1))
    if entries:
        write_index(ctx, entries[-1])
    else:
        (ctx.state / "archive-index.md").write_text("# Archived projects\n\nNone.\n")
    return result


# ---------------------------------------------------------------------------
# apply, approve, checklist
# ---------------------------------------------------------------------------


def still_valid(ctx, it, plan_time):
    """Items that need a yes are re-checked when applied: changed since the scan means skip."""
    if it["tier"] != "ask":
        return ""
    if it["action"] == "archive_project":
        repo = it["path"]
        last = int(git(repo, "log", "-1", "--all", "--format=%ct") or 0)
        try:
            last = max(last, int(os.stat(os.path.join(repo, ".git/index")).st_mtime))
        except OSError:
            pass
        if last > plan_time:
            return "the project changed after the scan"
        if path_in_use(repo, process_cwds()):
            return "a session is using it now"
    elif it["action"] in ("delete_path", "trash_path", "delete_files"):
        target = it["path"]
        if os.path.exists(target) and newest_mtime(target) > plan_time:
            return "it changed after the scan"
    return ""


def apply_plan(ctx, plan_path, report_only=False, live_categories=()):
    """report_only covers every item except those whose category is in live_categories."""
    plan = json.loads(Path(plan_path).read_text())
    if Path(plan["home"]).resolve() != ctx.home:
        raise SystemExit("this plan was made for another home folder")
    if plan.get("applied_at"):
        return {"done": 0, "failed": [], "freed": "0 B", "plan": str(plan_path),
                "refused": "this plan was already applied; make a new plan"}
    before = shutil.disk_usage(str(ctx.home)).free
    done, skipped, failed = [], [], []
    live = set(live_categories or ())
    for it in plan["items"]:
        if not it.get("approved"):
            skipped.append(it["id"])
            continue
        if report_only and it["category"] not in live:
            done.append({"id": it["id"], "would": it["action"], "path": it["path"]})
            continue
        reason = still_valid(ctx, it, plan.get("created_at", 0))
        if reason:
            failed.append({"id": it["id"], "path": it["path"], "error": "skipped: " + reason})
            continue
        try:
            outcome = act(ctx, it)
            ledger(ctx, {"id": it["id"], "category": it["category"], "action": it["action"], "path": it["path"],
                         "size": it["size"], "why": it["why"], **outcome})
            done.append({"id": it["id"], "path": it["path"], **outcome})
        except (Refused, RuntimeError, OSError) as exc:
            failed.append({"id": it["id"], "path": it["path"], "error": str(exc)})
            ledger(ctx, {"id": it["id"], "action": it["action"], "path": it["path"], "error": str(exc)})
    after = shutil.disk_usage(str(ctx.home)).free
    # Summary keys first, so a cut-off read of the output still shows what happened.
    result = {"done": len(done), "failed": failed, "freed": human(max(0, after - before)),
              "skipped_not_approved": len(skipped), "report_only": report_only, "live_categories": sorted(live),
              "plan": str(plan_path), "details": done}
    if not report_only or live:
        plan["applied_at"] = time.time()
    else:
        plan["report_only_run_at"] = time.time()
    Path(plan_path).write_text(json.dumps(plan, indent=1))
    return result


def approve(plan_path, ids=None, categories=None, all_items=False, reject=None):
    """Approve items by id or category; reject takes items out again, including automatic ones."""
    plan = json.loads(Path(plan_path).read_text())
    n = 0
    for it in plan["items"]:
        if all_items or (ids and it["id"] in ids) or (categories and it["category"] in categories):
            if not it.get("approved"):
                n += 1
            it["approved"] = True
    for it in plan["items"]:
        if reject and it["id"] in reject:
            it["approved"] = False
    Path(plan_path).write_text(json.dumps(plan, indent=1))
    return n


def write_checklist(ctx, plan_path):
    plan = json.loads(Path(plan_path).read_text())
    asks = [i for i in plan["items"] if i["tier"] == "ask"]
    auto = [i for i in plan["items"] if i["tier"] == "auto"]
    date = dt.date.fromtimestamp(ctx.now).isoformat()
    lines = ["# Mac clean-up checklist, %s" % date, "",
             "Tick the lines you approve by changing `[ ]` to `[x]`. Ticked lines run tonight. Unticked lines stay as they are.", "",
             "The automatic part runs without this list: %d items, %s." % (len(auto), human(sum(i["size"] for i in auto))), ""]
    by_cat = {}
    for i in asks:
        by_cat.setdefault(i["category"], []).append(i)
    for c, label, _ in CATEGORIES:
        if c not in by_cat:
            continue
        group = by_cat[c]
        lines += ["## %s (%s)" % (label, human(sum(i["size"] for i in group))), ""]
        for i in group:
            where = i["path"].replace(str(ctx.home) + "/", "~/")
            lines.append("- [ ] %s: %s. %s `id:%s`" % (where, human(i["size"]), i["why"], i["id"]))
        lines.append("")
    if not asks:
        lines.append("Nothing needs your judgement this month.")
    out = ctx.state / "checklists" / ("checklist-%s.md" % date)
    out.parent.mkdir(parents=True, exist_ok=True)
    out.write_text("\n".join(lines) + "\n")
    meta = {"checklist": str(out), "plan": str(plan_path), "applied": False}
    (ctx.state / "checklists" / "latest.json").write_text(json.dumps(meta))
    return out


def apply_checklist(ctx):
    meta_path = ctx.state / "checklists" / "latest.json"
    if not meta_path.exists():
        return {"ran": False, "reason": "no checklist"}
    meta = json.loads(meta_path.read_text())
    if meta.get("applied"):
        return {"ran": False, "reason": "already applied"}
    made = os.stat(meta["checklist"]).st_ctime if os.path.exists(meta["checklist"]) else 0
    made = json.loads(Path(meta["plan"]).read_text()).get("created_at", made)
    if ctx.days_ago(made) > ctx.config.get("checklist_valid_days", 10):
        return {"ran": False, "reason": "the checklist is more than %d days old; a fresh one comes with the next monthly scan" % ctx.config.get("checklist_valid_days", 10)}
    text = Path(meta["checklist"]).read_text()
    ticked = re.findall(r"^- \[[xX]\] .*`id:([0-9a-f]{10})`", text, re.M)
    if not ticked:
        return {"ran": False, "reason": "nothing ticked yet"}
    plan = json.loads(Path(meta["plan"]).read_text())
    for it in plan["items"]:
        it["approved"] = it["id"] in ticked
    Path(meta["plan"]).write_text(json.dumps(plan, indent=1))
    result = apply_plan(ctx, meta["plan"])
    meta["applied"] = True
    meta_path.write_text(json.dumps(meta))
    return result


# ---------------------------------------------------------------------------
# Schedule
# ---------------------------------------------------------------------------

JOBS = {
    # daily: memory report and the automatic clean-up, at schedule.daily_time (default 13:45)
    "daily": [{"Hour": 13, "Minute": 45}],
    # weekly: the checklist of items that need a yes, written ten minutes after Saturday's daily run
    "weekly": [{"Weekday": 6, "Hour": 13, "Minute": 55}],
    # checklist: runs the lines ticked in the newest checklist, once
    "checklist": [{"Hour": 23, "Minute": 30}],
}
LEGACY_JOBS = ("memory", "monthly")


def job_intervals(ctx, job):
    if job not in ("daily", "weekly"):
        return JOBS[job]
    try:
        hour, minute = [int(x) for x in str(ctx.config["schedule"].get("daily_time") or "13:45").split(":")]
    except ValueError:
        hour, minute = 13, 45
    if job == "daily":
        return [{"Hour": hour, "Minute": minute}]
    minute += 10
    return [{"Weekday": 6, "Hour": (hour + minute // 60) % 24, "Minute": minute % 60}]


def job_path(ctx):
    extra = ["/opt/homebrew/bin", "/opt/homebrew/sbin", "/usr/local/bin", str(ctx.home / ".local/bin"),
             str(ctx.home / ".bun/bin"), str(ctx.home / ".npm-global/bin"), str(ctx.home / ".cargo/bin"), str(ctx.home / "go/bin")]
    parts = []
    for p in os.environ.get("PATH", "").split(":") + extra + ["/usr/bin", "/bin", "/usr/sbin", "/sbin"]:
        if p and p not in parts and "/.claude/" not in p and "/plugins/cache/" not in p:
            parts.append(p)
    return ":".join(parts)


def plist(label, args, intervals, log, path_env=""):
    def val(v):
        return "<integer>%d</integer>" % v
    cal = "".join("<dict>%s</dict>" % "".join("<key>%s</key>%s" % (k, val(v)) for k, v in iv.items()) for iv in intervals)
    arg = "".join("<string>%s</string>" % a.replace("&", "&amp;") for a in args)
    return ('<?xml version="1.0" encoding="UTF-8"?>\n<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" '
            '"http://www.apple.com/DTDs/PropertyList-1.0.dtd">\n<plist version="1.0"><dict>'
            "<key>Label</key><string>%s</string><key>ProgramArguments</key><array>%s</array>"
            "<key>StartCalendarInterval</key><array>%s</array>"
            "<key>StandardOutPath</key><string>%s</string><key>StandardErrorPath</key><string>%s</string>"
            "<key>EnvironmentVariables</key><dict><key>PATH</key><string>%s</string></dict>"
            "<key>ProcessType</key><string>Background</string><key>LowPriorityIO</key><true/><key>Nice</key><integer>10</integer>"
            "</dict></plist>\n") % (label, arg, cal, log, log, path_env.replace("&", "&amp;"))


def schedule_install(ctx):
    bin_dir = ctx.state / "bin"
    bin_dir.mkdir(parents=True, exist_ok=True)
    target = bin_dir / "mac_clean_up.py"
    shutil.copy(__file__, target)
    target.chmod(0o755)
    logs = ctx.state / "logs"
    logs.mkdir(exist_ok=True)
    cfg_path = ctx.state / "config.json"
    cfg = json.loads(cfg_path.read_text()) if cfg_path.exists() else {}
    sched = cfg.setdefault("schedule", {})
    # A reinstall keeps whatever the user chose; a first install starts in report-only mode.
    sched.setdefault("report_only", True)
    sched.setdefault("installed_on", dt.date.fromtimestamp(ctx.now).isoformat())
    sched.pop("report_only_until", None)
    cfg_path.write_text(json.dumps(cfg, indent=1))
    agents = ctx.home / "Library/LaunchAgents"
    agents.mkdir(parents=True, exist_ok=True)
    ctx.config = ctx._load_config()
    for job in LEGACY_JOBS:
        old = agents / ("com.shva.mac-clean-up.%s.plist" % job)
        if old.exists():
            if not ctx.test_mode:
                run(["launchctl", "bootout", "gui/%d" % os.getuid(), str(old)], timeout=20)
            old.unlink()
    installed = []
    for job in JOBS:
        intervals = job_intervals(ctx, job)
        label = "com.shva.mac-clean-up.%s" % job
        path = agents / (label + ".plist")
        path.write_text(plist(label, ["/usr/bin/python3", str(target), "run-scheduled", job], intervals, str(logs / (job + ".log")), job_path(ctx)))
        if not ctx.test_mode:
            uid = os.getuid()
            run(["launchctl", "bootout", "gui/%d" % uid, str(path)], timeout=20)
            run(["launchctl", "bootstrap", "gui/%d" % uid, str(path)], timeout=20)
        installed.append(str(path))
    return {"installed": installed, "script": str(target), "report_only": sched["report_only"], "installed_on": sched["installed_on"],
            "live_categories": ctx.config["schedule"].get("live_categories", []), "daily_time": ctx.config["schedule"].get("daily_time")}


def schedule_go_live(ctx, live=True, categories=None):
    """With categories, only those go live and everything else stays report-only."""
    cfg_path = ctx.state / "config.json"
    cfg = json.loads(cfg_path.read_text()) if cfg_path.exists() else {}
    sched = cfg.setdefault("schedule", {})
    if categories:
        unknown = [c for c in categories if c not in CATEGORY_DEPTH]
        if unknown:
            raise SystemExit("unknown categories: %s" % ", ".join(unknown))
        sched["live_categories"] = sorted(set(sched.get("live_categories", [])) | set(categories)) if live else \
            sorted(set(sched.get("live_categories", [])) - set(categories))
        sched.setdefault("report_only", True)
    else:
        sched["report_only"] = not live
        if not live:
            sched["live_categories"] = []
    cfg_path.write_text(json.dumps(cfg, indent=1))
    return {"report_only": sched["report_only"], "live_categories": sched.get("live_categories", [])}


def schedule_remove(ctx):
    removed = []
    for job in JOBS:
        path = ctx.home / "Library/LaunchAgents" / ("com.shva.mac-clean-up.%s.plist" % job)
        if path.exists():
            if not ctx.test_mode:
                run(["launchctl", "bootout", "gui/%d" % os.getuid(), str(path)], timeout=20)
            path.unlink()
            removed.append(str(path))
    return {"removed": removed}


def schedule_status(ctx):
    out = {}
    for job in JOBS:
        path = ctx.home / "Library/LaunchAgents" / ("com.shva.mac-clean-up.%s.plist" % job)
        log = ctx.state / "logs" / (job + ".log")
        out[job] = {"installed": path.exists(), "last_log": dt.datetime.fromtimestamp(log.stat().st_mtime).isoformat(timespec="minutes") if log.exists() else None}
    out["report_only"] = ctx.config["schedule"].get("report_only", True)
    out["live_categories"] = ctx.config["schedule"].get("live_categories", [])
    out["daily_time"] = ctx.config["schedule"].get("daily_time", "13:45")
    return out


def notify(ctx, title, text):
    if ctx.test_mode:
        return
    script = 'display notification "%s" with title "%s"' % (text.replace('"', "'"), title.replace('"', "'"))
    run(["osascript", "-e", script], timeout=10)


def run_scheduled(ctx, job):
    report_only = bool(ctx.config["schedule"].get("report_only", True))
    live = ctx.config["schedule"].get("live_categories", [])
    if job == "memory":
        # Older installs still call this job until the schedule is reinstalled.
        job = "daily"
    if job == "monthly":
        job = "weekly"
    if job == "daily":
        scan = do_scan(ctx, "deep")
        path, plan = make_plan(ctx, scan, "deep", scheduled=True)
        res = apply_plan(ctx, path, report_only=report_only, live_categories=live)
        res["warnings"] = warnings(ctx, scan["health"])
        parts = []
        if res["done"]:
            parts.append("%s %d items (%s freed)" % ("Would have handled" if report_only and not live else "Handled", res["done"], res["freed"]))
        if res["warnings"]:
            parts.append("; ".join(res["warnings"]))
        if parts:
            notify(ctx, "Mac clean-up", ". ".join(parts) + ".")
        return res
    if job == "weekly":
        scan = do_scan(ctx, "deep")
        path, plan = make_plan(ctx, scan, "deep", scheduled=True)
        for it in plan["items"]:
            it["approved"] = False
        Path(path).write_text(json.dumps(plan, indent=1))
        out = write_checklist(ctx, path)
        asks = sum(1 for i in plan["items"] if i["tier"] == "ask")
        if asks:
            notify(ctx, "Mac clean-up", "Your weekly checklist is ready: %d items need your yes." % asks)
        return {"checklist": str(out), "needs_your_yes": asks}
    if job == "checklist":
        # A ticked line is the user's yes for that item, so it runs in the report-only period too.
        return apply_checklist(ctx)
    raise SystemExit("unknown job %s" % job)


# ---------------------------------------------------------------------------
# CLI
# ---------------------------------------------------------------------------


def yes_summary(ctx, items, largest=5):
    """Items that need a yes, grouped by category: count, total size and the largest few.

    The full list stays in the plan file; a category with hundreds of items is
    approved as a whole or by naming items, never read out line by line.
    """
    groups = {}
    for i in items:
        if not i.get("approved"):
            groups.setdefault(i["category"], []).append(i)
    out = []
    for c, label, _ in CATEGORIES:
        g = groups.get(c)
        if not g:
            continue
        g = sorted(g, key=lambda x: -x["size"])
        out.append({"category": c, "label": label, "count": len(g), "size": human(sum(x["size"] for x in g)),
                    "largest": [{"id": x["id"], "path": x["path"].replace(str(ctx.home) + "/", "~/"), "size": human(x["size"]), "why": x["why"]}
                                for x in g[:largest]],
                    "all_ids": [x["id"] for x in g]})
    return out


def summary_text(scan):
    o = options(scan)
    lines = ["Scan took %ss. %d repos checked. Free space: %s. Swap in use: %s GB." % (
        scan["seconds"], scan["repos"], human(scan["health"]["free_bytes"]), scan["health"].get("swap_used_gb"))]
    for d in o["depths"]:
        lines.append("- %s: frees %s of disk and %s of memory, %s (%d need your yes)" % (
            d["label"], d["frees_disk"], d["frees_memory"], d["time"], d["needs_your_yes"]))
    h = scan["health"]
    if h.get("tool_servers"):
        lines.append("Tool servers running for open conversations: %s in all. Largest: %s" % (
            human(h.get("tool_servers_bytes", 0)),
            ", ".join("%s in %s, %d copies, %s" % (g["server"], g["app"], g["copies"], g["memory"]) for g in h["tool_servers"][:5])))
    if h.get("claude_sessions_open_long"):
        lines.append("Claude Code sessions open longer than %d hours: %d" % (12, h["claude_sessions_open_long"]))
    if h.get("docker_hours"):
        lines.append("Docker Desktop has been running %s hours." % h["docker_hours"])
    if h.get("idle_teammates"):
        lines.append("Idle agent-team teammates: %d. Ask their lead session to shut them down." % h["idle_teammates"])
    for p in o["prerequisites"]:
        lines.append("Needed first: %s (blocks %s)" % (p["need"], p["blocks"]))
    if o["unreadable"]:
        lines.append("macOS did not let this run read: %s" % ", ".join(o["unreadable"][:6]))
    return "\n".join(lines)


def main(argv=None):
    ap = argparse.ArgumentParser(prog="clean-up-mac")
    ap.add_argument("--home", help="run against another home folder (tests and evals)")
    ap.add_argument("--json", action="store_true", help="print JSON")
    sub = ap.add_subparsers(dest="cmd", required=True)
    s = sub.add_parser("scan")
    s.add_argument("--depth", choices=DEPTHS, default="deep")
    sub.add_parser("options")
    p = sub.add_parser("plan")
    p.add_argument("--depth", choices=DEPTHS, required=True)
    p.add_argument("--include", help="comma-separated categories")
    p.add_argument("--rescan", action="store_true")
    a = sub.add_parser("approve")
    a.add_argument("plan")
    a.add_argument("--ids")
    a.add_argument("--categories")
    a.add_argument("--all", action="store_true")
    a.add_argument("--reject", help="comma-separated ids to take out of the plan, automatic ones included")
    ap_ = sub.add_parser("apply")
    ap_.add_argument("plan", nargs="?")
    ap_.add_argument("--checklist", action="store_true")
    ap_.add_argument("--report-only", action="store_true")
    c = sub.add_parser("checklist")
    c.add_argument("plan")
    sub.add_parser("memory")
    ar = sub.add_parser("archive")
    ar.add_argument("path")
    rv = sub.add_parser("revive")
    rv.add_argument("name")
    rv.add_argument("--install", action="store_true")
    k = sub.add_parser("keep")
    k.add_argument("path")
    sch = sub.add_parser("schedule")
    sch.add_argument("action", choices=["install", "remove", "status", "go-live", "report-only"])
    sch.add_argument("--categories", help="with go-live or report-only: only these categories, comma-separated")
    rs = sub.add_parser("run-scheduled")
    rs.add_argument("job", choices=list(JOBS) + list(LEGACY_JOBS))
    sub.add_parser("index")
    args = ap.parse_args(argv)
    ctx = Ctx(args.home)

    def out(obj, text=None):
        if args.json or text is None:
            print(json.dumps(obj, indent=1, default=str))
        else:
            print(text)

    if args.cmd == "scan":
        res = do_scan(ctx, args.depth)
        brief = {k: v for k, v in res.items() if k != "items"}
        brief["options"] = options(res)
        out(brief, summary_text(res))
    elif args.cmd == "options":
        f = ctx.state / "scan.json"
        if not f.exists():
            raise SystemExit("run scan first")
        out(options(json.loads(f.read_text())))
    elif args.cmd == "plan":
        f = ctx.state / "scan.json"
        scan = do_scan(ctx, args.depth) if args.rescan or not f.exists() else json.loads(f.read_text())
        cats = set(args.include.split(",")) if args.include else None
        path, plan = make_plan(ctx, scan, args.depth, cats)
        out({"plan": str(path), "items": len(plan["items"]), "automatic": sum(1 for i in plan["items"] if i["approved"]),
             "needs_your_yes": yes_summary(ctx, plan["items"]), "estimate": plan["estimate"]})
    elif args.cmd == "approve":
        n = approve(args.plan, set(args.ids.split(",")) if args.ids else None,
                    set(args.categories.split(",")) if args.categories else None, args.all,
                    set(args.reject.split(",")) if args.reject else None)
        out({"approved": n})
    elif args.cmd == "apply":
        if args.checklist:
            out(apply_checklist(ctx))
        else:
            if not args.plan:
                raise SystemExit("give a plan file or --checklist")
            out(apply_plan(ctx, args.plan, report_only=args.report_only))
    elif args.cmd == "checklist":
        out({"checklist": str(write_checklist(ctx, args.plan))})
    elif args.cmd == "memory":
        scan = do_scan(ctx, "memory")
        path, plan = make_plan(ctx, scan, "memory")
        out(apply_plan(ctx, path))
    elif args.cmd == "archive":
        out(archive_project(ctx, args.path))
    elif args.cmd == "revive":
        out(revive(ctx, args.name, args.install))
    elif args.cmd == "keep":
        ctx.state.mkdir(parents=True, exist_ok=True)
        with open(ctx.state / "keep.txt", "a") as f:
            f.write(str(Path(args.path).resolve()) + "\n")
        out({"kept": str(Path(args.path).resolve())})
    elif args.cmd == "schedule":
        if args.action == "install":
            out(schedule_install(ctx))
        elif args.action == "go-live":
            out(schedule_go_live(ctx, True, args.categories.split(",") if args.categories else None))
        elif args.action == "report-only":
            out(schedule_go_live(ctx, False, args.categories.split(",") if args.categories else None))
        elif args.action == "remove":
            out(schedule_remove(ctx))
        else:
            out(schedule_status(ctx))
    elif args.cmd == "run-scheduled":
        res = run_scheduled(ctx, args.job)
        print(json.dumps({"job": args.job, "at": dt.datetime.now().isoformat(timespec="seconds"), "result": res}, default=str))
    elif args.cmd == "index":
        out(read_index(ctx))


if __name__ == "__main__":
    try:
        main()
    except (RuntimeError, Refused) as exc:
        print(json.dumps({"error": str(exc)}))
        sys.exit(1)
