# r-3 — conductor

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
  `fleet.py watch --conduct`, handle each kind of event, relay by name.
- `mods/conductor-band/` — a Claude Code mod that draws a one-line band above the prompt naming
  the sessions that need you, plus a sidebar in the fullscreen layout. It reads the same files
  as `fleet.py`. `mods/.claude-plugin/marketplace.json` lists it as a local marketplace.

## Two kinds of "needs you"

- **waiting**: the session is blocked on a permission prompt or a question open in its own
  pane. A message from another session cannot answer it, so the conductor sends you there.
- **idle**: the session finished its turn. A relayed message starts its next one.

## Question routing

While `fleet.py watch --conduct` runs, it keeps a heartbeat in `~/.claude/conductor.json`. A
`PreToolUse` hook on `AskUserQuestion` then refuses the selector in every other session and
has it end its turn with a `QUESTION for the operator:` block. That session goes idle instead
of blocking, and the conductor asks you the same question and passes the answer back. When the
heartbeat is older than 90 seconds (the conductor stopped or closed), the hook does nothing and
selectors work as usual.

The hook entry, in a project's `.claude/settings.local.json`:

```json
{
  "hooks": {
    "PreToolUse": [
      {
        "matcher": "AskUserQuestion",
        "hooks": [
          { "type": "command", "command": "python3 /path/to/r-3/fleet.py hook-ask", "timeout": 5 }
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

## Setup

1. Copy `skill/conductor/` into a project's `.claude/skills/`, and make the `fleet.py` paths in
   `SKILL.md` point at this checkout.
2. Add the hook entry above if you want question routing.
3. The mod is optional. Add `mods/` as a local plugin marketplace and enable `conductor-band`.

## Limits

- One machine. The session registry is per machine, so sessions elsewhere appear only through
  Claude Code's own cross-machine session list, without instant events or question routing.
- Written and used on macOS. Not tried on Windows or Linux.
- It depends on the layout of Claude Code's session registry and transcripts, which is not a
  documented interface and can change between versions.

## License

MIT
