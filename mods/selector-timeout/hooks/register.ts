// selector-timeout: the live conductor's own question dialog closes itself after 15 minutes
// unanswered, so a selector left open can no longer freeze the conductor.
//
// Only in the session ~/.claude/conductor.json names; every other session's AskUserQuestion,
// and any other tool, passes straight through. The hook races the call (`next(e)`, which holds
// the dialog) against a `$.clock.after` timer. If the timer wins it returns `{ deny }` while the
// call is still pending, which the engine documents as aborting what runs beneath: the dialog.
// The conductor reads the deny text as the call's error and follows the procedure it states.
// Any failure here passes the call on unchanged: the dialog then stays open, as before.
import type { EngineInterface, Register } from 'claude-code'

const DEFAULT_S = 15 * 60
const MAX_S = 18 * 60 // under the 20 minutes a tool.call hook's $ calls may hold it
export const MARK = 'selector-timeout:'

export function timeoutSeconds(raw: string | undefined): number {
  const n = Number(raw)
  return Number.isFinite(n) && n >= 5 ? Math.min(n, MAX_S) : DEFAULT_S
}

function utc(ms: number) {
  return new Date(ms).toISOString().slice(11, 19) + 'Z'
}

export function denyText(questions: unknown, askedMs: number, closedMs: number) {
  const list = Array.isArray(questions) ? questions : []
  const asked = list
    .map(q => (q && typeof q === 'object' ? (q as { header?: unknown; question?: unknown }) : {}))
    .map(q => `[${String(q.header ?? '')}] ${String(q.question ?? '').slice(0, 160)}`)
    .join(' | ')
  const secs = Math.round((closedMs - askedMs) / 1000)
  const open = secs < 120 ? `${secs} s` : `${Math.round(secs / 60)} min`
  return (
    `${MARK} the dialog was open ${open} with no answer (asked ${utc(askedMs)}, closed ${utc(closedMs)}), ` +
    'so it closed itself; the operator has NOT answered and nothing was chosen. Now: (1) add each question ' +
    'below as a "You:" row in ~/.claude/conductor-tasks.json with its session and the time it was asked; ' +
    '(2) send one PushNotification saying questions wait here; (3) handle what queued meanwhile; ' +
    '(4) open no new selector until the operator next types in this pane, then put the rows to them, ' +
    'oldest first, re-reading each asking session first (fleet.py show). Questions: ' + asked
  )
}

async function isConductor($: EngineInterface) {
  const home = await $.env.get('HOME')
  if (!home) return false
  const text = await $.fs.read(`${home}/.claude/conductor.json`).catch(() => '')
  let sid: unknown
  try {
    sid = (JSON.parse(text) as { sessionId?: unknown }).sessionId
  } catch {
    return false
  }
  return typeof sid === 'string' && sid === (await $.session.id())
}

export const register: Register = on => {
  on('tool.call', { tool: 'AskUserQuestion' }, async ($, e, next) => {
    // SELECTOR_TIMEOUT_TEST=1 drops the conductor check: only for the on-screen test, in a
    // throwaway session started with --plugin-dir.
    const isTest = (await $.env.get('SELECTOR_TIMEOUT_TEST')) === '1'
    if (!isTest && !(await isConductor($))) return next(e)
    const limitMs = timeoutSeconds(await $.env.get('SELECTOR_TIMEOUT_S')) * 1000
    const askedMs = await $.clock.now()
    let timer: { cancel: () => void } | undefined
    const fired = new Promise<'timer'>(resolve => {
      timer = $.clock.after(limitMs, () => resolve('timer'))
    })
    const ran = next(e)
    const won = await Promise.race([ran.then(() => 'answered' as const), fired])
    if (won === 'timer') {
      const closedMs = await $.clock.now()
      $.ui.log(`${MARK} closed the conductor's dialog after ${Math.round((closedMs - askedMs) / 1000)} s unanswered`)
      return { deny: denyText(e.questions, askedMs, closedMs) }
    }
    timer?.cancel()
    return ran
  }).catch(($, e, next) => next(e))
}
