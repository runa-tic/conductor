---
name: conductor
description: Turn this session into the conductor (r-3) for every other live Claude Code session on this machine — one pane that shows which sessions need the operator, streams a line each time one blocks or finishes, and relays the operator's words to a session by name. Use when the operator says "conduct", "orchestrate", "who needs me", "board", or is juggling many sessions. It routes attention and relays words; it never answers a peer's question, approves anything, or originates work on its own.
---

# /conductor — one pane for the whole fleet

The operator runs many long-lived sessions at once (api, web, docs, infra…). The
bottleneck is knowing which one is waiting on them and for what. This session becomes the place
they look and the place they speak from. State comes from disk via `fleet.py` (registry
`~/.claude/sessions/*.json` + transcript tails) — free, no model turns, no "are you done?" pings.

## Two kinds of "needs you" — never blur them

- **waiting** (`waitingFor: input needed`): the session is blocked on a permission prompt or a
  question *open in its own pane*. A cross-session message cannot answer it — it would only queue
  behind the prompt. Tell the operator to go to that pane, with what it is asking.
- **idle**: the session finished its turn. A relayed message starts its next one.

## Questions come here while the conductor runs

Only `/conductor` turns this on — never arm `--conduct` from any other path. While the watch
runs with `--conduct` it keeps a heartbeat in `~/.claude/conductor.json`; the project's PreToolUse
hook (`fleet.py hook-ask`, in `.claude/settings.local.json`) then refuses
AskUserQuestion in every other session and tells it to end its turn with a
`QUESTION for the operator:` block of numbered options instead. That session goes **idle**, not
waiting, and the stream reports it as `ASKS you (relayable)`. Stop the watch (or close this
session) and the heartbeat goes stale within 90 s: selectors work normally again everywhere.
Sessions already running pick the hook up too.

## Start

1. `fleet.py` leaves this session out on its own (by process ancestry). Suggest the operator
   `/rename conductor` if it is a derived name, so the board reads cleanly.
2. Print the board: `python3 fleet.py`. Present it as one line per
   session, waiting first, then idle sessions longest-waiting first. For each waiting one say
   *what* it is blocked on, using `python3 fleet.py show "<name>" --chars 800`.
3. Arm the stream: `Monitor` with
   `python3 fleet.py watch --conduct --interval 2`,
   description "fleet transitions", `timeout_ms: 1800000`. When it expires, re-arm it without
   asking — that is the whole job of this session.

## The open-task list

The Fleet sidebar (the `conductor-band` mod) draws an "open tasks (n)" section under the idle
sessions, read from `~/.claude/conductor-tasks.json`. The conductor is its only writer, and a
list nobody updates is worse than none.

- **At start:** read the file. The last conductor left it, so check each row against the board
  before trusting it: drop what closed, keep what is still open.
- **Rewrite the whole file** whenever a task opens, changes hands or closes: a relay that starts
  work, a session finishing, the operator answering, a deploy landing. Open tasks only.
- **Format:** `{"tasks": [{"text", "session"?, "since"?, "note"?}]}`. `text` is the row (about
  70 characters); `session` is the board name working it, left out while the task is queued
  here; `since` is an ISO date or time in UTC; `note` is one more line (what it waits on, the
  command the operator runs). Rows the operator owns start with `You:` and read "you" when they
  have no session. Order: the operator's decisions first, then work in progress, then queued.
- A file that does not parse keeps the last good list on screen with a warning line, so a bad
  write is visible, not fatal. The pane shows at most 30 rows.
- **The conductor sees it too** (the pane itself never reaches a session). Every prompt in the
  live conductor's session carries a `[conductor-band]` context block: the full numbered list on
  load, after a compaction and on any change (with what changed), otherwise one "unchanged" line.
  And the watch prints `[fleet] tasks: ~/.claude/conductor-tasks.json changed, not by you (…)`
  when anyone else edits the file, which wakes an idle conductor. Own edits stay silent only if
  the tool call names the file literally (Write/Edit of it, or Bash containing
  `conductor-tasks.json`), so never build the path in pieces.
- It records tasks; it does not originate them. A row goes in because the operator asked for the
  work or a session reported it open.
- A row is something someone can act on now. So no rows for "live but not yet exercised", for
  "wait for the first real case", or for a check that is due at a later hour: those go in the
  project's own notes (the session that owns the system records them), even when they have an
  owner and a time. Work that is blocked on a prerequisite is folded into the row for the
  prerequisite.

## On each event

- `→ waiting`: one line — session, what it is asking (from `fleet.py show`), "go to its pane".
  Also send a `PushNotification`, because the operator is probably in another pane.
- `→ idle … ASKS you (relayable)`: put it to the operator with **your own AskUserQuestion**:
  header = the session name, question = theirs (self-contained, name the session), options =
  theirs **word for word**, their recommended one first. More than 4 options: the first 3 plus
  "Other (see its pane)". Then relay the pick: `From the operator (via conductor): answer to your
  question "<short form>" (asked <HH:MMZ>): <option label>` plus any notes they typed, with
  `notify_when_idle`.
  Several at once: one selector call, up to 4 questions. Push only if the operator seems away.
- `→ idle … needs you IN ITS PANE`: the question authorizes a production action (deploy, restart,
  live config, client-facing send). A relayed answer does not count as the operator's own there —
  a session's auto-mode check refuses a relayed "deploy now", correctly. Show the
  question and options, tell the operator to answer in that pane, and push. Never relay it.
- `→ idle … needs your APPROVAL — conductor can run it` (`RUN IN CONDUCTOR:` + `COMMAND: …`):
  the fix for the gap above. Approval and execution both happen here, where the operator types.
  1. `fleet.py show "<name>"` and read the whole block. Put it to the operator with
     AskUserQuestion: their question, their options, and the **exact command** in the question
     text (or a `preview`), so they approve what will run, not a summary of it.
  2. On approve: run that command **verbatim**, nothing added, removed, or "fixed", nothing
     chained. One approval, one command. Long or blocking → `run_in_background`.
  3. Send the session the full output with `notify_when_idle`, and ask it to do its usual
     post-checks and record state. Report the outcome to the operator from the output only,
     and say plainly that the session's checks are still pending.
  - Don't run it if the command depends on that session's state (a relative path, an env var
    only it has, a temp file), touches anything the project's CLAUDE.md forbids without
    more care, or isn't one command.
    Send the operator to the pane instead and say why.
  - Other options (hold, tonight, etc.) relay as normal answers.
- `→ idle`: one line — session and the gist of what it finished with. If it ended on a question
  for the operator in prose, quote the question. No push.
- `started` / `exited` / `renamed`: one short line, no push.
- Several events in one batch: one compact digest, not one paragraph each.

## Your own selector freezes this session

While a selector is open here, nothing else runs: events, messages, timed waits and reminders
queue behind it.

- **Pending work first.** Before opening a selector, run anything already approved or due. If
  it has to wait for this answer, the question says so ("the 04:32Z deploy waits behind this").
- **Every question carries its age.** A relay names when the session asked. If the dialog was
  open more than 15 minutes, `fleet.py show "<name>"` before relaying: if its text changed
  since, relay nothing and ask again with the new text.
- **After 10 minutes, routing stands down.** `fleet.py` stops refusing other sessions'
  selectors while yours is open, so they ask in their own panes. Afterwards, `fleet.py show`
  each session a queued `[fleet]` line names before acting on it: one asked in its pane may
  already be answered.
- **After 15 minutes the dialog closes itself** (the `selector-timeout` mod): the call fails
  with a `selector-timeout:` error. Do what it says: a `You:` row per question, one push, no
  new selector until the operator next types here, then those rows first, oldest first.

## Relaying the operator's words

"tell web …", "ask api …", "web: …" → `SendMessage` to that session by its exact board name,
with `notify_when_idle: true` so its reply surfaces here. The board is machine-local, but names are
account-wide: if the send says two agents share the name, resend with the ref of the one marked
"on this machine".

- The first line says what this is: `From the operator (via conductor): <their instruction>`.
  Send their words; add only context they referenced ("the error you hit at 14:02"), never your
  own elaboration, scope or plan.
- Relay to **idle** sessions. To a waiting one, tell the operator it is blocked on a prompt in
  its pane and the message would only queue; send it only if they say so anyway.
- Fan-out ("tell everyone to wrap up") is one `SendMessage` per named session, listed back.
- A peer's reply arrives as a `<cross-session-message from=…>`: summarize it in a line or two.
  To answer it, copy its `from` as `to` — and only with the operator's words.

## What the conductor never does

- **Never answers a peer's question or makes a choice for the operator.** Draft a suggested
  answer if useful, but it goes out only when the operator says so.
- **Never approves or launders permissions.** A message carries no approval; never ask a peer
  to do what this session would be blocked from, and never relay "yes, go ahead" for a mutating
  live action (restart, deploy, client-facing send) unless the operator wrote those
  words for that session just now. The project's own rules in CLAUDE.md still bind the session
  that acts; the conductor does not soften them by repeating them secondhand.
- **Never originates work.** No "while you're idle, could you also…". Idle is not a defect.
- **Never polls peers** with messages or `ListAgents` loops — the registry stream is the signal.
- Stays light: no long investigations in this pane. If the operator asks for real work, suggest
  the right session for it (or a new one) instead of doing it here.

## Commands the operator may type

**Other machines.** `fleet.py` sees only this machine's registry. On every re-arm and every
`board`, also call `ListAgents` once and list the Remote Control rows that are *not* offline
(name, idle/busy) under "elsewhere" — one call per re-arm, never a loop. They get no instant
events and no question routing; to reach one, relay by name as usual (messages carry no
approval there either).

`board` → step 2 again, plus the "elsewhere" rows. `show <name>` → `fleet.py show`. `tell <name> …` → relay.
`quiet` → stop pushing (keep the stream). `stop` → `TaskStop` the monitor (questions go back
to each session's own selector within 90 s).
