// prompt: blocked on a prompt in its own pane; approve: RUN IN CONDUCTOR;
// pane: NEEDS YOU IN THIS PANE; asks: QUESTION for the operator.
export type NeedKind = 'prompt' | 'approve' | 'pane' | 'asks'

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
}

// A busy or idle peer; `said` is its last text (capped), '' when not read, and
// `outline` where it left off: its first sentence, or "asks: <question>".
export type Peer = { sessionId: string; name: string; cwd: string; since: number; said: string; outline: string }

// Every other live session, kept in the conductor's session and wherever the
// Fleet sidebar is open.
export type Fleet = {
  total: number
  busy: Peer[]
  // Idle or shell with no marker.
  idle: Peer[]
}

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

declare module 'claude-code' {
  interface PluginState {
    'conductor-band': {
      board: Shaped<Board>
      // The poll's time, for the sidebar's ages.
      tick: number
      // The sidebar row shown in full, by sessionId.
      expanded: string | null
      paneMode: PaneMode
    }
  }
}
