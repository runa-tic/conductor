// prompt: blocked on a prompt in its own pane; approve: RUN IN CONDUCTOR;
// pane: NEEDS YOU IN THIS PANE; asks: QUESTION for the operator.
export type NeedKind = 'prompt' | 'approve' | 'pane' | 'asks'

// What a session is doing, from its transcript tail: its newest tool call and
// that call's first result line (`result` '' while it runs), or, when its
// newest record is text, that text (`kind` 'text', in `arg`). `verb` is the
// tool as the terminal names it ("Read", "Bash", "Update"); `isPath` says the
// argument is a path, cut in the middle rather than at the end.
export type Act = { kind: 'tool' | 'text'; verb: string; arg: string; isPath: boolean; result: string; isError: boolean }

export type Need = {
  sessionId: string
  name: string
  kind: NeedKind
  // One line for the band's toast: its waitingFor, or the line from the mark on.
  detail: string
  // The whole ask from the mark on (capped), for the sidebar.
  text: string
  // statusUpdatedAt, ms: the longest-waiting sorts first.
  since: number
  // Read only where the Fleet pane is: the model of its newest response
  // ("Opus 5.5", '' when none yet), its working folder, and for a session
  // blocked on a prompt the tool call that waits.
  model: string
  cwd: string
  act: Act | null
}

// A busy or idle peer; `said` is its last text (capped), '' when not read, and
// `outline` where it left off: its first sentence, or "asks: <question>".
// `model` and `act` as in Need, read only where the Fleet pane is.
export type Peer = { sessionId: string; name: string; cwd: string; since: number; said: string; outline: string; model: string; act: Act | null }

// A live Antigravity (agy) session: shown only, never a Need. `id` its
// conversation, `name` "agy:<label>" (the bridge's inbox name, else its
// folder), `state` busy | idle | quiet since `since` (ms); `isExact` when the
// status hook said so, else guessed from its transcript. `said` its last text,
// the marks in it broken; `outline` its first sentence; `model` as agy names it.
export type AgyPeer = {
  id: string
  pid: number
  name: string
  cwd: string
  state: 'busy' | 'idle' | 'quiet'
  isExact: boolean
  since: number
  said: string
  outline: string
  model: string
}

// Every other live session, kept in the conductor's session and wherever the
// Fleet sidebar is open.
export type Fleet = {
  total: number
  busy: Peer[]
  // Idle or shell with no marker.
  idle: Peer[]
  // Antigravity sessions, busy first; absent where none was looked for.
  agy?: AgyPeer[]
  // Headless runs (claude -p, the Agent SDK, bridge relays) that need nothing: out of
  // busy, idle and total, one line each in the pane. Absent in a board an older version kept.
  headless?: Headless[]
}

// A headless run: `since` when it started (ms), `relayOf` the agy pane it is the bridge
// relay of ("agy:<label>"), '' when none or not known.
export type Headless = { sessionId: string; name: string; pid: number; since: number; relayOf: string }

export type Board = {
  needs: Need[]
  // The live conductor's name, null when none (or when this session is it).
  conductor: string | null
  // This session is the live conductor: its band always shows.
  isConducting: boolean
  fleet: Fleet | null
}

// Who the sidebar is open for: `auto` the conductor's own, `hand` /fleet,
// `dismissed` closed by hand in the conductor (stays shut until /fleet).
export type PaneMode = 'none' | 'auto' | 'hand' | 'dismissed'

// One open task, as the conductor lists it in ~/.claude/conductor-tasks.json:
// `session` the session working it ('' while queued with the conductor),
// `since` ms (0 when not given), `note` one more line ('' when none).
export type Task = { text: string; session: string; since: number; note: string }

// The sidebar's open tasks: at most TASKS_MAX `items` of `total`; `error` when
// the file stopped parsing (the last good list is kept).
export type Tasks = { items: Task[]; total: number; error: string }


// ---- Usage (the sidebar's last section, Vorssaint's figures) ----

// One plan window: `left` percent of it unused, renewing at `resetsAt` (ms, 0
// when not known; in the past when it renewed after the reading).
export type UsageLimit = { label: string; left: number; resetsAt: number; spanMs: number }

// A provider's plan and windows; `readAt` 0 when live (this session's last
// response), else when its log last recorded them.
export type UsageCard = { plan: string; limits: UsageLimit[]; readAt: number }

// A live session's turn: since when, its model, tokens written and API value.
export type UsageNow = { sessionId: string; name: string; model: string; written: number; cost: number; since: number }

export type UsageShare = { name: string; cost: number }

export type Usage = {
  // False until the first full pass over the 30 days' logs; `done` of `of` bytes read.
  isReady: boolean
  done: number
  of: number
  claude: UsageCard | null
  codex: UsageCard | null
  // 30 local days of API value, both providers, and each.
  value: number
  claudeValue: number
  codexValue: number
  // Responses with no list price, left out of `value`.
  unpriced: number
  // A provider's 30 days against its plan's monthly price: "18×" of "Claude Ultra".
  multiples: { text: string; of: string }[]
  // One per local day, oldest first, the first starting at `firstDay` (ms).
  days: number[]
  firstDay: number
  offsetMs: number
  models: UsageShare[]
  projects: UsageShare[]
  now: UsageNow[]
}

declare module 'claude-code' {
  interface PluginState {
    'conductor-band': {
      board: Shaped<Board>
      // The poll's time, for the sidebar's ages.
      tick: number
      // The sidebar row shown in full, by sessionId.
      expanded: string | null
      paneMode: PaneMode
      // Read wherever the fleet is.
      tasks: Shaped<Tasks>
      // Read only while the Usage pane is open; see hooks/usage.ts.
      usage: Shaped<Usage>
      // Who the Usage pane is open for, as paneMode is the sidebar's.
      usageMode: PaneMode
    }
  }
}
