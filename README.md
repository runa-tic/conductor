# conductor

One Claude Code session that watches every other live session on the machine and is where you
speak from. When you run many long sessions at once, the bottleneck is knowing which one is
waiting on you and for what. The conductor shows that on one board, streams a line each time a
session blocks or finishes, and passes your words to a session by name.

It routes attention and relays words. It never answers another session's question, never
approves anything on your behalf, and never starts work on its own.

## Pieces

- `fleet.py` — the board. Reads Claude Code's session registry (`~/.claude/sessions/*.json`) and
  transcript tails from disk, so it costs no model turns and sends no "are you done?" messages.
  `fleet.py` prints the board, `show NAME` prints one session's status and last words,
  `watch` emits one line per transition, `live` redraws the board in a terminal pane, and
  `hook-ask` is the hook described below. Standard library only.
- `skill/conductor/SKILL.md` — the `/conductor` skill: print the board, arm a monitor on
  `fleet.py watch --conduct`, keep the open-task list, handle each kind of event, relay by name.
- `mods/conductor-band/` — a Claude Code mod that draws a one-line band above the prompt naming
  the sessions that need you. In the conductor's fullscreen layout it docks two panes: Fleet, a
  box per session with what it is doing now and the open tasks below, and Usage, with plan
  limits and 30 days of use at API prices. `/fleet` and `/fleet-usage` open or close them in any
  session. It reads the same files as `fleet.py`.
- `mods/selector-timeout/` — a mod that closes the conductor's own question dialog after 15
  minutes unanswered, so a forgotten one cannot freeze the conductor. Other sessions are left
  alone.
- `mods/.claude-plugin/marketplace.json` lists both mods as a local marketplace, `local-mods`.

## Two kinds of "needs you"

- **waiting**: the session is blocked on a permission prompt or a question open in its own
  pane. A message from another session cannot answer it, so the conductor sends you there.
- **idle**: the session finished its turn. A relayed message starts its next one.

Two other kinds of session are shown apart:

- **Headless runs** (`claude -p`, the Agent SDK) share one line at the end of the board, unless
  one needs you. `watch --headless` leaves out their routine lines.
- **Antigravity (`agy`) sessions** are listed as `agy:<name>`, shown only: never relayed to, never
  counted as needing you. `watch --agy` adds their start, exit and end-of-turn lines. Their state
  is a guess from the transcript, marked `~`, unless a hook of yours writes
  `~/.claude/fleet-agy/status/<conversation id>.json`. That hook is not in this repo.

## Question routing

While `fleet.py watch --conduct` runs, it keeps a heartbeat in `~/.claude/conductor.json`. A
`PreToolUse` hook on `AskUserQuestion` then refuses the selector in every other session and
has it end its turn with a `QUESTION for the operator:` block. That session goes idle instead
of blocking, and the conductor asks you the same question and passes the answer back. When the
heartbeat is older than 90 seconds (the conductor stopped or closed), the hook does nothing and
selectors work as usual. The same holds once the conductor has sat in a dialog of its own for
more than 10 minutes, since nobody would pass a question on then.

The hook entry, in a project's `.claude/settings.local.json`:

```json
{
  "hooks": {
    "PreToolUse": [
      {
        "matcher": "AskUserQuestion",
        "hooks": [
          { "type": "command", "command": "python3 /path/to/conductor/fleet.py hook-ask", "timeout": 5 }
        ]
      }
    ]
  }
}
```

A relayed answer is not your own approval. A session that needs you to authorize a production
action marks its question `NEEDS YOU IN THIS PANE:`, and the conductor points you at that
window. Or the session ends with `RUN IN CONDUCTOR:` and one self-contained command; you
approve the exact command in the conductor, which runs it word for word and sends the output
back for the session's own post-checks.

## Open tasks

The conductor keeps the open tasks in `~/.claude/conductor-tasks.json`:

```json
{"tasks": [{"text": "Ship the parser", "session": "api", "since": "2026-12-01", "note": "waits on review"}]}
```

Only `text` is required. The Fleet pane draws the list, and the mod attaches it to each of the
conductor's prompts. When anyone else changes the file, `watch --conduct` prints a line.

## Setup

1. Copy `skill/conductor/` into a project's `.claude/skills/`, and make the `fleet.py` paths in
   `SKILL.md` point at this checkout.
2. Add the hook entry above if you want question routing.
3. The mods are optional. Add `mods/` as a local plugin marketplace and enable
   `conductor-band@local-mods` and `selector-timeout@local-mods`. Without them, the skill's
   open-task pane and 15-minute close do not apply. `SELECTOR_TIMEOUT_S` in the environment
   changes the 15 minutes (5 to 1080 seconds).

Each mod has its own tests: `claude plugin test mods/conductor-band`, and the same for
`mods/selector-timeout`.

## Limits

- One machine. The session registry is per machine, so sessions elsewhere appear only through
  Claude Code's own cross-machine session list, without instant events or question routing.
- Written and used on macOS. Not tried on Windows or Linux.
- A click on a session's name in the Fleet pane brings its tab to the front in iTerm only.
- The Usage pane reads the local logs of Claude Code and Codex (`~/.codex/sessions`) and the plan
  fields of `~/.claude.json`, and sends nothing. Its prices are a snapshot of 2026-11-24 from the
  public list of the Vorssaint app (`hooks/prices.ts`); a model not on it counts as unpriced.
- It depends on the layout of Claude Code's session registry and transcripts, which is not a
  documented interface and can change between versions.

## License

GPL-3.0 (see `LICENSE`). Copyright (c) 2026 runa-tic.

The Usage pane takes its price list and its way of reading the logs from
[Vorssaint](https://github.com/vorssaint/vorssaint-utils), which is GPL-3.0 as well.
