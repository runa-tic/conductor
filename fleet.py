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
e.g. the conductor closed) → the hook is a no-op and selectors work as normal.

Usage:
  fleet.py [--exclude NAME ...] [--json]     # board: waiting first, then idle (longest first), busy
  fleet.py show NAME [--chars N]             # one session's status + its last assistant text
  fleet.py watch [--exclude NAME ...] [--interval S]
                                             # one line per transition into waiting/idle, per
                                             # session start/exit — the Monitor event stream
  fleet.py watch --conduct                   # same, and hold the conductor heartbeat
  fleet.py live [--interval S]               # self-redrawing board for a pane beside Claude Code
  fleet.py hook-ask                          # PreToolUse hook for AskUserQuestion (stdin JSON)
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


def board(exclude, as_json):
    rows = sorted(sessions(exclude),
                  key=lambda d: (ORDER.get(d.get("status"), 3), d.get("statusUpdatedAt") or 0))
    data = []
    for d in rows:
        text, tool = last_said(d)
        data.append({"name": d.get("name"), "status": d.get("status"),
                     "waitingFor": d.get("waitingFor"), "for": ago(d.get("statusUpdatedAt")),
                     "cwd": d.get("cwd"), "last_tool": tool, "last_said": text})
    if as_json:
        print(json.dumps(data, ensure_ascii=False, indent=1))
        return
    if not data:
        print("no live sessions")
        return
    w = max(len(r["name"] or "") for r in data)
    for r, d in zip(data, rows):
        print(f"{(r['name'] or '?'):<{w}}  {label(d):<24} {r['for']:>6}  "
              f"{one_line(r['last_said'], 110) or '(no text yet)'}")


def show(name, chars):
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


def live(interval):
    """Full-screen board that redraws itself: run it in a terminal pane beside Claude Code
    (iTerm ⌘D). Plain terminal output, so it lives outside any session and needs no mod."""
    import shutil
    RED, YEL, DIM, BOLD, OFF = "\033[31m", "\033[33m", "\033[2m", "\033[1m", "\033[0m"
    cache = {}  # sessionId -> (mtime, size, text), so idle transcripts aren't re-read every tick
    try:
        while True:
            cols, lines = shutil.get_terminal_size((60, 30))
            c = conductor()
            out = [f"{BOLD}fleet{OFF} {time.strftime('%H:%M:%S')}"
                   + (f"  {DIM}conductor: {c.get('name')}{OFF}" if c else f"  {DIM}no conductor{OFF}"),
                   ""]
            rows = []
            for d in sessions():
                p = transcript(d)
                key = (os.path.getmtime(p), os.path.getsize(p)) if p else None
                hit = cache.get(d["sessionId"])
                if hit and hit[0] == key:
                    text = hit[1]
                else:
                    text, _ = last_said(d)
                    cache[d["sessionId"]] = (key, text)
                need = need_of(d, text)
                if c and d.get("sessionId") == c.get("sessionId"):
                    need = ""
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
            if not rows:
                out.append(f"{DIM}no live sessions{OFF}")
            sys.stdout.write("\033[H\033[2J" + "\n".join(out[:max(1, lines - 1)]))
            sys.stdout.flush()
            time.sleep(interval)
    except KeyboardInterrupt:
        sys.stdout.write("\n")


SETTLE = 15   # a new session must live this long before it is announced (one-shot helpers don't)
GRACE = 3     # wait this long after a transition so the turn's final text is on disk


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


def conductor():
    """The live conductor's heartbeat record, or None."""
    try:
        c = json.load(open(CONDUCTOR))
    except (OSError, ValueError):
        return None
    if time.time() - c.get("beat", 0) > BEAT_TTL or not _alive(c.get("pid") or -1):
        return None
    return c


def hook_ask():
    """PreToolUse on AskUserQuestion: while a conductor runs, other sessions ask in text."""
    try:
        event = json.load(sys.stdin)
        c = conductor()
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


def watch(exclude, interval, conduct=False):
    me = _own_session() if conduct else None
    if conduct and not me:
        print("[fleet] --conduct: can't find this session in the registry, no heartbeat",
              flush=True)
    if me:
        _beat(me)
    prev = {d["sessionId"]: d for d in sessions(exclude)}
    announced = set(prev)
    first_seen = {}
    pending = {}  # sid -> (status, was, at, busy_since_ms)
    print(f"[fleet] watching {len(prev)} sessions: "
          + ", ".join(f"{d.get('name')}={d.get('status')}" for d in prev.values()), flush=True)
    while True:
        time.sleep(interval)
        now = time.time()
        if me:
            _beat(me)
        cur = {d["sessionId"]: d for d in sessions(exclude)}
        for sid, d in cur.items():
            old = prev.get(sid)
            name = d.get("name")
            if sid not in announced:
                first_seen.setdefault(sid, now)
                if d.get("status") and now - first_seen[sid] >= SETTLE:
                    announced.add(sid)
                    print(f"[fleet] {name} started ({d.get('status')}) in {d.get('cwd')}",
                          flush=True)
                continue
            if old is None:
                continue
            if old.get("name") != name:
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
        watch(set(a.exclude), a.interval, a.conduct)
        return 0
    board(set(a.exclude), a.json)
    return 0


if __name__ == "__main__":
    sys.exit(main())
