#!/usr/bin/env python3
r"""Fleet — what every live Claude Code session on this machine is doing, and which ones need you.

The conductor (`/conductor`, r-3) reads this instead of asking peers "are you done?". Everything
comes from disk, no model turns: each running session keeps `~/.claude/sessions/<pid>.json` with
`name`, `status` (busy | idle | waiting), `waitingFor` (e.g. "input needed" — a permission prompt
or a question open in that pane) and `statusUpdatedAt`; its transcript is
`~/.claude/projects/<slug of cwd>/<sessionId>.jsonl`, whose last assistant text is what it said
before stopping.

`waiting` and `idle` are different asks. A waiting session is blocked on a prompt in its own pane
— a cross-session message cannot answer it, the operator has to go there. An idle session has
finished its turn; a relayed message starts its next one.

The session that runs this script is left out by process ancestry, so a rename can't make the
conductor list itself.

Questions route through the conductor only while one runs. `watch --conduct` (what `/conductor`
arms) keeps a heartbeat in `~/.claude/conductor.json`; the PreToolUse hook `hook-ask` (wired in a
project's `.claude/settings.local.json`) denies AskUserQuestion to every other session
while that heartbeat is fresh, telling it to end its turn with a QUESTION_MARK block instead. The
session then goes idle rather than blocking on a selector in its pane, and the conductor puts the
question to the operator and relays the answer. No conductor, or a stale heartbeat (> BEAT_TTL s,
e.g. the conductor closed) → the hook is a no-op and selectors work as normal. The same holds
while the conductor itself has sat blocked in a prompt in its own pane (its registry entry
`waiting`) for more than BLOCKED_TTL s: nobody would relay a routed question then.

`watch --conduct` also watches the conductor's open-task list, `~/.claude/conductor-tasks.json`
(drawn by the conductor-band mod's Fleet sidebar, and attached to each of the conductor's prompts).
The watch follows the conductor's own tool calls that name that file (a Write or Edit of it, a
Bash command that mentions it) in its transcript. A change while one of them runs, or within
TOUCH_WINDOW of one starting or returning, is the conductor's own; any other change is someone
else's (a hand edit, another session) and one `[fleet] tasks: ...` line goes out, so an idle
conductor wakes to it. The conductor's own changes stay silent. Changes are compared on the parsed JSON, so a
rewrite with the same tasks is no change.

Usage:
  fleet.py [--exclude NAME ...] [--json]     # board: waiting first, then idle (longest first), busy
  fleet.py show NAME [--chars N]             # one session's status + its last assistant text
  fleet.py watch [--exclude NAME ...] [--interval S]
                                             # one line per transition into waiting/idle, per
                                             # session start/exit — the Monitor event stream
  fleet.py watch --conduct                   # same, and hold the conductor heartbeat; a line
                                             # when someone else changes the task file
  fleet.py live [--interval S]               # self-redrawing board for a pane beside Claude Code
  fleet.py hook-ask                          # PreToolUse hook for AskUserQuestion (stdin JSON)

Antigravity (agy) sessions running on this Mac are listed too, after the Claude Code ones, as
`agy:<label>` rows: shown, never asked (see the agy section below). `--json` leaves them out
unless `--agy` is given; `show agy:<label>` prints one; `watch` prints nothing for them unless
`--agy` is given, and then only started / exited / finished its turn, with no text.

Headless runs (`claude -p`, the Agent SDK, a bridge relay; see is_headless) leave the board and
`live` lists for one line of their own: each relay with the Antigravity pane it serves, the rest
counted. One that needs the operator stays in the list. A relay's text is never read for the
marks (it carries other sessions' words), so it needs the operator only when it waits on a
prompt. `--json` marks them (`headless`, `relay_of`) only with `--headless`; `watch --headless`
leaves out their start, exit, rename and finished-turn lines and a relay's marked text, and
still prints any other line saying one needs the operator.
"""
import argparse
import glob
import json
import os
import re
import sys
import time

HOME = os.path.expanduser("~")
REGISTRY = os.path.join(HOME, ".claude", "sessions")
PROJECTS = os.path.join(HOME, ".claude", "projects")
TAIL_BYTES = 512 * 1024
CONDUCTOR = os.path.join(HOME, ".claude", "conductor.json")
BEAT_TTL = 90  # covers the gap while an expired Monitor is re-armed
BLOCKED_TTL = 600  # s the conductor may sit in its own dialog before routing stands down
QUESTION_MARK = "QUESTION for the operator:"
HERE_MARK = "NEEDS YOU IN THIS PANE:"  # relayed answers don't authorize production actions
RUN_MARK = "RUN IN CONDUCTOR:"          # ...so the conductor runs the approved command itself


def _alive(pid):
    try:
        os.kill(pid, 0)
        return True
    except ProcessLookupError:
        return False
    except PermissionError:
        return True


def _ancestors():
    """Pids above this process — the claude session that ran us is one of them."""
    pids, pid = set(), os.getpid()
    while pid > 1 and pid not in pids:
        pids.add(pid)
        try:
            pid = int(os.popen(f"ps -o ppid= -p {pid}").read().strip() or 0)
        except ValueError:
            break
    return pids


SELF = _ancestors()


def sessions(exclude=()):
    out = []
    for f in glob.glob(os.path.join(REGISTRY, "*.json")):
        try:
            d = json.load(open(f))
        except (OSError, ValueError):
            continue
        if not isinstance(d.get("pid"), int) or not _alive(d["pid"]):
            continue
        if d.get("name") in exclude or d["pid"] in SELF:
            continue
        out.append(d)
    return out


def transcript(d):
    sid = d.get("sessionId", "")
    slug = re.sub(r"[^A-Za-z0-9-]", "-", d.get("cwd", ""))
    p = os.path.join(PROJECTS, slug, sid + ".jsonl")
    if os.path.exists(p):
        return p
    hits = glob.glob(os.path.join(PROJECTS, "*", sid + ".jsonl"))
    return hits[0] if hits else None


def last_said(d, with_ts=False):
    """Last assistant text block and the last tool it called, from the transcript tail.
    with_ts adds the epoch seconds of the record the text came from."""
    p = transcript(d)
    if not p:
        return ("", "", None) if with_ts else ("", "")
    with open(p, "rb") as fh:
        fh.seek(0, 2)
        fh.seek(max(0, fh.tell() - TAIL_BYTES))
        lines = fh.read().decode("utf-8", "replace").splitlines()
    text, tool = "", ""
    for line in reversed(lines):
        try:
            r = json.loads(line)
        except ValueError:
            continue
        if r.get("type") != "assistant":
            continue
        content = (r.get("message") or {}).get("content")
        if not isinstance(content, list):
            continue
        for block in reversed(content):
            if not tool and block.get("type") == "tool_use":
                tool = block.get("name", "")
                if tool == "AskUserQuestion":
                    qs = (block.get("input") or {}).get("questions") or []
                    text = " / ".join(q.get("question", "") for q in qs if isinstance(q, dict))
                    if text:
                        text = "[asked] " + text
            if not text and block.get("type") == "text" and block.get("text", "").strip():
                text = block["text"].strip()
        if text:
            if with_ts:
                ts = r.get("timestamp") or ""
                try:
                    from datetime import datetime
                    ts = datetime.fromisoformat(ts.replace("Z", "+00:00")).timestamp()
                except ValueError:
                    ts = None
                return text, tool, ts
            break
    return (text, tool, None) if with_ts else (text, tool)


def ago(ms):
    s = max(0, int(time.time() - (ms or 0) / 1000))
    if s < 60:
        return f"{s}s"
    if s < 3600:
        return f"{s // 60}m"
    return f"{s // 3600}h{(s % 3600) // 60:02d}m"


def one_line(text, n):
    t = " ".join(text.split())
    return t if len(t) <= n else t[: n - 1] + "…"


def label(d):
    st = d.get("status", "?")
    if st == "waiting" and d.get("waitingFor"):
        st += f" ({d['waitingFor']})"
    return st


# "shell": the turn is over but a background task (a Monitor, a run_in_background shell) is still
# attached — for the operator that is idle.
ORDER = {"waiting": 0, "idle": 1, "shell": 1, "busy": 2}


def board(exclude, as_json, with_agy=False, with_headless=False):
    rows = sorted(sessions(exclude),
                  key=lambda d: (ORDER.get(d.get("status"), 3), d.get("statusUpdatedAt") or 0))
    data = []
    for d in rows:
        text, tool = last_said(d)
        data.append({"name": d.get("name"), "status": d.get("status"),
                     "waitingFor": d.get("waitingFor"), "for": ago(d.get("statusUpdatedAt")),
                     "cwd": d.get("cwd"), "last_tool": tool, "last_said": text})
    scan = AgyScan()
    if as_json:
        # Antigravity rows only when asked for, each marked: the list stays Claude Code's.
        agy = scan.look() if (with_agy or with_headless) else []
        if with_headless:
            # Marked only when asked for, so the default output is what it always was.
            by_pid = {s["pid"]: s for s in agy}
            for r, d in zip(data, rows):
                if is_headless(d):
                    s = relay_pane(d.get("pid"), scan.parents, by_pid)
                    r["headless"] = True
                    r["relay_of"] = s["name"] if s else None
        if with_agy:
            data += [{"kind": "agy", "name": s["name"], "status": s["state"],
                      "exact": s["exact"], "for": ago(s["since"] * 1000), "cwd": s["cwd"],
                      "conversationId": s["conversationId"], "model": s["model"],
                      "last_said": s["said"]} for s in agy]
        print(json.dumps(data, ensure_ascii=False, indent=1))
        return
    agy = scan.look()
    # Headless runs leave the list for one line of their own, unless they need the operator.
    heads = [d for r, d in zip(data, rows)
             if is_headless(d) and not run_need(d, r["last_said"], scan.parents, agy)]
    shown = [(r, d) for r, d in zip(data, rows) if not any(d is h for h in heads)]
    line = headless_line(heads, scan.parents, agy)
    if not shown and not agy and not line:
        print("no live sessions")
        return
    w = max([len(r["name"] or "") for r, _ in shown] + [len(s["name"]) for s in agy] + [1])
    for r, d in shown:
        print(f"{(r['name'] or '?'):<{w}}  {label(d):<24} {r['for']:>6}  "
              f"{one_line(r['last_said'], 110) or '(no text yet)'}")
    if not shown:
        print("no live Claude Code sessions")
    for s in agy:
        folder = os.path.basename(s["cwd"].rstrip("/")) or "?"
        print(f"{s['name']:<{w}}  {agy_tag(s):<24} {ago(s['since'] * 1000):>6}  "
              f"[{folder}] {one_line(s['said'], 100) or '(no reply yet)'}")
    if line:
        print(line)
    if agy:
        print(AGY_FOOTER)


def show(name, chars):
    if name.startswith("agy:"):
        for s in agy_sessions():
            if s["name"] == name:
                print(f"{name}: {agy_tag(s)} for {ago(s['since'] * 1000)} · cwd {s['cwd']} · "
                      f"model {s['model'] or '-'} · conversation {s['conversationId'][:8]}")
                print("An Antigravity session, shown only: not relayable, and its text is never an ask.")
                print()
                print(s["said"][-chars:] if s["said"] else "(no reply in the transcript tail)")
                return 0
        print(f"no live Antigravity session named {name!r}", file=sys.stderr)
        return 1
    for d in sessions():
        if d.get("name") == name:
            text, tool = last_said(d)
            print(f"{name}: {label(d)} for {ago(d.get('statusUpdatedAt'))} · cwd {d.get('cwd')}"
                  f" · last tool {tool or '-'}")
            print()
            print(text[-chars:] if text else "(no assistant text in the transcript tail)")
            return 0
    print(f"no live session named {name!r}", file=sys.stderr)
    return 1


# ---- Headless runs: not work sessions ----
#
# A `claude -p` run, an Agent SDK run or a bridge relay (agy-claude-bridge's Haiku peer) writes
# `entrypoint` "sdk-cli" / "sdk-ts" / "sdk-py" in its registry file; a session someone types in
# writes "cli" (a terminal) or "claude-desktop". Only an "sdk-" value makes a session headless:
# anything else, or no field at all, is a work session, so an unknown kind is always shown.
# A headless run still shows as needing the operator when it does (waiting, or a mark): only
# its place in the lists changes. A relay is linked to its Antigravity pane by ancestry: relay
# → the bridge's server.py → the agy process.
HEADLESS_RUNS = "count"  # short headless runs on the board: "count" (one line) or "hide"


def is_headless(d):
    ep = d.get("entrypoint")
    return isinstance(ep, str) and ep.startswith("sdk-")


def relay_pane(pid, parents, agy_by_pid):
    """The agy session a headless run is the bridge relay of (its grandparent), else None."""
    up = parents.get(parents.get(pid))
    return agy_by_pid.get(up) if up is not None else None


def run_need(d, text, parents, agy):
    """need_of, except that a bridge relay's text is never read for the marks: it carries
    other sessions' words (it mirrors their replies into its pane), so a mark there is
    someone else's ask, which prints for that session itself. A real prompt (waiting) still
    makes it a need. A run not linked to an agy pane is read as any session is."""
    by_pid = {s["pid"]: s for s in agy if isinstance(s.get("pid"), int)}
    if is_headless(d) and relay_pane(d.get("pid"), parents, by_pid) is not None:
        text = ""
    return need_of(d, text)


def is_relay(pid):
    """One ps look: is this pid's grandparent an agy process (the bridge relay's place)?
    Any trouble: no, so the line prints as it would for any session."""
    try:
        agy, _, parents = agy_procs(_run(["ps", "-axo", "pid=,ppid=,comm="]))
    except Exception:
        return False
    return parents.get(parents.get(pid)) in set(agy)


def headless_line(heads, parents, agy, now_ms=None):
    """One line for the headless runs: each relay by name and the pane it serves, the rest
    counted (or left out, by HEADLESS_RUNS). '' when there is nothing to say."""
    by_pid = {s["pid"]: s for s in agy if isinstance(s.get("pid"), int)}
    relays, runs = [], []
    for d in sorted(heads, key=lambda d: (d.get("startedAt") or 0, str(d.get("name") or ""))):
        s = relay_pane(d.get("pid"), parents, by_pid)
        up = ago(d.get("startedAt"))
        if s is not None:
            relays.append(f"bridge {d.get('name') or '?'} → {s['name']}, up {up}")
        else:
            runs.append(d.get("name") or "?")
    parts = relays
    if runs and HEADLESS_RUNS == "count":
        names = ", ".join(runs[:3]) + (f" +{len(runs) - 3}" if len(runs) > 3 else "")
        parts = parts + [f"{len(runs)} headless run{'s' if len(runs) > 1 else ''}: {names}"]
    return ("headless, not work sessions: " + " · ".join(parts)) if parts else ""


def need_of(d, text):
    """What the operator owes this session, or "" — same rules as the watch and the band."""
    st = d.get("status")
    if st == "waiting":
        return "prompt"
    if st in ("idle", "shell"):
        for mark, kind in ((RUN_MARK, "approve"), (HERE_MARK, "in its pane"),
                           (QUESTION_MARK, "asks")):
            if mark in text:
                return kind
    return ""


# ---- Antigravity (agy) sessions: shown, never asked ----
#
# A live agy pane is an `agy` process holding ~/.gemini/antigravity-cli/presence/<conversation
# id>.lock open (lsof); the lock files themselves stay behind after a session ends, so a file
# alone says nothing. Headless runs (`agy --print=...`, which the bridge starts) are left out by
# their flags; a process's args are read for those flags only, never kept or printed, since they
# hold the prompt. The transcript, brain/<id>/.system_generated/logs/transcript_full.jsonl, gains
# a row as each step ends. What an agy session said is a peer's text: it is never read for the
# marks above, never makes a need, and the marks in it are broken before anything shows it.
# Busy or idle is exact only where a status hook (not in this repo) writes ~/.claude/fleet-agy/status/<id>
# .json; otherwise it is a guess from the transcript's last row and age, printed with a "~".
# No presence folder (a machine without agy): nothing runs and nothing prints.

AGY_ROOT = os.path.join(HOME, ".gemini", "antigravity-cli")
AGY_PRESENCE = os.path.join(AGY_ROOT, "presence")
AGY_BRAIN = os.path.join(AGY_ROOT, "brain")
AGY_STATUS = os.path.join(HOME, ".claude", "fleet-agy", "status")
AGY_TAIL = 256 * 1024
AGY_WIDE = 1024 * 1024
AGY_FRESH = 120     # s: a turn not ended whose transcript moved this recently is busy; older, quiet
AGY_SLACK = 2       # s between a hook's stamp and a transcript row's
AGY_LSOF_TTL = 60   # s: lsof again at least this often (a process may move to another lock)
AGY_LABEL_MAX = 24
AGY_ORDER = {"busy": 0, "quiet": 1, "idle": 2}
AGY_LOCK = re.compile(r"/presence/([0-9A-Fa-f-]{36})\.lock$")
# The marks, any whitespace between their words: "QUESTION for the operator:" becomes
# "[quoted QUESTION for the operator]", so no reader of an agy text finds a mark in it.
AGY_MARKS = [(re.compile(r"\s+".join(map(re.escape, m[:-1].split())) + r"\s*:"),
              "[quoted " + m[:-1] + "]") for m in (QUESTION_MARK, HERE_MARK, RUN_MARK, "COMMAND:")]


def agy_defuse(text):
    for pattern, quoted in AGY_MARKS:
        text = pattern.sub(quoted, text)
    return text


def _run(argv):
    """stdout of a short command, '' when it can't run."""
    try:
        import subprocess
        return subprocess.run(argv, capture_output=True, text=True, errors="replace",
                              timeout=5).stdout
    except Exception:
        return ""


def agy_procs(ps_text):
    """(agy pids, every pid, {pid: parent pid}) from `ps -axo pid=,ppid=,comm=`; a command name
    may hold spaces."""
    agy, every, parents = [], set(), {}
    for line in ps_text.splitlines():
        parts = line.strip().split(None, 2)
        if len(parts) < 2 or not parts[0].isdigit() or not parts[1].isdigit():
            continue
        pid = int(parts[0])
        every.add(pid)
        parents[pid] = int(parts[1])
        if len(parts) > 2 and os.path.basename(parts[2].strip()) == "agy":
            agy.append(pid)
    return sorted(agy), every, parents


def agy_headless(args_text):
    """Pids of headless runs, from `ps -o pid=,args=`: read for these flags, nothing else kept."""
    out = set()
    for line in args_text.splitlines():
        parts = line.split()
        if parts and parts[0].isdigit() and any(
                a == "-p" or a.startswith("--print") or a.startswith("--output-format")
                for a in parts[2:]):
            out.add(int(parts[0]))
    return out


def agy_lsof(text):
    """{pid: {"cwd", "locks"}} from `lsof -a -p <pids> -Fpfn`: its folder and the presence locks
    it holds (conversation ids)."""
    out, pid, fd = {}, None, None
    for line in text.splitlines():
        tag, val = line[:1], line[1:]
        if tag == "p":
            pid = int(val) if val.isdigit() else None
            fd = None
            if pid is not None:
                out.setdefault(pid, {"cwd": "", "locks": []})
        elif tag == "f":
            fd = val
        elif tag == "n" and pid is not None:
            if fd == "cwd":
                out[pid]["cwd"] = val
            else:
                m = AGY_LOCK.search(val)
                if m and m.group(1) not in out[pid]["locks"]:
                    out[pid]["locks"].append(m.group(1))
    return out


def _iso_s(ts):
    try:
        from datetime import datetime
        return datetime.fromisoformat(str(ts).replace("Z", "+00:00")).timestamp()
    except (TypeError, ValueError):
        return None


def agy_tail(tail):
    """From a transcript tail, newest row first: the last thing it said (the text of a planner
    response from the model; never a system, user or tool row), when, its model, the newest row's
    shape, and when the newest prompt came in."""
    info = {"said": "", "said_at": None, "model": "", "last": None, "input_at": None}
    for line in reversed(tail.splitlines()):
        line = line.strip()
        if not line.startswith("{"):
            continue
        try:
            r = json.loads(line)
        except ValueError:
            continue
        if not isinstance(r, dict):
            continue
        at = _iso_s(r.get("created_at"))
        content = r.get("content")
        has_text = isinstance(content, str) and bool(content.strip())
        if info["last"] is None:
            info["last"] = {"type": r.get("type"), "tools": bool(r.get("tool_calls")),
                            "text": has_text, "at": at}
        if not info["model"] and isinstance(r.get("model"), str) and r["model"].strip():
            info["model"] = r["model"].strip()
        if info["input_at"] is None and r.get("type") == "USER_INPUT":
            info["input_at"] = at
        if (not info["said"] and has_text and r.get("type") == "PLANNER_RESPONSE"
                and r.get("source") == "MODEL"):
            info["said"] = agy_defuse(content.strip())
            info["said_at"] = at
        if info["said"] and info["model"] and info["input_at"] is not None:
            break
    return info


def agy_state(info, mtime, now, hook=None, started=None):
    """(state, since, exact): busy | idle | quiet and since when, epoch s. From the hook's status
    when there is one and nothing newer in the transcript contradicts it; else a guess from the
    newest row: a planner response with text and no tool call ends a turn (idle); a turn not
    ended is busy while the transcript moved in the last AGY_FRESH s and quiet after that (a long
    tool run, a prompt open in its pane, a cancel: the transcript can't tell which). A hook's busy
    turns quiet the same way once neither it nor the transcript moved for AGY_FRESH s."""
    last = info.get("last")
    if last is None:
        guess = ("idle", started or mtime or now)
    elif last["type"] == "PLANNER_RESPONSE" and last["text"] and not last["tools"]:
        guess = ("idle", last["at"] or mtime or now)
    elif mtime and now - mtime <= AGY_FRESH:
        guess = ("busy", info.get("input_at") or last["at"] or mtime)
    else:
        guess = ("quiet", mtime or now)
    if hook:
        at = hook["at"]
        if hook["state"] == "busy" and not (
                guess[0] == "idle" and last is not None and (last["at"] or 0) > at + AGY_SLACK):
            # The turn is open; with nothing written for AGY_FRESH s it is quiet, not busy (a long
            # tool run, or a prompt open in its pane), so a missed Stop never reads busy for long.
            moved = max(mtime or 0, at)
            return ("busy", at, True) if now - moved <= AGY_FRESH else ("quiet", moved, True)
        if hook["state"] == "idle" and not ((info.get("input_at") or 0) > at + AGY_SLACK):
            return "idle", at, True
    return guess[0], guess[1], False


def agy_hook(cid, pid, started):
    """The status hook's record for this conversation, if it is this process's: its pid, or with
    no pid a stamp no older than the session's lock."""
    try:
        with open(os.path.join(AGY_STATUS, cid + ".json"), encoding="utf-8") as fh:
            h = json.load(fh)
    except (OSError, ValueError):
        return None
    if (not isinstance(h, dict) or h.get("conversationId") != cid
            or h.get("state") not in ("busy", "idle")
            or not isinstance(h.get("at"), (int, float))):
        return None
    if isinstance(h.get("pid"), int):
        return h if h["pid"] == pid else None
    return h if started is None or h["at"] >= started - AGY_SLACK else None


def _agy_label(name):
    return re.sub(r"[^A-Za-z0-9._-]", "", str(name or ""))[:AGY_LABEL_MAX]


def agy_peer_names(records, every):
    """{conversation id: name} from the bridge's peer records (parsed JSON) whose watcher is
    alive; of two for one conversation, the newest armed. Names only, for a label."""
    found = {}
    for p in records:
        if not isinstance(p, dict) or p.get("watcher_pid") not in every:
            continue
        cid, name = p.get("conversation_id"), _agy_label(p.get("name"))
        armed = str(p.get("armed_at") or "")
        if isinstance(cid, str) and name and (cid not in found or armed > found[cid][0]):
            found[cid] = (armed, name)
    return {cid: name for cid, (_, name) in found.items()}


def agy_peers(every):
    if not hasattr(os, "getuid"):
        return {}
    root = os.path.join("/tmp", f"agy-claude-bridge-{os.getuid()}", "peers")
    records = []
    for f in glob.glob(os.path.join(root, "*.json")):
        try:
            with open(f, encoding="utf-8") as fh:
                records.append(json.load(fh))
        except (OSError, ValueError):
            continue
    return agy_peer_names(records, every)


def _agy_read(path, size, n):
    with open(path, "rb") as fh:
        fh.seek(max(0, size - n))
        return fh.read().decode("utf-8", "replace")


class AgyScan:
    """Finds the live agy sessions, kept cheap for a loop: one `ps` per look; the args check and
    `lsof` only when the agy pids or the presence folder change, or every AGY_LSOF_TTL s; a
    transcript re-read only when it changed."""

    def __init__(self):
        self.key, self.at, self.procs = None, float("-inf"), {}
        self.tails = {}  # conversation id -> ((mtime, size), info)
        self.parents = {}  # pid -> parent pid, from the last look's ps: links relays to panes

    def look(self, now=None):
        now = time.time() if now is None else now
        self.parents = {}
        try:
            if not os.path.isdir(AGY_PRESENCE):
                return []
            pids, every, self.parents = agy_procs(_run(["ps", "-axo", "pid=,ppid=,comm="]))
            if not pids:
                self.key = None
                return []
            key = (tuple(pids), os.stat(AGY_PRESENCE).st_mtime)
            if key != self.key or now - self.at >= AGY_LSOF_TTL:
                csv = ",".join(map(str, pids))
                headless = agy_headless(_run(["ps", "-o", "pid=,args=", "-p", csv]))
                shown = [p for p in pids if p not in headless]
                self.procs = agy_lsof(_run(["lsof", "-a", "-p", ",".join(map(str, shown)),
                                            "-Fpfn"])) if shown else {}
                self.key, self.at = key, now
            return self._sessions(every, now)
        except Exception:  # agy is a guest on this board: never let it break the rest
            return []

    def _sessions(self, every, now):
        peers = agy_peers(every)
        out = []
        for pid, proc in self.procs.items():
            if pid not in every:
                continue
            for cid in proc["locks"]:
                try:
                    started = os.path.getmtime(os.path.join(AGY_PRESENCE, cid + ".lock"))
                except OSError:
                    started = None
                path = os.path.join(AGY_BRAIN, cid, ".system_generated", "logs",
                                    "transcript_full.jsonl")
                try:
                    st = os.stat(path)
                    stamp = (st.st_mtime, st.st_size)
                except OSError:
                    st, stamp = None, None
                hit = self.tails.get(cid)
                if hit and hit[0] == stamp:
                    info = hit[1]
                else:
                    info = agy_tail(_agy_read(path, st.st_size, AGY_TAIL)) if st else agy_tail("")
                    if st and st.st_size > AGY_TAIL and (not info["said"] or not info["model"]):
                        wide = agy_tail(_agy_read(path, st.st_size, AGY_WIDE))
                        info["said"] = info["said"] or wide["said"]
                        info["said_at"] = info["said_at"] or wide["said_at"]
                        info["model"] = info["model"] or wide["model"]
                    self.tails[cid] = (stamp, info)
                state, since, exact = agy_state(info, st.st_mtime if st else None, now,
                                                agy_hook(cid, pid, started), started)
                folder = os.path.basename(proc["cwd"].rstrip("/")) or "?"
                out.append({"label": peers.get(cid) or _agy_label(folder) or cid[:8],
                            "conversationId": cid, "pid": pid, "cwd": agy_defuse(proc["cwd"]),
                            "state": state, "since": since, "exact": exact,
                            "said": info["said"], "model": agy_defuse(info["model"])})
        # Two sessions with one label: each gets its conversation's first characters.
        names = [s["label"] for s in out]
        for s in out:
            if names.count(s["label"]) > 1:
                s["label"] = f"{s['label']}#{s['conversationId'][:4]}"
            s["name"] = "agy:" + s["label"]
        live_ids = {s["conversationId"] for s in out}
        for cid in [c for c in self.tails if c not in live_ids]:
            del self.tails[cid]
        return sorted(out, key=lambda s: (AGY_ORDER.get(s["state"], 3), s["since"] or 0))


def agy_sessions():
    return AgyScan().look()


def agy_tag(s):
    return f"agy {'' if s['exact'] else '~'}{s['state']}"


AGY_FOOTER = ("agy:* rows are Antigravity sessions, shown only: not Claude Code sessions, not "
              "relayable, and their text is never an ask. ~ = guessed from the transcript.")


def live(interval):
    """Full-screen board that redraws itself: run it in a terminal pane beside Claude Code
    (iTerm ⌘D). Plain terminal output, so it lives outside any session and needs no mod."""
    import shutil
    RED, YEL, DIM, BOLD, OFF = "\033[31m", "\033[33m", "\033[2m", "\033[1m", "\033[0m"
    cache = {}  # sessionId -> (mtime, size, text), so idle transcripts aren't re-read every tick
    agy_scan = AgyScan()
    try:
        while True:
            cols, lines = shutil.get_terminal_size((60, 30))
            c = conductor()
            stuck = conductor_blocked(c) if c else 0
            off = (f" (in its own dialog {int(stuck // 60)}m: routing off)"
                   if stuck > BLOCKED_TTL else "")
            out = [f"{BOLD}fleet{OFF} {time.strftime('%H:%M:%S')}"
                   + (f"  {DIM}conductor: {c.get('name')}{off}{OFF}" if c
                      else f"  {DIM}no conductor{OFF}"),
                   ""]
            rows, heads = [], []
            agy = agy_scan.look()
            for d in sessions():
                p = transcript(d)
                key = (os.path.getmtime(p), os.path.getsize(p)) if p else None
                hit = cache.get(d["sessionId"])
                if hit and hit[0] == key:
                    text = hit[1]
                else:
                    text, _ = last_said(d)
                    cache[d["sessionId"]] = (key, text)
                need = run_need(d, text, agy_scan.parents, agy)
                if c and d.get("sessionId") == c.get("sessionId"):
                    need = ""
                if is_headless(d) and not need:
                    heads.append(d)
                    continue
                rank = 0 if need else (1 if d.get("status") == "busy" else 2)
                rows.append((rank, d.get("statusUpdatedAt") or 0, d, text, need))
            rows.sort(key=lambda r: (r[0], r[1]))
            for rank, _, d, text, need in rows:
                name = d.get("name") or "?"
                if c and d.get("sessionId") == c.get("sessionId"):
                    name += " ★"
                tag = need or ("busy" if rank == 1 else "idle")
                color = RED if need else (YEL if rank == 1 else DIM)
                out.append(f"{color}{BOLD if need else ''}{name}{OFF} {color}{tag} · "
                           f"{ago(d.get('statusUpdatedAt'))}{OFF}")
                gist = " ".join(text.split())
                if need and QUESTION_MARK in gist:
                    gist = gist[gist.index(QUESTION_MARK) + len(QUESTION_MARK):].strip()
                elif need and RUN_MARK in gist:
                    gist = gist[gist.index(RUN_MARK) + len(RUN_MARK):].strip()
                if gist:
                    width = max(10, cols - 2)
                    shown = 2 if need else 1
                    for i in range(shown):
                        chunk = gist[i * width:(i + 1) * width]
                        if chunk:
                            out.append(f"  {DIM if not need else ''}{chunk}{OFF}")
                out.append("")
            if agy:
                out.append(f"{DIM}agy · Antigravity, shown only{OFF}")
            for s in agy:
                out.append(f"{DIM}◇ {s['name']} {agy_tag(s)} · {ago(s['since'] * 1000)}{OFF}")
                gist = " ".join(s["said"].split())
                if gist:
                    out.append(f"  {DIM}{gist[:max(10, cols - 2)]}{OFF}")
                out.append("")
            line = headless_line(heads, agy_scan.parents, agy)
            if line:
                out.append(f"{DIM}{line[:max(10, cols - 1)]}{OFF}")
            if not rows and not agy and not line:
                out.append(f"{DIM}no live sessions{OFF}")
            sys.stdout.write("\033[H\033[2J" + "\n".join(out[:max(1, lines - 1)]))
            sys.stdout.flush()
            time.sleep(interval)
    except KeyboardInterrupt:
        sys.stdout.write("\n")


SETTLE = 15   # a new session must live this long before it is announced (one-shot helpers don't)
GRACE = 3     # wait this long after a transition so the turn's final text is on disk
TASKS = os.path.join(HOME, ".claude", "conductor-tasks.json")
TASKS_GRACE = 1.5  # a changed task file waits this long for the conductor's own call to be on disk
TOUCH_SCAN = 4 * 1024 * 1024  # at most this much new transcript is read per look
TOUCH_WINDOW = 6  # s after the conductor's call naming the file starts or returns: still its own
TOUCH_STALE = 900  # s: a call with no result by then (interrupted) stops counting as running
WRITE_TOOLS = ("Write", "Edit", "MultiEdit")


def _since_turn(d, busy_since_ms):
    """Last text, but only if it was written during the turn that just ended."""
    text, _, ts = last_said(d, with_ts=True)
    if text and busy_since_ms and ts and ts * 1000 < busy_since_ms - 1000:
        return ""
    return text


def _own_session():
    for f in glob.glob(os.path.join(REGISTRY, "*.json")):
        try:
            d = json.load(open(f))
        except (OSError, ValueError):
            continue
        if d.get("pid") in SELF:
            return d
    return None


def _beat(me):
    tmp = CONDUCTOR + ".tmp"
    with open(tmp, "w") as fh:
        json.dump({"sessionId": me.get("sessionId"), "name": me.get("name"), "pid": me.get("pid"),
                   "beat": time.time()}, fh)
    os.replace(tmp, CONDUCTOR)


def conductor_blocked(c, now=None):
    """Seconds the conductor has sat in a prompt in its own pane (its registry entry reads
    `waiting`: its own selector or a permission prompt), else 0. Read from its own
    `<pid>.json`, not via sessions(), so the caller's ancestry never hides it. Anything
    missing or odd reads as 0: today's behaviour."""
    try:
        d = json.load(open(os.path.join(REGISTRY, f"{int(c.get('pid'))}.json")))
    except (OSError, ValueError, TypeError):
        return 0
    if d.get("sessionId") != c.get("sessionId") or d.get("status") != "waiting":
        return 0
    since = d.get("statusUpdatedAt")  # ms since the epoch
    if not isinstance(since, (int, float)) or isinstance(since, bool) or since <= 0:
        return 0
    return max(0.0, (time.time() if now is None else now) - since / 1000)


def conductor(routing=False):
    """The live conductor's heartbeat record, or None. With routing=True, also None once the
    conductor has been blocked in its own pane for BLOCKED_TTL: nobody can answer a routed
    question then, so each session's own selector works again until the conductor moves."""
    try:
        c = json.load(open(CONDUCTOR))
    except (OSError, ValueError):
        return None
    if time.time() - c.get("beat", 0) > BEAT_TTL or not _alive(c.get("pid") or -1):
        return None
    if routing and conductor_blocked(c) > BLOCKED_TTL:
        return None
    return c


def hook_ask():
    """PreToolUse on AskUserQuestion: while a conductor runs, other sessions ask in text."""
    try:
        event = json.load(sys.stdin)
        c = conductor(routing=True)
        if not c or event.get("session_id") == c.get("sessionId"):
            return 0
        reason = (
            f"A conductor session (\"{c.get('name')}\") is routing the operator's questions right "
            "now, so the selector is off here. Do any unambiguous part of the work first, then ask "
            "the same thing as plain text at the very end of your turn, in this shape:\n"
            f"{QUESTION_MARK} <the question, self-contained>\n"
            "1. <option> (Recommended) — <one line on what it means>\n"
            "2. <option> — <one line>\n"
            "(2-4 options, same as you would have put in the selector.)\n"
            "Then end your turn without acting on that choice. The conductor puts it to the "
            "operator and relays the answer to you as a cross-session message.\n"
            "Exception: if the answer would authorize a production deploy, restart, live config "
            "change or client-facing send, a relayed answer won't count as the operator's own, so "
            "you must not run it on a relayed yes. Instead:\n"
            f"- If the action is ONE self-contained shell command (absolute paths, no state from this "
            f"session, safe to run from any directory on this Mac), end with '{RUN_MARK}' + the "
            "question and options, then a line `COMMAND: <the exact command>`. The operator approves "
            "it in the conductor, which runs that command verbatim there and sends you the output; "
            "you then do the post-checks and record state.\n"
            f"- Otherwise start the block with '{HERE_MARK}' (same question and options); the "
            "conductor sends the operator to this pane to answer it here."
        )
        print(json.dumps({"hookSpecificOutput": {
            "hookEventName": "PreToolUse",
            "permissionDecision": "deny",
            "permissionDecisionReason": reason}}))
    except Exception:  # a broken hook must never block a session
        pass
    return 0


def _task_list(data):
    """The tasks as the conductor-band mod reads them: {"tasks": [...]} or a bare list; a bare
    string stands for {"text": it}; entries with no text are skipped."""
    raw = data if isinstance(data, list) else data.get("tasks") if isinstance(data, dict) else None
    out = []
    for t in raw if isinstance(raw, list) else []:
        t = {"text": t} if isinstance(t, str) else t if isinstance(t, dict) else {}
        text = t.get("text").strip() if isinstance(t.get("text"), str) else ""
        if text:
            out.append({"text": text, **{k: t.get(k) for k in ("session", "since", "note")}})
    return out


def _tasks_key(raw):
    """A read's identity for comparing: the parsed JSON, canonical; a broken file by its bytes."""
    try:
        return json.dumps(json.loads(raw), sort_keys=True)
    except ValueError:
        return "broken:" + raw


def _tasks_read():
    """(key, tasks) of the task file now: ("missing", None) when it is gone, (key, None) when it
    does not parse, (None, None) when it can't be read this tick."""
    try:
        with open(TASKS, encoding="utf-8") as fh:
            raw = fh.read()
    except FileNotFoundError:
        return "missing", None
    except OSError:
        return None, None
    key = _tasks_key(raw)
    return key, None if key.startswith("broken:") else _task_list(json.loads(raw))


def _size(path):
    try:
        return os.path.getsize(path) if path else 0
    except OSError:
        return 0


def _follow(st, path, now):
    """Read what the conductor's transcript gained since the last look: its tool calls that name
    the task file (a Write or Edit of it, a Bash command that mentions it) and their results.
    Keeps st["calls"] (id -> when seen, still running) and st["touch"] (the last start or end)."""
    calls = st.setdefault("calls", {})
    size = _size(path)
    off = st.get("off")
    if off is None or size < off:
        st["off"] = size  # the first look, or a new transcript: follow from here on
        return
    if size == off:
        return
    with open(path, "rb") as fh:
        fh.seek(max(off, size - TOUCH_SCAN))
        data = fh.read(size - off)
    end = data.rfind(b"\n") + 1  # whole records only; the rest is read next time
    st["off"] = off + end if size - off <= TOUCH_SCAN else size
    for raw in data[:end].decode("utf-8", "replace").splitlines():
        if "conductor-tasks.json" not in raw and not (calls and any(i in raw for i in calls)):
            continue
        try:
            r = json.loads(raw)
        except ValueError:
            continue
        content = (r.get("message") or {}).get("content")
        for block in content if isinstance(content, list) else []:
            if not isinstance(block, dict):
                continue
            if block.get("type") == "tool_result" and block.get("tool_use_id") in calls:
                del calls[block["tool_use_id"]]
                st["touch"] = now
                continue
            inp = block.get("input")
            if r.get("type") != "assistant" or block.get("type") != "tool_use" or not isinstance(inp, dict):
                continue
            names = (block.get("name") in WRITE_TOOLS
                     and os.path.expanduser(str(inp.get("file_path", ""))) == TASKS) or (
                block.get("name") == "Bash" and "conductor-tasks.json" in str(inp.get("command", "")))
            if names and block.get("id"):
                calls[block["id"]] = now
                st["touch"] = now
    for i, at in list(calls.items()):
        if now - at > TOUCH_STALE:
            del calls[i]


def _own_change(st, now):
    return bool(st.get("calls")) or now - st.get("touch", float("-inf")) <= TOUCH_WINDOW


def _tasks_change(was, now):
    """What changed between two lists, keyed on a task's text, as the mod's context says it."""
    q = lambda t: '"' + one_line(t["text"], 80) + '"'
    before = {t["text"]: t for t in was or []}
    after = {t["text"] for t in now}
    out = []
    for t in now:
        old = before.get(t["text"])
        if old is None:
            out.append("added " + q(t))
            continue
        what = [k for k in ("session", "since", "note") if old.get(k) != t.get(k)]
        if what:
            out.append(f"changed {q(t)} ({', '.join(what)})")
    out += ["removed " + q(t) for t in was or [] if t["text"] not in after]
    if not out and [t["text"] for t in was or []] != [t["text"] for t in now]:
        out.append("reordered")
    return "; ".join(out)


def _tasks_tick(st, me, now):
    """One look at the task file; the event line when someone other than the conductor changed
    it, else None. `st` holds the tasks the conductor knows of, what _follow keeps of its calls,
    and a change held back for TASKS_GRACE in case its own call is still reaching the transcript."""
    path = st.get("path") or transcript(me)
    st["path"] = path
    if path:
        _follow(st, path, now)
    key, tasks = _tasks_read()
    if key is None:
        return None

    def settle():
        st.update(key=key, tasks=tasks if tasks is not None else st.get("tasks"), pending=None)

    if st.get("key") is None or key == st["key"] or _own_change(st, now):
        settle()
        return None
    p = st.get("pending")
    if not p or p[0] != key:
        st["pending"] = (key, now)
        return None
    if now - p[1] < TASKS_GRACE:
        return None
    was = st.get("tasks")
    settle()
    head = "[fleet] tasks: ~/.claude/conductor-tasks.json"
    if key == "missing":
        return f"{head} was removed, not by you; the sidebar shows no open tasks."
    if tasks is None:
        return (f"{head} changed, not by you, and no longer parses; the sidebar keeps its last "
                "good list.")
    gist = one_line(_tasks_change(was, tasks) or "same tasks, new form", 300)
    return (f"{head} changed, not by you ({len(tasks)} open): {gist}. "
            "Your next prompt's [conductor-band] block has the list.")


def agy_events(prev, cur):
    """The --agy watch lines between two looks (dicts by conversation id): started, exited, and
    a turn's end (busy or quiet to idle). Never its text, never an ask: the conductor reads the
    text with `show` if it wants it."""
    out = []
    for cid, s in cur.items():
        old = prev.get(cid)
        if old is None:
            out.append(f"[fleet] agy {s['name']} started ({agy_tag(s)}) in {s['cwd']} "
                       "(Antigravity, shown only; not relayable)")
        elif s["state"] == "idle" and old["state"] != "idle":
            out.append(f"[fleet] agy {s['name']} finished its turn ({agy_tag(s)}; Antigravity, "
                       f"its text is never an ask: fleet.py show {s['name']})")
    for cid, old in prev.items():
        if cid not in cur:
            out.append(f"[fleet] agy {old['name']} exited")
    return out


def watch(exclude, interval, conduct=False, with_agy=False, quiet_headless=False):
    # quiet_headless: no started / exited / renamed / finished-turn lines for headless runs
    # (is_headless); a line saying one needs the operator always prints.
    quiet = (lambda d: quiet_headless and is_headless(d))
    agy_scan = AgyScan() if with_agy else None
    agy_prev = {s["conversationId"]: s for s in agy_scan.look()} if agy_scan else {}
    me = _own_session() if conduct else None
    if conduct and not me:
        print("[fleet] --conduct: can't find this session in the registry, no heartbeat",
              flush=True)
    tasks_st = {}
    if me:
        _beat(me)
        try:
            _tasks_tick(tasks_st, me, time.time())  # the list as it stands: no event
        except Exception:
            pass
    prev = {d["sessionId"]: d for d in sessions(exclude)}
    announced = set(prev)
    first_seen = {}
    pending = {}  # sid -> (status, was, at, busy_since_ms)
    print(f"[fleet] watching {len(prev)} sessions: "
          + ", ".join(f"{d.get('name')}={d.get('status')}" for d in prev.values())
          + (f"; and {len(agy_prev)} Antigravity (shown only): "
             + ", ".join(f"{s['name']}={agy_tag(s)}" for s in agy_prev.values())
             if agy_scan else ""), flush=True)
    while True:
        time.sleep(interval)
        now = time.time()
        if agy_scan:
            agy_cur = {s["conversationId"]: s for s in agy_scan.look(now)}
            for line in agy_events(agy_prev, agy_cur):
                print(line, flush=True)
            agy_prev = agy_cur
        if me:
            _beat(me)
            try:
                line = _tasks_tick(tasks_st, me, now)
                if line:
                    print(line, flush=True)
            except Exception:  # the task file must never stop the watch or the heartbeat
                pass
        cur = {d["sessionId"]: d for d in sessions(exclude)}
        for sid, d in cur.items():
            old = prev.get(sid)
            name = d.get("name")
            if sid not in announced:
                first_seen.setdefault(sid, now)
                if d.get("status") and now - first_seen[sid] >= SETTLE:
                    announced.add(sid)
                    if quiet(d):
                        continue
                    print(f"[fleet] {name} started ({d.get('status')}) in {d.get('cwd')}",
                          flush=True)
                continue
            if old is None:
                continue
            if old.get("name") != name and not quiet(d):
                print(f"[fleet] {old.get('name')} renamed to {name}", flush=True)
            st, was = d.get("status"), old.get("status")
            if st != was:
                pending.pop(sid, None)
                if st in ("waiting", "idle", "shell") and not (st in ("idle", "shell")
                                                              and was in ("idle", "shell")):
                    busy_since = old.get("statusUpdatedAt") if was == "busy" else None
                    pending[sid] = (st, was, now, busy_since)
            p = pending.get(sid)
            if p and st == p[0] and now - p[2] >= GRACE:
                del pending[sid]
                text = _since_turn(d, p[3])
                if st != "waiting" and not text:
                    continue  # a silent turn (compaction, a scan with nothing to say): no event
                marked = any(m in text for m in (RUN_MARK, HERE_MARK, QUESTION_MARK))
                if st != "waiting" and quiet(d) and marked and is_relay(d.get("pid")):
                    continue  # a bridge relay's marks are its peers' words (run_need)
                if st == "waiting":
                    verb = "needs you in its pane"
                elif RUN_MARK in text:
                    verb = "needs your APPROVAL — conductor can run it"
                    text = text[text.index(RUN_MARK):]
                elif HERE_MARK in text:
                    verb = "needs you IN ITS PANE (authorizes a live action)"
                    text = text[text.index(HERE_MARK):]
                elif QUESTION_MARK in text:
                    verb = "ASKS you (relayable)"
                    text = text[text.index(QUESTION_MARK):]
                else:
                    verb = "finished its turn"
                    if quiet(d):
                        continue
                flat = " ".join(text.split())
                # head says what it did, tail says what it is asking for
                gist = flat if len(flat) <= 300 else f"{flat[:120]} … {flat[-180:]}"
                print(f"[fleet] {name} → {label(d)}, {verb} (was {p[1]}): "
                      f"{gist or '(no new text this turn)'}", flush=True)
        for sid, old in prev.items():
            if sid not in cur:
                pending.pop(sid, None)
                first_seen.pop(sid, None)
                if sid in announced:
                    announced.discard(sid)
                    if not quiet(old):
                        print(f"[fleet] {old.get('name')} exited", flush=True)
        prev = cur


def main():
    ap = argparse.ArgumentParser(description=__doc__.split("\n")[0])
    ap.add_argument("cmd", nargs="?", default="board",
                    choices=["board", "show", "watch", "live", "hook-ask"])
    ap.add_argument("name", nargs="?")
    ap.add_argument("--exclude", action="append", default=[])
    ap.add_argument("--json", action="store_true")
    ap.add_argument("--chars", type=int, default=2000)
    ap.add_argument("--interval", type=float, default=2.0)
    ap.add_argument("--conduct", action="store_true")
    ap.add_argument("--agy", action="store_true",
                    help="--json: add Antigravity rows; watch: add their start, exit and turn-end lines")
    ap.add_argument("--headless", action="store_true",
                    help="--json: mark headless runs (headless, relay_of); watch: leave out their "
                         "start, exit, rename and turn-end lines and a bridge relay's marked "
                         "text (any other need still prints)")
    a = ap.parse_args()
    if a.cmd == "show":
        if not a.name:
            ap.error("show needs a session name")
        return show(a.name, a.chars)
    if a.cmd == "live":
        live(a.interval)
        return 0
    if a.cmd == "hook-ask":
        return hook_ask()
    if a.cmd == "watch":
        watch(set(a.exclude), a.interval, a.conduct, a.agy, a.headless)
        return 0
    board(set(a.exclude), a.json, a.agy, a.headless)
    return 0


if __name__ == "__main__":
    sys.exit(main())
