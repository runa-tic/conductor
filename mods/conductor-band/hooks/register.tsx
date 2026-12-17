// conductor-band: the other live Claude Code sessions on this machine, from
// local files only (~/.claude/sessions/*.json, transcript tails,
// ~/.claude/conductor.json), polled every few seconds; no model calls, no network.
//
// - Every session: a right-aligned band above the prompt naming the sessions
//   that need the operator, hidden when none do.
// - The live conductor's own session: the band always shows, with the fleet.
//   In the fullscreen layout it also docks a "Fleet" sidebar (one block per
//   session) and then leaves the band out.
// - Under the sessions the sidebar lists the open tasks the conductor keeps in
//   ~/.claude/conductor-tasks.json (read only where the fleet is).
// - In the live conductor's own session every prompt carries those tasks as
//   context: the whole list when it changed (and what changed), when the mod
//   loads and after a compaction; a one-line "unchanged" otherwise.
// - /fleet opens or closes the sidebar by hand, in any session, at any width.
// - A second pane, Usage: plan limits, 30 days of API value, the live turns, a
//   trend and the top models and projects, as Vorssaint shows them
//   (hooks/usage.ts). Panes share one dock as tabs, one shown at a time: the
//   conductor opens it as a tab behind the sidebar, by the sidebar's rules;
//   /fleet-usage opens or closes it by hand. Its logs are read a piece at
//   a time, only while it is open, and what was read is kept in $.store.
// - Antigravity (agy) sessions running on this Mac: a dashed box each, after
//   the Claude Code ones, wherever the fleet is read (hooks/board.ts, the agy
//   section). Shown only: never in the band, never a need, their text never
//   read for the marks. No ~/.gemini/antigravity-cli/presence: no process runs.

import { atom, read, update } from 'claude-code'
import type { EngineInterface, Register, RenderInput } from 'claude-code'

import type { AgyPeer, Board, Fleet, Headless, Need, PaneMode, Peer, Task, Tasks, Usage, UsageCard, UsageLimit, UsageNow } from '../types'
import {
  BLOCKED_TTL_S,
  CONTEXT_HEAD,
  CONTEXT_TASKS_MAX,
  HERE_MARK,
  QUESTION_MARK,
  RUN_MARK,
  TEXT_MAX,
  agyDefuse,
  agyHeadless,
  agyLabel,
  agyOutline,
  agyPeerNames,
  agyState,
  agyTail,
  blockedFor,
  classify,
  displayName,
  headlessLines,
  isBeatFresh,
  isHeadless,
  layout,
  layoutConductor,
  oneLine,
  order,
  outline,
  paneBlocks,
  parseAgyHook,
  parseAgyLsof,
  parseAgyPs,
  parseConductor,
  parseEntry,
  parseTasks,
  relayOf,
  slug,
  taskBlocks,
  tasksContext,
  tasksUnchanged,
} from './board'
import type { AgyProc, AgyTail, Block, Entry, Piece } from './board'
import { agyBoxes, fleetBoxes, readTail } from './boxes'
import type { FleetBox, Seg, TailInfo } from './boxes'
import { DAY_MS, HOUR_MS, WINDOW_DAYS, claudePlan, codexPlan, feed, firstNewline, multiple, newScan, prune, totals, turnSoFar, usageRows } from './usage'
import type { FileScan, Row } from './usage'

const POLL_MS = 4000
const TAIL_BYTES = 256 * 1024
const WIDE_TAIL_BYTES = 1024 * 1024
const ALIVE_TTL_MS = 15_000
const LOOKUP_RETRY_MS = 60_000
const PANE = 'fleet'
const TITLE = 'Fleet'
const USAGE_PANE = 'usage'
const USAGE_TITLE = 'Usage'

const EMPTY: Board = { needs: [], conductor: null, isConducting: false, fleet: null }
// board-7: Fleet.headless, headless runs out of the lists (board-6: Fleet.agy,
// the Antigravity sessions; board-5: Need.model/cwd/act,
// Peer.model/act, for the boxes; board-4:
// Peer.outline; board-3: Need.text, Peer.said, idle as a list, isConducting).
// Older values read as EMPTY.
const board = atom({ plugin: 'conductor-band', key: 'board' } as const, EMPTY, { shape: 'board-7' })
const tick = atom({ plugin: 'conductor-band', key: 'tick' } as const, 0)
const expanded = atom({ plugin: 'conductor-band', key: 'expanded' } as const, null as string | null)
const paneMode = atom({ plugin: 'conductor-band', key: 'paneMode' } as const, 'none' as PaneMode)
const NO_TASKS: Tasks = { items: [], total: 0, error: '' }
const tasks = atom({ plugin: 'conductor-band', key: 'tasks' } as const, NO_TASKS, { shape: 'tasks-1' })
const NO_USAGE: Usage = {
  isReady: false,
  done: 0,
  of: 0,
  claude: null,
  codex: null,
  value: 0,
  claudeValue: 0,
  codexValue: 0,
  unpriced: 0,
  multiples: [],
  days: [],
  firstDay: 0,
  offsetMs: 0,
  models: [],
  projects: [],
  now: [],
}
const usage = atom({ plugin: 'conductor-band', key: 'usage' } as const, NO_USAGE, { shape: 'usage-1' })
const usageMode = atom({ plugin: 'conductor-band', key: 'usageMode' } as const, 'none' as PaneMode)

// Caches live in the module: a reload starts them over, which is fine.
const registry = new Map<string, { stamp: string; entry: Entry | null }>()
const said = new Map<string, { stamp: string; info: TailInfo }>()
const paths = new Map<string, { path: string | null; at: number }>()
const alive = new Map<number, { isAlive: boolean; at: number }>()
// The outline of each session's last text, worked out again only when the text
// changes (the text itself is re-read only when its transcript does).
const outlines = new Map<string, { text: string; outline: string }>()
let lastWritten = ''
// The task file as last read: its stamp, and the list it last parsed to.
let tasksStamp = ''
let tasksGood: Tasks = NO_TASKS
// '' so the first read after a reload always writes over what $.state kept.
let tasksWritten = ''
let isPolling = false
let projectsDir: string | undefined
// The home folder as the last poll read it: an agy box shows its folder from "~".
let homeDir = ''
// sessionId -> pid, from the last poll's registry read: a box's name brings that
// process's terminal tab to the front (openSession).
let pidOf = new Map<string, number>()
// What the surface last said: only the fullscreen layout docks a pane beside
// the transcript; the main screen would put it inline, where the band is.
let isFullscreen = false

async function readRegistry($: EngineInterface, dir: string) {
  const files = await $.fs.list(dir).catch(() => [])
  const seen = new Set<string>()
  const out: Entry[] = []
  for (const f of files) {
    if (f.kind !== 'file' || !f.name.endsWith('.json')) continue
    seen.add(f.name)
    const stamp = `${f.mtimeMs}:${f.size}`
    let cached = registry.get(f.name)
    if (cached?.stamp !== stamp) {
      const text = await $.fs.read(`${dir}/${f.name}`).catch(() => '')
      cached = { stamp, entry: parseEntry(text) }
      registry.set(f.name, cached)
    }
    if (cached.entry) out.push(cached.entry)
  }
  for (const name of registry.keys()) if (!seen.has(name)) registry.delete(name)

  return out
}

// One `ps` for the pids not checked lately; if ps can't run, trust the registry.
async function aliveSet($: EngineInterface, pids: number[], now: number) {
  const stale = [...new Set(pids)].filter(pid => (alive.get(pid)?.at ?? -Infinity) < now - ALIVE_TTL_MS)
  if (stale.length > 0) {
    try {
      const { stdout } = await $.process.run(['ps', '-o', 'pid=', '-p', stale.join(',')], { timeoutMs: 5000 })
      const found = new Set(stdout.split(/\s+/).filter(Boolean).map(Number))
      for (const pid of stale) alive.set(pid, { isAlive: found.has(pid), at: now })
    } catch {
      return new Set(pids)
    }
  }

  return new Set(pids.filter(pid => alive.get(pid)?.isAlive !== false))
}

async function transcriptPath($: EngineInterface, projects: string, d: Entry, now: number) {
  const known = paths.get(d.sessionId)
  if (known?.path || (known && known.at > now - LOOKUP_RETRY_MS)) return known.path
  const file = `${d.sessionId}.jsonl`
  let path: string | null = `${projects}/${slug(d.cwd ?? '')}/${file}`
  if (!(await $.fs.exists(path))) {
    path = null
    for (const dir of await $.fs.list(projects).catch(() => [])) {
      if (dir.kind === 'dir' && (await $.fs.exists(`${projects}/${dir.name}/${file}`))) {
        path = `${projects}/${dir.name}/${file}`
        break
      }
    }
  }
  paths.set(d.sessionId, { path, at: now })

  return path
}

// The last `bytes` of a file: read whole when that small, else with `tail`.
async function readTailBytes($: EngineInterface, path: string, size: number, bytes: number) {
  if (size <= bytes) return $.fs.read(path).catch(() => '')

  return $.process
    .run(['tail', '-c', String(bytes), path], { timeoutMs: 5000 })
    .then(r => r.stdout)
    .catch(() => '')
}

const NO_TAIL: TailInfo = { said: '', model: '', act: null }

// What the session last said, the model of its newest response and its
// newest tool call with its result, from one read of the transcript's last
// ~256 KB; the text from its last 1 MiB when large records after it push it
// out of that. Re-read only when the file changed.
async function tailInfo($: EngineInterface, projects: string, d: Entry, now: number): Promise<TailInfo> {
  const path = await transcriptPath($, projects, d, now)
  if (!path) return NO_TAIL
  const stat = await $.fs.stat(path).catch(() => null)
  if (!stat) {
    paths.delete(d.sessionId)

    return NO_TAIL
  }
  const stamp = `${path}:${stat.mtimeMs}:${stat.size}`
  const cached = said.get(d.sessionId)
  if (cached?.stamp === stamp) return cached.info
  const home = projects.replace(/\/\.claude\/projects$/, '')
  const info = readTail(await readTailBytes($, path, stat.size, TAIL_BYTES), home)
  // Large records (attachments, request blobs) can fill the last 256 KB: the
  // text, the model and the call then come from the last 1 MiB, read once.
  if ((!info.said || !info.model) && stat.size > TAIL_BYTES) {
    const wide = readTail(await readTailBytes($, path, stat.size, WIDE_TAIL_BYTES), home)
    info.said ||= wide.said
    info.model ||= wide.model
    if (!info.isActKnown) info.act = wide.act
  }
  said.set(d.sessionId, { stamp, info })

  return info
}

async function lastText($: EngineInterface, projects: string, d: Entry, now: number) {
  return (await tailInfo($, projects, d, now)).said
}

function outlineOf(sessionId: string, text: string) {
  const known = outlines.get(sessionId)
  if (known?.text === text) return known.outline
  const made = outline(text)
  outlines.set(sessionId, { text, outline: made })

  return made
}

// The conductor's open tasks, re-read only when the file changed. A missing
// file is no tasks; one that doesn't parse (mid-write, a hand edit) keeps the
// last good list and says so.
async function readTasks($: EngineInterface, path: string) {
  const stat = await $.fs.stat(path).catch(() => null)
  const stamp = stat ? `${stat.mtimeMs}:${stat.size}` : 'missing'
  if (stamp === tasksStamp) return
  tasksStamp = stamp
  let next: Tasks
  if (!stat) {
    tasksGood = NO_TASKS
    next = NO_TASKS
  } else {
    const parsed = parseTasks(await $.fs.read(path).catch(() => ''))
    if (parsed) tasksGood = { ...parsed, error: '' }
    next = parsed ? tasksGood : { ...tasksGood, error: 'conductor-tasks.json does not parse; last good list' }
  }
  const json = JSON.stringify(next)
  if (json === tasksWritten) return
  tasksWritten = json
  await update($, tasks, () => next)
}

// What the conductor's model was last given of the task file: the list and
// when. Null at load and after a compaction, so the next prompt gets it whole.
let told: { key: string; items: Task[]; at: number } | null = null

// The context line for a prompt in the conductor's session; '' elsewhere. The
// file is read here, whole, at each prompt: the sidebar's read is capped and
// runs only where the fleet is shown.
async function tasksForPrompt($: EngineInterface) {
  const { isConducting } = await read($, board)
  if (!isConducting) return ''
  const home = await $.env.get('HOME')
  if (!home) return ''
  const now = await $.clock.now()
  const text = await $.fs.read(`${home}/.claude/conductor-tasks.json`).catch(() => null)
  if (text === null) {
    told = null

    return `${CONTEXT_HEAD} No open-tasks file: ~/.claude/conductor-tasks.json is missing, so the Fleet sidebar shows "open tasks: none".`
  }
  const parsed = parseTasks(text, CONTEXT_TASKS_MAX)
  if (!parsed) {
    return `${CONTEXT_HEAD} ~/.claude/conductor-tasks.json does not parse as the task list ({"tasks": [{"text", ...}]}); the Fleet sidebar keeps showing its last good list until the file is fixed.`
  }
  const key = JSON.stringify(parsed)
  if (told?.key === key) return tasksUnchanged(parsed.total, told.at)
  const line = tasksContext(parsed.items, parsed.total, now, told?.items ?? null)
  told = { key, items: parsed.items, at: now }

  return line
}

// ---- Usage: the logs, read a piece at a time ----

// A piece is at most this many bytes, and one pass reads at most BUDGET: the
// first pass over a month of logs (about 1 GB here) takes a minute and a half,
// in the background, at about 0.2 s of work per pass.
const CHUNK = 2 * 1024 * 1024
const BUDGET = 48 * 1024 * 1024
// After the first pass a read every 15 s keeps up: figures move slowly, and the
// live turns' clocks run off the sidebar's own tick.
const USAGE_MS = 15_000
const LIST_MS = 30_000
const SAVE_MS = 60_000
const PLAN_MS = 10 * 60_000
const STORE_KEY = 'usage-scan'
const STORE_VERSION = 2
const MODELS_MAX = 4
const PROJECTS_MAX = 4

// What each log has given so far, by path; kept in $.store between sessions.
const scans = new Map<string, FileScan>()
// Which file counted each response first, by key hash (FileScan.keys).
const owners = new Map<string, string>()
// Each file as last listed: size and mtime, and whether it is a Claude or Codex log.
const listed = new Map<string, { size: number; mtime: number; provider: 'claude' | 'codex' }>()
// The subagents folders of a session, listed again only when its main log changed.
const subListed = new Map<string, number>()
let isScanLoaded = false
let isScanning = false
let isFirstPassDone = false
let tickedAt = -Infinity
let listedAt = 0
let savedAt = 0
let isDirty = false
let usageWritten = ''
let plan: { at: number; claude: string; claudeMonthly: number | null } | null = null
let zone: { at: number; offsetMs: number } | null = null

// The local zone's offset from UTC, from `date +%z` (the worker's own clock
// may not know the zone); the worker's when date can't run.
async function zoneOffset($: EngineInterface, now: number) {
  if (zone && now - zone.at < PLAN_MS) return zone.offsetMs
  let offsetMs = -new Date(now).getTimezoneOffset() * 60_000
  const r = await $.process.run(['date', '+%z'], { timeoutMs: 3000 }).catch(() => null)
  const m = r && r.exitCode === 0 ? /^([+-])(\d\d)(\d\d)/.exec(r.stdout.trim()) : null
  if (m) offsetMs = (m[1] === '-' ? -1 : 1) * (Number(m[2]) * 60 + Number(m[3])) * 60_000
  zone = { at: now, offsetMs }

  return offsetMs
}

// Only the plan fields of ~/.claude.json: never the account's name or address.
async function claudePlanNow($: EngineInterface, home: string, now: number) {
  if (plan && now - plan.at < PLAN_MS) return plan
  let name = ''
  let monthly: number | null = null
  try {
    const account = (JSON.parse(await $.fs.read(`${home}/.claude.json`)) as { oauthAccount?: Record<string, unknown> }).oauthAccount ?? {}
    const str = (v: unknown) => (typeof v === 'string' ? v : '')
    const found = claudePlan(str(account.organizationType), str(account.organizationRateLimitTier) || str(account.userRateLimitTier))
    name = found?.name ?? ''
    monthly = found?.monthly ?? null
  } catch {
    // No file, or not JSON mid-write: no plan badge this time.
  }
  plan = { at: now, claude: name, claudeMonthly: monthly }

  return plan
}

async function loadScans($: EngineInterface) {
  isScanLoaded = true
  const saved = (await $.store.get(STORE_KEY).catch(() => undefined)) as
    | { v?: number; files?: Record<string, FileScan> }
    | undefined
  if (saved?.v !== STORE_VERSION || !saved.files) return
  for (const [path, scan] of Object.entries(saved.files)) {
    if (!scan || typeof scan.offset !== 'number' || !scan.hours || !Array.isArray(scan.recent) || !Array.isArray(scan.keys)) continue
    scans.set(path, scan)
    for (const h of scan.keys) if (!owners.has(h)) owners.set(h, path)
  }
}

// Kept: every file's offsets and hourly sums; the merge keys only for logs
// written in the last two days, the only ones a copy can still land in.
async function saveScans($: EngineInterface, now: number) {
  const files: Record<string, FileScan> = {}
  for (const [path, scan] of scans) files[path] = scan.mtime < now - 2 * DAY_MS ? { ...scan, tail: [] } : scan
  await $.store.set(STORE_KEY, { v: STORE_VERSION, files }).catch(() => undefined)
  savedAt = now
  isDirty = false
}

async function listDir($: EngineInterface, dir: string) {
  return $.fs.list(dir).catch(() => [])
}

// Claude Code's logs (each session's, and its subagents') and Codex's for the
// last 31 days, with their sizes; a log untouched since then is left out.
async function listLogs($: EngineInterface, home: string, now: number) {
  const since = now - (WINDOW_DAYS + 1) * DAY_MS
  const found = new Map<string, { size: number; mtime: number; provider: 'claude' | 'codex' }>()
  const projects = `${home}/.claude/projects`
  for (const d of await listDir($, projects)) {
    if (d.kind !== 'dir') continue
    const dir = `${projects}/${d.name}`
    const entries = await listDir($, dir)
    const mains = new Map(entries.filter(f => f.kind === 'file' && f.name.endsWith('.jsonl')).map(f => [f.name.slice(0, -6), f]))
    for (const [sid, f] of mains) {
      if (f.mtimeMs < since) continue
      found.set(`${dir}/${f.name}`, { size: f.size, mtime: f.mtimeMs, provider: 'claude' })
      if (!entries.some(e => e.kind === 'dir' && e.name === sid)) continue
      const subdir = `${dir}/${sid}/subagents`
      const key = `${dir}/${sid}`
      // Listed again when the session wrote since, and while it is active: a
      // subagent's log can appear while its parent waits without writing.
      if (subListed.get(key) === f.mtimeMs && f.mtimeMs < now - 15 * 60_000) {
        for (const [path, l] of listed) if (path.startsWith(`${subdir}/`)) found.set(path, l)
        continue
      }
      subListed.set(key, f.mtimeMs)
      for (const s of await listDir($, subdir)) {
        if (s.kind === 'file' && s.name.endsWith('.jsonl') && s.mtimeMs >= since) {
          found.set(`${subdir}/${s.name}`, { size: s.size, mtime: s.mtimeMs, provider: 'claude' })
        }
      }
    }
  }
  // Codex keeps sessions/YYYY/MM/DD/rollout-*.jsonl, named by the local date:
  // from tomorrow in UTC terms back, so a zone ahead of UTC is covered.
  for (let i = -1; i <= WINDOW_DAYS + 1; i++) {
    const day = new Date(now - i * DAY_MS).toISOString().slice(0, 10).split('-')
    const dir = `${home}/.codex/sessions/${day.join('/')}`
    for (const f of await listDir($, dir)) {
      if (f.kind === 'file' && f.name.endsWith('.jsonl')) found.set(`${dir}/${f.name}`, { size: f.size, mtime: f.mtimeMs, provider: 'codex' })
    }
  }

  return found
}

// A log gone, out of the window or rewritten: its scan and its claims on responses.
function forget(path: string) {
  for (const h of scans.get(path)?.keys ?? []) if (owners.get(h) === path) owners.delete(h)
  scans.delete(path)
}

// Reads what a log grew by, up to `budget` bytes; resolves the bytes read.
async function scanFile($: EngineInterface, path: string, size: number, mtime: number, provider: 'claude' | 'codex', budget: number, now: number) {
  let scan = scans.get(path)
  if (!scan || scan.provider !== provider || size < scan.offset) {
    forget(path)
    scan = newScan(provider)
    scans.set(path, scan)
  }
  const claim = (h: string) => {
    const owner = owners.get(h)
    if (owner !== undefined && owner !== path && scans.has(owner)) return false
    owners.set(h, path)

    return true
  }
  let read = 0
  while (scan.offset < size && read < budget) {
    const length = Math.min(CHUNK, size - scan.offset)
    if (scan.isSkipping) {
      const r = (await $.fs.read(path, { as: 'bytes', offset: scan.offset, length })) as { base64: string }
      const nl = firstNewline(r.base64)
      read += length
      if (nl < 0) {
        if (length < CHUNK) break
        scan.offset += length
        continue
      }
      scan.offset += nl + 1
      scan.isSkipping = false
      continue
    }
    const text = (await $.fs.read(path, { offset: scan.offset, length })) as string
    read += length
    const used = feed(scan, text, length === CHUNK, now, claim)
    scan.offset += used
    if (used === 0 && !scan.isSkipping) break
  }
  scan.size = size
  scan.mtime = mtime
  isDirty = true

  return read
}

function card(planName: string, limits: UsageLimit[], readAt: number): UsageCard {
  return { plan: planName, limits, readAt }
}

// Claude's windows as this session's last response reported them.
async function claudeCard($: EngineInterface, planName: string): Promise<UsageCard> {
  const { rateLimits } = await $.session.usage().catch(() => ({ rateLimits: [] as { kind: string; percentUsed: number; resetsAt?: string }[] }))
  const spans: Record<string, [string, number]> = { five_hour: ['5h', 5 * HOUR_MS], seven_day: ['week', 7 * DAY_MS] }
  const limits: UsageLimit[] = []
  for (const kind of ['seven_day', 'five_hour']) {
    const r = rateLimits.find(l => l.kind === kind)
    const span = spans[kind]
    if (!r || !span) continue
    const resetsAt = r.resetsAt ? Date.parse(r.resetsAt) : 0
    limits.push({ label: span[0], left: Math.max(0, 100 - r.percentUsed), resetsAt: Number.isFinite(resetsAt) ? resetsAt : 0, spanMs: span[1] })
  }

  return card(planName, limits, 0)
}

// Codex's windows from the newest of its logs that recorded them, and its
// plan's monthly price.
function codexCard(): { card: UsageCard; monthly: number | null } | null {
  let newest: FileScan['limits'] = null
  for (const s of scans.values()) if (s.provider === 'codex' && s.limits && (!newest || s.limits.at > newest.at)) newest = s.limits
  if (!newest) return null
  const limits: UsageLimit[] = []
  for (const w of [newest.secondary, newest.primary]) {
    if (!w) continue
    const label = w.minutes === 300 ? '5h' : w.minutes === 10080 ? 'week' : `${Math.round(w.minutes / 60)}h`
    limits.push({ label, left: Math.max(0, 100 - w.usedPercent), resetsAt: w.resetsAt, spanMs: w.minutes * 60_000 })
  }
  const found = codexPlan(newest.plan)

  return { card: card(found?.name ?? '', limits, newest.at), monthly: found?.monthly ?? null }
}

// The busy sessions' turns: since the prompt that opened each, its own and its
// subagents' responses.
function liveTurns(entries: Entry[], paths: Map<string, string>): UsageNow[] {
  const out: UsageNow[] = []
  for (const d of entries) {
    const path = paths.get(d.sessionId)
    const main = path ? scans.get(path) : undefined
    const subdir = path ? `${path.slice(0, -6)}/subagents/` : ''
    const subs = subdir ? [...scans].filter(([p]) => p.startsWith(subdir)).map(([, s]) => s) : []
    const since = main?.isTurnOpen && main.promptAt > 0 ? main.promptAt : (d.statusUpdatedAt ?? 0)
    const so = turnSoFar(main ? [main, ...subs] : subs, since)
    out.push({ sessionId: d.sessionId, name: displayName(d), model: main?.model ?? '', written: so.written, cost: so.cost, since })
  }

  return out.sort((a, b) => a.since - b.since)
}

// One pass: list the logs (every 30 s), read what grew within the budget,
// smallest growth first so live sessions stay current, then sum. Runs only
// where the fleet is shown; a pass still running makes the next one wait.
async function usageTick($: EngineInterface, home: string, now: number, busy: Entry[]) {
  if (isScanning || (isFirstPassDone && now - tickedAt < USAGE_MS)) return
  isScanning = true
  tickedAt = now
  try {
    if (!isScanLoaded) await loadScans($)
    if (now - listedAt >= LIST_MS || listed.size === 0) {
      const found = await listLogs($, home, now)
      // An empty listing where there were logs is a hiccup, not a month gone.
      if (found.size === 0 && listed.size > 0) return
      listed.clear()
      for (const [p, l] of found) listed.set(p, l)
      for (const p of [...scans.keys()]) if (!found.has(p)) forget(p)
      listedAt = now
    } else {
      // Between listings, the logs being written now: a stat each.
      for (const [p, l] of listed) {
        if (l.mtime < now - 10 * 60_000) continue
        const st = await $.fs.stat(p).catch(() => null)
        if (st) listed.set(p, { ...l, size: st.size, mtime: st.mtimeMs })
      }
    }
    const pending = [...listed]
      .map(([p, l]) => ({ p, l, grew: l.size - (scans.get(p)?.offset ?? 0) }))
      .filter(x => x.grew !== 0 || !scans.has(x.p))
      .sort((a, b) => a.grew - b.grew)
    let budget = BUDGET
    for (const { p, l } of pending) {
      if (budget <= 0) break
      budget -= await scanFile($, p, l.size, l.mtime, l.provider, budget, now).catch(() => 0)
    }
    let done = 0
    let of = 0
    for (const [p, l] of listed) {
      of += l.size
      done += Math.min(l.size, scans.get(p)?.offset ?? 0)
    }
    // Ready while every log is read to its end: a log that reset, or many new
    // ones, shows "reading logs" again rather than a partial total.
    isFirstPassDone = budget > 0
    for (const s of scans.values()) prune(s, now)

    const offsetMs = await zoneOffset($, now)
    const p = await claudePlanNow($, home, now)
    const t = totals(scans.values(), now, offsetMs)
    const codex = codexCard()
    const multiples: Usage['multiples'] = []
    if (p.claudeMonthly && t.byProvider.claude > 0 && t.unpricedBy.claude === 0) {
      multiples.push({ text: multiple(t.byProvider.claude / p.claudeMonthly), of: `Claude ${p.claude}` })
    }
    if (codex?.monthly && t.byProvider.codex > 0 && t.unpricedBy.codex === 0) {
      multiples.push({ text: multiple(t.byProvider.codex / codex.monthly), of: `Codex ${codex.card.plan}`.trim() })
    }
    const paths = new Map<string, string>()
    for (const d of busy) {
      const path = await transcriptPath($, `${home}/.claude/projects`, d, now)
      if (path) paths.set(d.sessionId, path)
    }
    const next: Usage = {
      isReady: isFirstPassDone,
      done,
      of,
      claude: await claudeCard($, p.claude),
      codex: codex?.card ?? null,
      value: t.value,
      claudeValue: t.byProvider.claude,
      codexValue: t.byProvider.codex,
      unpriced: t.unpriced,
      multiples,
      days: t.days,
      firstDay: t.firstDay,
      offsetMs,
      models: t.models.slice(0, MODELS_MAX),
      projects: t.projects.slice(0, PROJECTS_MAX),
      now: liveTurns(busy, paths),
    }
    const json = JSON.stringify(next)
    if (json !== usageWritten) {
      usageWritten = json
      await update($, usage, () => next)
    }
    if (isDirty && isFirstPassDone && now - savedAt >= SAVE_MS) await saveScans($, now)
  } finally {
    isScanning = false
  }
}

// ---- Antigravity (agy): the live sessions, found cheaply ----

// `ps` for the agy pids at most this often; the args check and `lsof` only
// when those pids or the presence folder's locks change, and at least every
// AGY_LSOF_MS (a process might move to another lock: not seen, not ruled out).
const AGY_PS_MS = 8_000
const AGY_LSOF_MS = 60_000
let agyPids: number[] = []
let agyEvery = new Set<number>()
// Each pid's parent from the last ps look: links a bridge relay to its agy pane.
let agyParents = new Map<number, number>()
let agyPsAt = -Infinity
let agyKey = ''
let agyAt = -Infinity
let agyProcs = new Map<number, AgyProc>()
let agyUid: string | null = null
const agyTails = new Map<string, { stamp: string; info: AgyTail }>()
const agyPeerFiles = new Map<string, { stamp: string; record: unknown }>()

// pid -> whether that headless run is a bridge relay (its grandparent an agy process), from
// one ps look of its own. Asked only for a headless run whose text carries a mark and that the
// last agy scan did not link (a session that is not the conductor never scans), so most polls
// run nothing. Any trouble (no ps, a hung one past 1.5 s): false, kept, and the run is read as
// any session is, so a real ask is never hidden.
const relayPids = new Map<number, boolean>()
async function isRelayPid($: EngineInterface, pid: number) {
  const known = relayPids.get(pid)
  if (known !== undefined) return known
  const text = await $.process
    .run(['ps', '-axo', 'pid=,ppid=,comm='], { timeoutMs: 1500 })
    .then(r => r.stdout)
    .catch(() => '')
  const found = parseAgyPs(text)
  const up = found.parents.get(found.parents.get(pid) ?? -1)
  const is = up !== undefined && found.agy.includes(up)
  relayPids.set(pid, is)

  return is
}

async function agyRun($: EngineInterface, argv: string[]) {
  return $.process
    .run(argv, { timeoutMs: 5000 })
    .then(r => r.stdout)
    .catch(() => '')
}

// The bridge's armed inboxes (/tmp/agy-claude-bridge-<uid>/peers), for labels;
// each file re-read only when it changed.
async function agyPeerRecords($: EngineInterface) {
  if (agyUid === null) agyUid = (await agyRun($, ['id', '-u'])).trim()
  if (!/^\d+$/.test(agyUid)) return []
  const dir = `/tmp/agy-claude-bridge-${agyUid}/peers`
  const files = (await $.fs.list(dir).catch(() => [])).filter(f => f.kind === 'file' && f.name.endsWith('.json'))
  const out: unknown[] = []
  for (const f of files) {
    const stamp = `${f.mtimeMs}:${f.size}`
    let hit = agyPeerFiles.get(f.name)
    if (hit?.stamp !== stamp) {
      let record: unknown = null
      try {
        record = JSON.parse(await $.fs.read(`${dir}/${f.name}`))
      } catch {
        record = null
      }
      hit = { stamp, record }
      agyPeerFiles.set(f.name, hit)
    }
    out.push(hit.record)
  }
  for (const name of agyPeerFiles.keys()) if (!files.some(f => f.name === name)) agyPeerFiles.delete(name)

  return out
}

// The live Antigravity sessions, busy first. Any trouble: none, as if there
// were no agy here; it never stops the Claude Code fleet from being read.
// The Antigravity scan, apart from the poll: one at a time, its result written into the board
// when it lands (and kept for the next poll's board). Its ps and lsof each time out at 5 s.
let agyLast: AgyPeer[] = []
let isAgyScanning = false
function agyKick($: EngineInterface, home: string, now: number) {
  if (isAgyScanning) return
  isAgyScanning = true
  void agyFleet($, home, now)
    .catch(() => [] as AgyPeer[])
    .then(async found => {
      if (JSON.stringify(found) === JSON.stringify(agyLast)) return
      agyLast = found
      await update($, board, b => (b.fleet ? { ...b, fleet: { ...b.fleet, agy: found } } : b))
    })
    .catch(() => undefined)
    .finally(() => {
      isAgyScanning = false
    })
}

async function agyFleet($: EngineInterface, home: string, now: number): Promise<AgyPeer[]> {
  const root = `${home}/.gemini/antigravity-cli`
  const locks = (await $.fs.list(`${root}/presence`).catch(() => [])).filter(f => f.kind === 'file' && f.name.endsWith('.lock'))
  if (locks.length === 0) {
    agyPids = []
    agyKey = ''
    agyParents = new Map()

    return []
  }
  if (now - agyPsAt >= AGY_PS_MS) {
    const found = parseAgyPs(await agyRun($, ['ps', '-axo', 'pid=,ppid=,comm=']))
    agyPids = found.agy
    agyEvery = found.every
    agyParents = found.parents
    agyPsAt = now
  }
  if (agyPids.length === 0) return []
  const key = `${agyPids.join(',')}|${locks.map(f => f.name).sort().join(',')}`
  if (key !== agyKey || now - agyAt >= AGY_LSOF_MS) {
    const headless = agyHeadless(await agyRun($, ['ps', '-o', 'pid=,args=', '-p', agyPids.join(',')]))
    const shown = agyPids.filter(pid => !headless.has(pid))
    agyProcs = shown.length > 0 ? parseAgyLsof(await agyRun($, ['lsof', '-a', '-p', shown.join(','), '-Fpfn'])) : new Map()
    agyKey = key
    agyAt = now
  }
  const started = new Map(locks.map(f => [f.name.slice(0, -5), f.mtimeMs / 1000]))
  const names = agyPeerNames(await agyPeerRecords($), agyEvery)
  const out: AgyPeer[] = []
  for (const [pid, proc] of agyProcs) {
    if (!agyEvery.has(pid)) continue
    for (const id of proc.locks) {
      const path = `${root}/brain/${id}/.system_generated/logs/transcript_full.jsonl`
      const stat = await $.fs.stat(path).catch(() => null)
      const stamp = stat ? `${stat.mtimeMs}:${stat.size}` : 'none'
      let hit = agyTails.get(id)
      if (hit?.stamp !== stamp) {
        const info = stat ? agyTail(await readTailBytes($, path, stat.size, TAIL_BYTES)) : agyTail('')
        if (stat && stat.size > TAIL_BYTES && (!info.said || !info.model)) {
          const wide = agyTail(await readTailBytes($, path, stat.size, WIDE_TAIL_BYTES))
          info.said ||= wide.said
          info.saidAt ??= wide.saidAt
          info.model ||= wide.model
        }
        hit = { stamp, info }
        agyTails.set(id, hit)
      }
      const hookText = await $.fs.read(`${home}/.claude/fleet-agy/status/${id}.json`).catch(() => '')
      const hook = hookText ? parseAgyHook(hookText, id, pid, started.get(id) ?? null) : null
      const st = agyState(hit.info, stat ? stat.mtimeMs / 1000 : null, now / 1000, hook, started.get(id) ?? null)
      const folder = agyLabel(proc.cwd.replace(/\/+$/, '').split('/').pop())
      out.push({
        id,
        pid,
        name: names.get(id) || folder || id.slice(0, 8),
        cwd: agyDefuse(proc.cwd),
        state: st.state,
        isExact: st.isExact,
        since: st.since * 1000,
        said: hit.info.said.slice(0, TEXT_MAX),
        outline: agyOutline(hit.info.said),
        model: agyDefuse(hit.info.model),
      })
    }
  }
  for (const id of agyTails.keys()) if (!out.some(a => a.id === id)) agyTails.delete(id)
  // One label twice: each gets its conversation's first characters.
  const uses = new Map<string, number>()
  for (const a of out) uses.set(a.name, (uses.get(a.name) ?? 0) + 1)
  for (const a of out) a.name = `agy:${(uses.get(a.name) ?? 0) > 1 ? `${a.name}#${a.id.slice(0, 4)}` : a.name}`
  const rank = { busy: 0, quiet: 1, idle: 2 }

  return out.sort((a, b) => rank[a.state] - rank[b.state] || a.since - b.since)
}

async function findPane($: EngineInterface, id: string = PANE) {
  return (await $.ui.panes().catch(() => [])).find(p => p.id === id)
}

// The conductor's sidebar: opened unasked in fullscreen (the engine places it
// from 144 columns, 110 once asked for), closed again when the conductor ends.
// A pane opened by /fleet is left alone; one closed by hand stays shut.
// Resolves true when it opened the pane, so the caller polls again at once
// for what only the sidebar reads (busy texts, ages).
async function syncPane($: EngineInterface, isConducting: boolean) {
  const mode = await read($, paneMode)
  const pane = await findPane($)
  if (isConducting) {
    if (isFullscreen && !pane && (mode === 'none' || mode === 'auto')) {
      await update($, paneMode, () => 'auto' as PaneMode)
      // Resolves at once either way: placed, or { isPlaced: false } while it waits for width.
      await $.ui.open({ id: PANE, title: TITLE })

      return true
    }

    return false
  }
  if (pane && mode === 'auto') await $.ui.close({ id: PANE })
  if (mode === 'auto' || mode === 'dismissed') await update($, paneMode, () => 'none' as PaneMode)

  return false
}

// The Usage pane, by the sidebar's rules: the conductor docks it in fullscreen
// and closes it again when it steps down; one opened by /fleet-usage is left
// alone; one closed by hand stays shut until /fleet-usage.
async function syncUsagePane($: EngineInterface, isConducting: boolean) {
  const mode = await read($, usageMode)
  const pane = await findPane($, USAGE_PANE)
  if (isConducting) {
    if (isFullscreen && !pane && (mode === 'none' || mode === 'auto')) {
      await update($, usageMode, () => 'auto' as PaneMode)
      await $.ui.open({ id: USAGE_PANE, title: USAGE_TITLE })

      return true
    }

    return false
  }
  if (pane && mode === 'auto') await $.ui.close({ id: USAGE_PANE })
  if (mode === 'auto' || mode === 'dismissed') await update($, usageMode, () => 'none' as PaneMode)

  return false
}

async function poll($: EngineInterface, isRepoll = false): Promise<void> {
  if (isPolling) return
  isPolling = true
  let isOpened = false
  try {
    const home = await $.env.get('HOME')
    if (!home) return
    const root = `${home}/.claude`
    homeDir = home
    const [self, now, entries, conductorText, pane, usagePane] = await Promise.all([
      $.session.id(),
      $.clock.now(),
      readRegistry($, `${root}/sessions`),
      $.fs.read(`${root}/conductor.json`).catch(() => ''),
      findPane($),
      findPane($, USAGE_PANE),
    ])
    projectsDir = `${root}/projects`
    const c = parseConductor(conductorText)
    const fresh = c && isBeatFresh(c, now) ? c : null
    const isSelf = fresh !== null && fresh.sessionId === self
    // The whole fleet is read in the conductor, and wherever the sidebar is open.
    const wantsFleet = isSelf || pane !== undefined
    const asked = (d: Entry) => d.status === 'waiting' || d.status === 'idle' || d.status === 'shell'
    const others = entries.filter(d => d.sessionId !== self && (wantsFleet || asked(d)))
    const live = await aliveSet($, [...others.map(d => d.pid), ...(fresh ? [fresh.pid] : [])], now)
    const isLive = fresh !== null && live.has(fresh.pid)

    const needs: Need[] = []
    const busy: Peer[] = []
    const idle: Peer[] = []
    const headless: Headless[] = []
    let total = 0
    pidOf = new Map(others.filter(d => live.has(d.pid)).map(d => [d.sessionId, d.pid]))
    for (const d of others) {
      if (!live.has(d.pid)) continue
      // A headless run (claude -p, the SDK, a bridge relay) is not a work session: out of
      // busy, idle and the count, one line in the pane. A need of one still shows as a need.
      const isHead = isHeadless(d)
      const head = (): Headless => ({
        sessionId: d.sessionId,
        name: displayName(d),
        pid: d.pid,
        since: d.startedAt ?? d.statusUpdatedAt ?? 0,
        relayOf: relayOf(d.pid, agyParents, agyLast),
      })
      if (!isHead) total += 1
      const peer = (info: TailInfo): Peer => ({
        sessionId: d.sessionId,
        name: displayName(d),
        cwd: d.cwd ?? '',
        since: d.statusUpdatedAt ?? 0,
        said: info.said.slice(0, TEXT_MAX),
        outline: outlineOf(d.sessionId, info.said),
        model: pane ? info.model : '',
        act: pane ? info.act : null,
      })
      if (d.status === 'busy') {
        if (isHead) {
          headless.push(head())
          continue
        }
        // A busy session's transcript is read only for the sidebar, which shows it.
        busy.push(peer(pane ? await tailInfo($, projectsDir, d, now) : NO_TAIL))
        continue
      }
      if (!asked(d)) continue
      // One blocked on a prompt is read only for the sidebar too: its waiting call.
      const info = d.status === 'waiting' ? (pane ? await tailInfo($, projectsDir, d, now) : NO_TAIL) : await tailInfo($, projectsDir, d, now)
      // A bridge relay's text carries other sessions' words (it mirrors their replies into its
      // pane): a mark there is someone else's ask, never its own. A prompt still is.
      const isMarked = [RUN_MARK, HERE_MARK, QUESTION_MARK].some(m => info.said.includes(m))
      const isRelay = isHead && isMarked && d.status !== 'waiting' && (head().relayOf !== '' || (await isRelayPid($, d.pid)))
      const need = classify(d, d.status === 'waiting' || isRelay ? '' : info.said)
      if (need) needs.push(pane ? { ...need, model: info.model, act: info.act } : need)
      else if (isHead) headless.push(head())
      // "shell": its turn ended while a background command it started still runs. That is
      // work going on, so it counts and draws as busy; an ask in its text is still a need.
      else if (d.status === 'shell') busy.push(peer(info))
      else idle.push(peer(info))
    }
    for (const id of outlines.keys()) if (!others.some(d => d.sessionId === id)) outlines.delete(id)
    for (const pid of relayPids.keys()) if (!others.some(d => d.pid === pid)) relayPids.delete(pid)
    const isConducting = isLive && isSelf
    // Peers stop being sent to a conductor stuck in its own dialog (fleet.py's hook
    // stands down then too). Its own pane keeps its sidebar and task context.
    const isRouting = isLive && blockedFor(fresh, entries.find(d => d.pid === fresh.pid), now) <= BLOCKED_TTL_S
    const conductor = isRouting && !isSelf ? fresh.name?.trim() || 'the conductor' : null
    const showsFleet = wantsFleet && (isConducting || pane !== undefined)
    // The Antigravity sessions the last scan found: the scan runs on its own (agyKick below),
    // so a slow or hung ps or lsof never holds back the needs, the band or this poll.
    if (!showsFleet) agyLast = []
    const fleet: Fleet | null = showsFleet ? { total, busy: busy.sort((a, b) => a.since - b.since), idle, agy: agyLast, headless } : null
    const next: Board = { needs: order(needs), conductor, isConducting, fleet }
    const json = JSON.stringify(next)
    if (json !== lastWritten) {
      lastWritten = json
      await update($, board, () => next)
    }
    if (fleet) agyKick($, home, now)
    if (fleet) await readTasks($, `${root}/conductor-tasks.json`)
    // Usage is read only while its pane is open, apart from the poll, so the
    // band and the sidebar never wait on a read of the logs.
    if (usagePane) {
      const working = entries.filter(d => d.status === 'busy' || d.status === 'waiting')
      const up = await aliveSet($, working.map(d => d.pid), now)
      const busyNow = working.filter(d => d.sessionId === self || up.has(d.pid))
      void usageTick($, home, now, busyNow).catch(() => undefined)
    }
    if (pane || usagePane) await update($, tick, () => now)
    // Usage first: panes share one dock as tabs and the latest open is the one
    // shown, so the sidebar, opened after it, stays in front.
    isOpened = await syncUsagePane($, isConducting)
    isOpened = (await syncPane($, isConducting)) || isOpened
  } finally {
    isPolling = false
  }
  if (isOpened && !isRepoll) await poll($, true)
}

// A box's name clicked in the Fleet pane: the iTerm tab that session runs in, in front.
// Its process's terminal (ps), then the iTerm session on that tty (AppleScript), selected
// with its tab and window, and iTerm activated. iTerm not running: nothing is started. No
// tty (a headless run, a session gone) or a terminal that is no iTerm tab (Terminal, the
// desktop app): a toast says so, and nothing else moves. The tty is passed as an argument,
// never put into the script's text.
const FRONT = [
  'on run argv',
  'set want to item 1 of argv',
  'if application "iTerm" is not running then return "no iTerm"',
  'tell application "iTerm"',
  'repeat with w in windows',
  'repeat with t in tabs of w',
  'repeat with s in sessions of t',
  'if tty of s is want then',
  'select w',
  'select t',
  'select s',
  'activate',
  'return "ok"',
  'end if',
  'end repeat',
  'end repeat',
  'end repeat',
  'end tell',
  'return "not found"',
  'end run',
]

export async function openSession($: EngineInterface, pid: number | undefined, name: string) {
  const say = (why: string) => $.ui.toast(`${name}: ${why}`, { timeoutMs: 6000 })
  if (!pid) return say('no process known for it yet')
  const tty = (
    await $.process
      .run(['ps', '-o', 'tty=', '-p', String(pid)], { timeoutMs: 3000 })
      .then(r => r.stdout)
      .catch(() => '')
  ).trim()
  if (!/^ttys\d+$/.test(tty)) return say('no terminal to open (a headless run, or gone)')
  const out = (
    await $.process
      .run(['osascript', ...FRONT.flatMap(line => ['-e', line]), `/dev/${tty}`], { timeoutMs: 5000 })
      .then(r => r.stdout)
      .catch(() => '')
  ).trim()
  if (out === 'ok') return
  say(out === 'no iTerm' ? 'iTerm is not running' : out === 'not found' ? 'its terminal is not an iTerm tab' : 'iTerm did not answer')
}

// A busy peer's name clicked in the band: the start of what it last said.
async function showBusy($: EngineInterface, peer: Peer) {
  const dir = projectsDir ?? `${(await $.env.get('HOME')) ?? ''}/.claude/projects`
  const entry: Entry = { pid: 0, sessionId: peer.sessionId, cwd: peer.cwd }
  const text = await lastText($, dir, entry, await $.clock.now()).catch(() => '')
  $.ui.toast(`${peer.name} (busy): ${text ? oneLine(text, 160) : '(no text yet)'}`, { timeoutMs: 8000 })
}

// The Fleet pane as rows, as it was drawn before the boxes, word for word:
// what the boxes' render falls back to when it fails (its .catch), with a line
// saying why, so a tree a build refuses never leaves the pane empty.
async function drawRows($: EngineInterface, e: RenderInput<'Pane'>, note: string) {
    const { Box, Button, Text } = $.ui.resolve(e)
    const { needs, fleet } = await read($, board)
    const now = await read($, tick)
    const open = await read($, expanded)
    const listed = await read($, tasks)
    if (!fleet) return <Text dimColor>Reading the fleet…</Text>

    const blocks = paneBlocks(needs, fleet, now, e.props.bodyColumns)
    const heads = headlessLines(fleet.headless ?? [], now, e.props.bodyColumns)
    const taskRows = taskBlocks(listed.items, now, e.props.bodyColumns)
    const moreTasks = listed.total - listed.items.length
    const count = (section: Block['section']) => blocks.filter(b => b.section === section).length
    const header = (section: Block['section'], label: string) =>
      count(section) > 0 ? <Text dimColor>{`${label} (${count(section)})`}</Text> : null

    function row(b: Block) {
      const isOpen = open === b.sessionId
      const toggle = () => update($, expanded, cur => (cur === b.sessionId ? null : b.sessionId))
      const head =
        b.section === 'needs' ? (
          <Text color="error" bold>
            ● {b.name}
          </Text>
        ) : b.section === 'busy' ? (
          <Text>◐ {b.name}</Text>
        ) : b.section === 'tasks' ? (
          <Text>□ {b.name}</Text>
        ) : b.section === 'agy' ? (
          <Text dimColor>◇ {b.name}</Text>
        ) : (
          <Text dimColor>○ {b.name}</Text>
        )
      const body = isOpen ? (b.full ? [b.full] : ['(no text yet)']) : b.lines

      return (
        <Box key={`row-${b.sessionId}`} flexDirection="column">
          <Button key={`s-${b.sessionId}`} plain onPress={toggle}>
            {head}
            {b.tag !== '' && <Text dimColor> · {b.tag}</Text>}
          </Button>
          {body.map(line => (
            <Text dimColor={b.section !== 'needs'} wrap={isOpen ? 'wrap' : 'truncate-end'}>
              {'  '}
              {line}
            </Text>
          ))}
        </Box>
      )
    }

    return (
      <Box flexDirection="column">
        {note !== '' && <Text color="warning" wrap="truncate-end">{note}</Text>}
        {needs.length === 0 && <Text dimColor>needs you: none</Text>}
        {header('needs', 'needs you')}
        {blocks.filter(b => b.section === 'needs').map(row)}
        {header('busy', 'busy')}
        {blocks.filter(b => b.section === 'busy').map(row)}
        {header('idle', 'idle')}
        {blocks.filter(b => b.section === 'idle').map(row)}
        {header('agy', 'agy · Antigravity, shown only')}
        {blocks.filter(b => b.section === 'agy').map(row)}
        {heads.map(line => (
          <Text dimColor wrap="truncate-end">
            {line}
          </Text>
        ))}
        {blocks.length === 0 && heads.length === 0 && <Text dimColor>No other sessions.</Text>}
        <Text> </Text>
        {listed.total === 0 && !listed.error && <Text dimColor>open tasks: none</Text>}
        {listed.total > 0 && <Text dimColor>{`open tasks (${listed.total})`}</Text>}
        {taskRows.map(row)}
        {moreTasks > 0 && <Text dimColor>{`  +${moreTasks} more in conductor-tasks.json`}</Text>}
        {listed.error !== '' && <Text color="warning">{listed.error}</Text>}
        {blocks.length + taskRows.length > 0 && <Text dimColor>click a name for its full text</Text>}
      </Box>
    )
}

export const register: Register = on => {
  let timer: { cancel: () => void } | undefined

  on('session.start', async ($, e, next) => {
    const started = await next(e)
    await $.command.register({
      name: 'fleet',
      description: 'Open or close the Fleet sidebar: every other session, the ones that need you first',
    })
    await $.command.register({
      name: 'fleet-usage',
      description: 'Open or close the Usage pane: plan limits, 30 days of API value, live turns, models, projects',
    })
    timer?.cancel()
    void poll($).catch(() => undefined)
    timer = $.clock.every(POLL_MS, () => void poll($).catch(() => undefined))

    return started
  })

  // /fleet: a toggle, asked by the person, so the engine places it at any width.
  on('command.run', { command: 'fleet' }, async $ => {
    // One still waiting for width (not placed) is placed by asking, not closed.
    const pane = await findPane($)
    if (pane?.isPlaced && pane.isShown) {
      await update($, paneMode, () => 'dismissed' as PaneMode)
      await $.ui.close({ id: PANE })

      return { text: 'Fleet sidebar closed.' }
    }
    await update($, paneMode, () => 'hand' as PaneMode)
    const opened = await $.ui.open({ id: PANE, title: TITLE })
    void poll($).catch(() => undefined)

    return { text: opened.isPlaced ? 'Fleet sidebar opened.' : `Fleet sidebar waiting: ${opened.reason}` }
  })

  // /fleet-usage: the Usage pane's toggle, as /fleet is the sidebar's.
  on('command.run', { command: 'fleet-usage' }, async $ => {
    const pane = await findPane($, USAGE_PANE)
    if (pane?.isPlaced && pane.isShown) {
      await update($, usageMode, () => 'dismissed' as PaneMode)
      await $.ui.close({ id: USAGE_PANE })

      return { text: 'Usage pane closed.' }
    }
    await update($, usageMode, () => 'hand' as PaneMode)
    const opened = await $.ui.open({ id: USAGE_PANE, title: USAGE_TITLE })
    void poll($).catch(() => undefined)

    return { text: opened.isPlaced ? 'Usage pane opened.' : `Usage pane waiting: ${opened.reason}` }
  })

  // Closed by the person's own mark or key: it stays shut until /fleet. Only
  // observes: every close goes on, this one included, whatever happens here.
  on('ui.close', async ($, e, next) => {
    if (e.id === PANE && e.origin.kind === 'person') {
      await update($, paneMode, () => 'dismissed' as PaneMode).catch(() => undefined)
    }
    if (e.id === USAGE_PANE && e.origin.kind === 'person') {
      await update($, usageMode, () => 'dismissed' as PaneMode).catch(() => undefined)
    }

    return next(e)
  })

  // The conductor's open tasks ride on each of its prompts, typed or started by
  // a notification. Fails open: any trouble here, and the prompt goes on as is.
  on('prompt.submit', async ($, e, next) => {
    const line = e.command === undefined ? await tasksForPrompt($).catch(() => '') : ''

    return next(line ? { ...e, context: [...(e.context ?? []), line] } : e)
  })

  // A compaction may drop the list from the conversation: send it whole next time.
  on('session.compact', async ($, e, next) => {
    const done = await next(e)
    if (e.agentId === undefined) told = null

    return done
  })

  // The Fleet pane: every session in a box (hooks/boxes.ts). Its .catch draws
  // the rows the pane had before, so a build that refuses the boxes shows those.
  on('ui.render', { component: 'Pane', requestId: PANE }, async ($, e) => {
    if (e.props.placement === 'dock') isFullscreen = true
    const { Box, Button, Text } = $.ui.resolve(e)
    const { needs, fleet } = await read($, board)
    const now = await read($, tick)
    const open = await read($, expanded)
    const listed = await read($, tasks)
    if (!fleet) return <Text dimColor>Reading the fleet…</Text>

    const boxes = [...fleetBoxes(needs, fleet, listed.items, now, e.props.bodyColumns, open), ...agyBoxes(fleet.agy ?? [], now, e.props.bodyColumns, open, homeDir)]
    const heads = headlessLines(fleet.headless ?? [], now, e.props.bodyColumns)
    const taskRows = taskBlocks(listed.items, now, e.props.bodyColumns)
    const moreTasks = listed.total - listed.items.length
    const count = (section: FleetBox['section']) => boxes.filter(b => b.section === section).length
    const header = (section: FleetBox['section'], label: string) =>
      count(section) > 0 ? <Text dimColor>{`${label} (${count(section)})`}</Text> : null
    const toggle = (id: string) => update($, expanded, cur => (cur === id ? null : id))
    // A box's pid: a Claude Code session's from the registry, an agy pane's from its scan.
    const agyPid = new Map((fleet.agy ?? []).map(a => [`agy-${a.id}`, a.pid]))
    const pidFor = (id: string) => pidOf.get(id) ?? agyPid.get(id)

    // A tone as the terminal paints it; every piece is cut to its cells already.
    // Only the props the rows drew with on every build: color, bold, dimColor
    // (and wrap in a row Box, as the band has it), no key on a Text.
    function seg(s: Seg) {
      if (s.tone === 'alarm' || s.tone === 'alarmBold') {
        return (
          <Text color="error" bold={s.tone === 'alarmBold'}>
            {s.text}
          </Text>
        )
      }

      return (
        <Text dimColor={s.tone === 'dim'} bold={s.tone === 'bold'}>
          {s.text}
        </Text>
      )
    }

    // A session's box. Its top edge unfolds it, except the mark and name, which bring the
    // session's iTerm tab to the front. A title cut to nothing leaves the edge one Button.
    function box(b: FleetBox) {
      const [from, to] = b.name
      const name = b.head
        .slice(from, to)
        .map(p => p.text)
        .join('')
        .replace(/^\S+\s+/, '')
      const edge =
        to > from && from > 0 ? (
          <Box flexDirection="row">
            <Button key={`e-${b.sessionId}`} plain onPress={() => toggle(b.sessionId)}>
              {b.head.slice(0, from).map(p => seg(p))}
            </Button>
            <Button key={`o-${b.sessionId}`} plain onPress={() => void openSession($, pidFor(b.sessionId), name)}>
              {b.head.slice(from, to).map(p => seg(p))}
            </Button>
            <Button key={`s-${b.sessionId}`} plain onPress={() => toggle(b.sessionId)}>
              {b.head.slice(to).map(p => seg(p))}
            </Button>
          </Box>
        ) : (
          <Button key={`s-${b.sessionId}`} plain onPress={() => toggle(b.sessionId)}>
            {b.head.map(p => seg(p))}
          </Button>
        )

      return (
        <Box key={`row-${b.sessionId}`} flexDirection="column">
          {edge}
          {b.body.map(r => (
            <Box key={r.key} flexDirection="row">
              {r.segs.map(p => seg(p))}
            </Box>
          ))}
        </Box>
      )
    }

    // An open-task row, as before the boxes.
    function row(b: Block) {
      const isOpen = open === b.sessionId
      const body = isOpen ? (b.full ? [b.full] : ['(no text yet)']) : b.lines

      return (
        <Box key={`row-${b.sessionId}`} flexDirection="column">
          <Button key={`s-${b.sessionId}`} plain onPress={() => toggle(b.sessionId)}>
            <Text>□ {b.name}</Text>
          </Button>
          {body.map(line => (
            <Text dimColor wrap={isOpen ? 'wrap' : 'truncate-end'}>
              {'  '}
              {line}
            </Text>
          ))}
        </Box>
      )
    }

    return (
      <Box flexDirection="column">
        {needs.length === 0 && <Text dimColor>needs you: none</Text>}
        {header('needs', 'needs you')}
        {boxes.filter(b => b.section === 'needs').map(box)}
        {header('busy', 'busy')}
        {boxes.filter(b => b.section === 'busy').map(box)}
        {header('idle', 'idle')}
        {boxes.filter(b => b.section === 'idle').map(box)}
        {header('agy', 'agy · Antigravity, shown only')}
        {boxes.filter(b => b.section === 'agy').map(box)}
        {heads.map(line => (
          <Text dimColor wrap="truncate-end">
            {line}
          </Text>
        ))}
        {boxes.length === 0 && heads.length === 0 && <Text dimColor>No other sessions.</Text>}
        <Text> </Text>
        {listed.total === 0 && !listed.error && <Text dimColor>open tasks: none</Text>}
        {listed.total > 0 && <Text dimColor>{`open tasks (${listed.total})`}</Text>}
        {taskRows.map(row)}
        {moreTasks > 0 && <Text dimColor>{`  +${moreTasks} more in conductor-tasks.json`}</Text>}
        {listed.error !== '' && <Text color="warning">{listed.error}</Text>}
        {boxes.length > 0 && <Text dimColor>click a name to open its tab, the edge for its full text</Text>}
        {boxes.length === 0 && taskRows.length > 0 && <Text dimColor>click a name for its full text</Text>}
      </Box>
    )
  }).catch(($, e, next) => {
    // The boxes failed (threw, or a tree this build refuses): the rows instead,
    // with why. A failure here too leaves the pane to the engine, as before.
    const why = `${next.error.kind === 'timeout' ? 'timed out' : 'failed'}${next.error.message ? `: ${next.error.message}` : ''}`

    return drawRows($, e, oneLine(`Boxes not drawn (${why}); the rows instead.`, 300))
  })

  // The Usage pane: rows cut at its width, none wrapped.
  on('ui.render', { component: 'Pane', requestId: USAGE_PANE }, async ($, e) => {
    if (e.props.placement === 'dock') isFullscreen = true
    const { Box, Text } = $.ui.resolve(e)
    const used = await read($, usage)
    const now = await read($, tick)
    if (used.of === 0 && !used.isReady) return <Text dimColor>Reading the logs…</Text>

    return (
      <Box flexDirection="column">
        {usageRows(used, now, e.props.bodyColumns).map((r: Row) => (
          <Text
            key={r.key}
            bold={r.tone === 'head'}
            dimColor={r.tone === 'dim'}
            color={r.tone === 'warn' ? 'warning' : undefined}
            wrap="truncate-end"
          >
            {r.text}
          </Text>
        ))}
      </Box>
    )
  })

  on('ui.render', { component: 'AbovePrompt' }, async ($, e, next) => {
    isFullscreen = e.viewport?.isFullscreen === true
    const { needs, conductor, isConducting, fleet } = await read($, board)
    // Elsewhere the band shows only when someone needs the operator; in the
    // conductor's own session it always shows.
    if (e.props.hasSurvey || (needs.length === 0 && !isConducting)) return next(e)
    // The sidebar docked beside the transcript already says it all.
    const pane = await findPane($)
    if (isFullscreen && pane?.isPlaced && pane.isShown) return next(e)

    const { Box, Button, Text } = $.ui.resolve(e)
    const width = Math.max(20, e.props.bodyColumns)
    const lines =
      isConducting && fleet ? layoutConductor(needs, fleet, width) : [layout(needs, conductor, width)]
    const shown = lines.slice(0, Math.max(1, e.props.maxRows))

    // Right-aligned, flush to the band's right edge, as todos does on the main
    // screen: a column as wide as the band, its rows pushed to the end.
    return (
      <Box flexDirection="column" alignItems="flex-end" width={e.props.bodyColumns}>
        {shown.map((pieces, n) => (
          <Box key={`line-${n}`} flexDirection="row">
            {pieces.map((p, i) => piece(p, n === 0 && i === 0))}
          </Box>
        ))}
      </Box>
    )

    function piece(p: Piece, isFirst: boolean) {
      if ('need' in p) {
        const { need } = p

        return (
          <Button
            key={`s-${need.sessionId}`}
            plain
            onPress={() => $.ui.toast(`${need.name}: ${need.detail}`, { timeoutMs: 8000 })}
          >
            {p.label}
          </Button>
        )
      }
      if ('peer' in p) {
        const { peer } = p

        return (
          <Button key={`s-${peer.sessionId}`} plain onPress={() => void showBusy($, peer)}>
            {p.label}
          </Button>
        )
      }

      return (
        <Text dimColor={p.isDim === true} bold={isFirst} wrap="truncate-end">
          {p.text}
        </Text>
      )
    }
  })
}
