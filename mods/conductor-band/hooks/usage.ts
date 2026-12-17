// The usage section's rules, with no engine calls: what a transcript line
// bills, how a file is scanned a piece at a time, what the last 30 days add up
// to, and how that fits in a narrow sidebar.
//
// The method is Vorssaint 3.4.5's "API value" (Services/AgentUsage): every
// model response in Claude Code's and Codex's local logs, priced at API list
// prices (./prices.ts). A response Claude Code writes on several lines (one
// per content block) counts once, keyed on message id + request id, each
// token count the largest any copy carries. Nothing here reaches the network.

import { CLAUDE, CLAUDE_PLANS, CODEX, CODEX_PLANS, US_ONLY, WEB_SEARCH } from './prices'
import type { PriceRow } from './prices'
import type { Usage, UsageCard } from '../types'

export const HOUR_MS = 3_600_000
export const DAY_MS = 86_400_000
export const WINDOW_DAYS = 30
// How long a file's per-response entries are kept for the "Now" rows.
export const RECENT_MS = 12 * HOUR_MS
// Keys remembered per file for merging copies of one response: the copies sit
// at most 16 usage lines apart in the logs measured, so 64 is ample.
export const TAIL_KEYS = 64

// ---- Prices ----

export type Price = {
  input: number
  output: number
  cacheRead: number
  cacheWrite: number
  cacheWriteLong: number
  fast: number | null
  long: readonly [number, number, number] | null
}

function toPrice(r: PriceRow): Price {
  return { input: r[1], output: r[2], cacheRead: r[3], cacheWrite: r[4], cacheWriteLong: r[5], fast: r[6], long: r[7] ?? null }
}

// Provider prefixes, snapshot dates and context tags vary by where a model
// runs; the family name does not ("us.anthropic.claude-opus-5-5[1m]").
export function normalizeModel(model: string) {
  let id = model.toLowerCase().trim()
  const at = id.indexOf('claude-')
  if (at >= 0) id = id.slice(at)
  if (id.startsWith('claude-')) id = id.replaceAll('.', '-')
  id = id.slice(id.lastIndexOf('/') + 1)
  for (const mark of ['@', '[']) {
    const i = id.indexOf(mark)
    if (i >= 0) id = id.slice(0, i)
  }

  return id
}

// A family matches at a word boundary: "claude-opus-5" is not "claude-opus-5-5",
// while a snapshot date after it ("-20261001") is the same model.
function matches(id: string, family: string) {
  if (!id.startsWith(family)) return false
  const rest = id.slice(family.length)
  if (rest === '') return true
  if (!'-_:'.includes(rest[0] ?? '')) return false
  const digits = /^\d*/.exec(rest.slice(1))?.[0] ?? ''

  return digits === '' || digits.length >= 4
}

const SIBLINGS = ['mini', 'nano', 'pro', 'lite', 'research', 'search', 'audio', 'realtime', 'transcribe', 'tts', 'cyber', 'image', 'law']
const priceCache = new Map<string, Price | null>()

// The longest family that matches; null for a model the list does not price
// (a sibling it does not name included: no figure beats a wrong one).
export function priceFor(model: string): Price | null {
  const known = priceCache.get(model)
  if (known !== undefined) return known
  const id = normalizeModel(model)
  const table = id.startsWith('claude-') ? CLAUDE : CODEX
  let best: PriceRow | undefined
  for (const r of table) if (matches(id, r[0]) && (!best || r[0].length > best[0].length)) best = r
  let price: Price | null = null
  if (best) {
    const rest = id.slice(best[0].length)
    price = SIBLINGS.some(s => rest.includes(s)) ? null : toPrice(best)
  }
  priceCache.set(model, price)

  return price
}

// What one response bills: input, cache writes (5 min + 1 h), cache reads, output.
export type Tokens = { input: number; cacheWrite: number; cacheRead: number; output: number; cacheWriteLong: number; webSearches: number }
export type Tier = 'standard' | 'fast' | 'unknown'
export type Billable = Tokens & { tier: Tier; isUsOnly: boolean }

// US dollars, or null when the model or its tier has no list price.
export function cost(b: Billable, model: string): number | null {
  const p = priceFor(model)
  if (!p) return null
  let m = 1
  if (b.tier === 'unknown') return null
  if (b.tier === 'fast') {
    if (p.fast === null) return null
    m = p.fast
  }
  if (b.isUsOnly) m *= US_ONLY
  let inRate = m
  let outRate = m
  if (p.long && b.input + b.cacheWrite + b.cacheRead > p.long[0]) {
    inRate *= p.long[1]
    outRate *= p.long[2]
  }
  const long = Math.min(Math.max(0, b.cacheWriteLong), b.cacheWrite)

  return (
    (b.input * p.input * inRate +
      (b.cacheWrite - long) * p.cacheWrite * inRate +
      long * p.cacheWriteLong * inRate +
      b.cacheRead * p.cacheRead * inRate +
      b.output * p.output * outRate) /
      1_000_000 +
    Math.max(0, b.webSearches) * WEB_SEARCH
  )
}

// "claude-opus-5-5" reads "Opus 5.5", "gpt-6-astra" reads "GPT-6 Astra".
export function displayModel(model: string) {
  const id = normalizeModel(model)
  if (!id) return ''
  const cap = (w: string) => (w ? w[0]!.toUpperCase() + w.slice(1) : w)
  const isNum = (w: string) => /^[\d.]+$/.test(w)
  if (id.startsWith('claude-')) {
    const family = id.split(':')[0] ?? id
    const parts = family
      .slice(7)
      .split('-')
      .filter(w => w && !(w.length >= 6 && /^\d+$/.test(w)) && !/^v\d/.test(w) && w !== 'latest')
    const words = parts.filter(w => !isNum(w))
    const version = parts.filter(isNum).join('.')

    return [cap(words[0] ?? ''), version, ...words.slice(1).map(cap)].filter(Boolean).join(' ')
  }
  if (!id.startsWith('gpt-')) return id
  let parts = id
    .slice(4)
    .split('-')
    .filter(w => w !== 'latest' && !(w.length >= 6 && /^\d+$/.test(w)))
  const n = parts.length
  if (n >= 4 && /^20\d\d$/.test(parts[n - 3] ?? '') && parts.slice(-2).every(w => /^\d\d$/.test(w))) parts = parts.slice(0, -3)
  const first = parts[0]
  if (!first) return 'GPT'
  const head = /^\d/.test(first) ? `GPT-${first}` : `GPT ${cap(first)}`

  return [head, ...parts.slice(1).map(cap)].join(' ')
}

// The folder a session ran in, as Vorssaint names a project: its last path
// part, a Claude worktree counted as the repository it belongs to.
export function projectName(cwd: string) {
  let path = cwd
  const wt = path.indexOf('/.claude/worktrees/')
  if (wt >= 0) path = path.slice(0, wt)
  path = path.replace(/\/+$/, '')

  return path.slice(path.lastIndexOf('/') + 1)
}

// A plan from what Claude Code records (`organizationType`, a rate-limit tier
// such as "default_claude_max_20x") or Codex's `plan_type`: its name and
// monthly list price (null where none is published).
export function claudePlan(organizationType: string, tier: string): { name: string; monthly: number | null } | null {
  const type = organizationType.toLowerCase()
  const recorded = `${tier.toLowerCase()} ${type}`
  const hit = CLAUDE_PLANS.find(p => recorded.includes(p[0]))
  if (hit) return { name: hit[1], monthly: hit[2] }
  const name = type.replace('claude_', '').replaceAll('_', ' ').trim()

  return name ? { name: name.replace(/\b\w/g, c => c.toUpperCase()), monthly: null } : null
}

export function codexPlan(planType: string): { name: string; monthly: number | null } | null {
  const raw = planType.trim().toLowerCase()
  if (!raw) return null
  const hit = CODEX_PLANS.find(p => p[0] === raw)

  return hit ? { name: hit[1], monthly: hit[2] } : { name: raw[0]!.toUpperCase() + raw.slice(1), monthly: null }
}

// ---- Scanning a file a piece at a time ----

// [cost, tokens, output tokens, responses, unpriced responses], per hour (UTC,
// epoch hours) and per "model\tproject".
export type Agg = [number, number, number, number, number]
// One remembered response: [key, hour, bucket, ts, input, cacheWrite,
// cacheRead, output, cacheWriteLong, webSearches, flags (1 fast, 2 US-only)].
export type TailEntry = [string, number, string, number, number, number, number, number, number, number, number]
// [ts, cost, output, model]: what the "Now" rows add up.
export type Recent = [number, number, number, string]
// Codex's own limits, as its last log line with them read them.
export type CodexWindow = { usedPercent: number; minutes: number; resetsAt: number }
export type CodexReading = { at: number; plan: string; primary: CodexWindow | null; secondary: CodexWindow | null }

export type FileScan = {
  provider: 'claude' | 'codex'
  offset: number
  size: number
  mtime: number
  // Inside a line too long to read whole (an image in a tool result): skip to its end.
  isSkipping: boolean
  hours: Record<string, Record<string, Agg>>
  tail: TailEntry[]
  // Hashes of the responses this file counted first (keyHash): a copy of one
  // in another file, as a forked or resumed session writes, is not counted again.
  keys: string[]
  recent: Recent[]
  // The last model, the time of the last prompt the person typed (0: none
  // seen) and whether a reply ended that turn.
  model: string
  promptAt: number
  isTurnOpen: boolean
  // Codex: where its running totals stood, and its settings.
  project: string
  lastTotal: number
  tier: Tier
  limits: CodexReading | null
}

export function newScan(provider: 'claude' | 'codex'): FileScan {
  return {
    provider,
    offset: 0,
    size: 0,
    mtime: 0,
    isSkipping: false,
    hours: {},
    tail: [],
    keys: [],
    recent: [],
    model: '',
    promptAt: 0,
    isTurnOpen: false,
    project: '',
    lastTotal: 0,
    tier: 'standard',
    limits: null,
  }
}

// Bytes a string takes as UTF-8, so offsets stay byte offsets.
export function utf8Length(text: string) {
  let n = 0
  for (let i = 0; i < text.length; i++) {
    const c = text.charCodeAt(i)
    if (c < 0x80) n += 1
    else if (c < 0x800) n += 2
    else if (c >= 0xd800 && c <= 0xdbff && i + 1 < text.length) {
      const d = text.charCodeAt(i + 1)
      if (d >= 0xdc00 && d <= 0xdfff) {
        n += 4
        i++
      } else n += 3
    } else n += 3
  }

  return n
}

const num = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) && v > 0 ? v : 0)
const obj = (v: unknown) => (v && typeof v === 'object' ? (v as Record<string, unknown>) : {})

function add(scan: FileScan, hour: number, bucket: string, a: Agg) {
  const h = (scan.hours[hour] ??= {})
  const cur = (h[bucket] ??= [0, 0, 0, 0, 0])
  for (let i = 0; i < 5; i++) cur[i] = (cur[i] ?? 0) + (a[i] ?? 0)
}

function remember(scan: FileScan, ts: number, c: number, output: number, model: string) {
  scan.recent.push([ts, c, output, model])
}

function billable(t: TailEntry): Billable {
  return {
    input: t[4],
    cacheWrite: t[5],
    cacheRead: t[6],
    output: t[7],
    cacheWriteLong: t[8],
    webSearches: t[9],
    tier: t[10] & 1 ? 'fast' : 'standard',
    isUsOnly: (t[10] & 2) !== 0,
  }
}

const total = (b: Tokens) => b.input + b.cacheWrite + b.cacheRead + b.output

// A response key in 11 characters: two 32-bit FNV-1a hashes, so 30 days of
// keys (tens of thousands) are kept between sessions without a likely clash.
export function keyHash(key: string) {
  let a = 0x811c9dc5
  let b = 0x01000193
  for (let i = 0; i < key.length; i++) {
    const c = key.charCodeAt(i)
    a = Math.imul(a ^ c, 0x01000193) >>> 0
    b = Math.imul(b ^ c, 0x811c9dc5) >>> 0
  }

  return (a.toString(36).padStart(7, '0') + (b >>> 11).toString(36)).slice(0, 11)
}

// Says whether this file may count a response, by its key's hash: false when
// another file counted it first.
export type Claim = (hash: string) => boolean

// One Claude Code transcript line, read as Vorssaint's ClaudeReader reads it.
// A prompt the person typed opens a turn unless one is open; an interruption or
// a local command's output closes it; a slash command's own line opens none; a
// reply that ends its turn closes it, and a reply with none open opens one. A
// reply with usage is a response, merged with its earlier copies by key.
export function claudeLine(scan: FileScan, line: string, claim?: Claim) {
  const isAssistant = line.includes('"type":"assistant"')
  if (!isAssistant) {
    if (!line.includes('"type":"user"') || line.includes('"tool_result"') || line.includes('"isSidechain":true')) return
    if (line.includes('"isMeta":true')) return
    let j: Record<string, unknown>
    try {
      j = JSON.parse(line)
    } catch {
      return
    }
    if (j.type !== 'user') return
    const ts = Date.parse(String(j.timestamp ?? ''))
    const content = obj(j.message).content
    const texts =
      typeof content === 'string'
        ? [content]
        : Array.isArray(content)
          ? content.map(b => obj(b)).filter(b => b.type === 'text' && typeof b.text === 'string').map(b => b.text as string)
          : []
    if (texts.some(t => t.startsWith('[Request interrupted by user') || t.trim().startsWith('<local-command-std'))) {
      scan.isTurnOpen = false

      return
    }
    if (texts.some(t => t.startsWith('<command-'))) return
    if (Number.isFinite(ts) && !scan.isTurnOpen) {
      scan.promptAt = ts
      scan.isTurnOpen = true
    }
    return
  }
  if (!line.includes('"usage"') && !line.includes('"stop_reason"')) return
  let j: Record<string, unknown>
  try {
    j = JSON.parse(line)
  } catch {
    return
  }
  if (j.type !== 'assistant') return
  const msg = obj(j.message)
  const ts = Date.parse(String(j.timestamp ?? ''))
  if (!Number.isFinite(ts)) return
  const stop = msg.stop_reason
  if (j.isSidechain !== true && (stop === 'end_turn' || stop === 'stop_sequence' || stop === 'max_tokens' || stop === 'refusal')) {
    scan.isTurnOpen = false
  } else if (j.isSidechain !== true && !scan.isTurnOpen) {
    // A reply with no open turn opens one, as after a resume.
    scan.isTurnOpen = true
    scan.promptAt = ts
  }
  const u = obj(msg.usage)
  const model = typeof msg.model === 'string' ? msg.model : ''
  if (!msg.usage || !model || model.startsWith('<')) return
  scan.model = model
  const id = typeof msg.id === 'string' ? msg.id : ''
  const req = typeof j.requestId === 'string' ? j.requestId : ''
  const key = id || req ? `${id}:${req}` : `${String(j.sessionId ?? '')}:${ts}`
  const project = typeof j.cwd === 'string' && j.cwd ? projectName(j.cwd) : ''
  const flags = (u.speed === 'fast' ? 1 : 0) | (u.inference_geo === 'us' ? 2 : 0)
  const fresh: TailEntry = [
    key,
    Math.floor(ts / HOUR_MS),
    `${model}\t${project}`,
    ts,
    num(u.input_tokens),
    num(u.cache_creation_input_tokens),
    num(u.cache_read_input_tokens),
    num(u.output_tokens),
    num(obj(u.cache_creation).ephemeral_1h_input_tokens),
    num(obj(u.server_tool_use).web_search_requests),
    flags,
  ]
  const at = scan.tail.findIndex(t => t[0] === key)
  if (at < 0) {
    const hash = keyHash(key)
    if (claim && !claim(hash)) return
    if (claim) scan.keys.push(hash)
    const b = billable(fresh)
    const c = cost(b, model)
    add(scan, fresh[1], fresh[2], [c ?? 0, total(b), b.output, 1, c === null ? 1 : 0])
    remember(scan, ts, c ?? 0, b.output, model)
    scan.tail.push(fresh)
    if (scan.tail.length > TAIL_KEYS) scan.tail.shift()

    return
  }
  // A later copy of the same response: each count the larger, billed by the difference.
  const old = scan.tail[at]!
  const merged: TailEntry = [...old]
  for (let i = 4; i <= 9; i++) merged[i] = Math.max(old[i] as number, fresh[i] as number)
  merged[10] = old[10] | fresh[10]
  if (merged.every((v, i) => v === old[i])) return
  const model0 = old[2].split('\t')[0] ?? model
  const was = cost(billable(old), model0)
  const now = cost(billable(merged), model0)
  const dTokens = total(billable(merged)) - total(billable(old))
  const dOut = merged[7] - old[7]
  const dCost = (now ?? 0) - (was ?? 0)
  const dUnpriced = (now === null ? 1 : 0) - (was === null ? 1 : 0)
  add(scan, old[1], old[2], [dCost, dTokens, dOut, 0, dUnpriced])
  remember(scan, old[3], dCost, dOut, model0)
  scan.tail[at] = merged
}

function codexWindow(v: unknown): CodexWindow | null {
  const w = obj(v)
  if (typeof w.used_percent !== 'number') return null

  return { usedPercent: w.used_percent, minutes: num(w.window_minutes), resetsAt: num(w.resets_at) * 1000 }
}

// One Codex rollout line: its settings, and each growth of its running token
// total as one response, priced like Vorssaint's CodexReader.
export function codexLine(scan: FileScan, line: string) {
  if (!line.includes('"turn_context"') && !line.includes('"token_count"') && !line.includes('"session_meta"')) return
  let j: Record<string, unknown>
  try {
    j = JSON.parse(line)
  } catch {
    return
  }
  const p = obj(j.payload)
  const ts = Date.parse(String(j.timestamp ?? ''))
  if (j.type === 'session_meta' || j.type === 'turn_context') {
    if (typeof p.cwd === 'string' && p.cwd) scan.project = projectName(p.cwd)
    if (j.type === 'turn_context' && typeof p.model === 'string' && p.model) scan.model = p.model
    if (typeof p.service_tier === 'string') {
      const t = p.service_tier.toLowerCase()
      scan.tier = t === 'default' || t === 'standard' ? 'standard' : t === 'fast' || t === 'priority' ? 'fast' : 'unknown'
    }
    return
  }
  if (j.type !== 'event_msg' || p.type !== 'token_count' || !Number.isFinite(ts)) return
  const limits = obj(p.rate_limits)
  const id = String(limits.limit_id ?? '').toLowerCase()
  if (p.rate_limits && (id === '' || id === 'codex') && (!scan.limits || ts >= scan.limits.at)) {
    scan.limits = {
      at: ts,
      plan: typeof limits.plan_type === 'string' ? limits.plan_type : (scan.limits?.plan ?? ''),
      primary: codexWindow(limits.primary),
      secondary: codexWindow(limits.secondary),
    }
  }
  const info = obj(p.info)
  const all = obj(info.total_token_usage)
  const sum = num(all.total_tokens)
  if (!info.total_token_usage || sum <= scan.lastTotal) return
  scan.lastTotal = sum
  const last = info.last_token_usage ? obj(info.last_token_usage) : all
  const input = num(last.input_tokens)
  const cached = Math.min(input, num(last.cached_input_tokens))
  const written = Math.min(input - cached, num(last.cache_write_input_tokens))
  const b: Billable = {
    input: input - cached - written,
    cacheWrite: written,
    cacheRead: cached,
    output: num(last.output_tokens),
    cacheWriteLong: 0,
    webSearches: 0,
    tier: scan.tier,
    isUsOnly: false,
  }
  const c = scan.model ? cost(b, scan.model) : null
  const model = scan.model || 'codex'
  add(scan, Math.floor(ts / HOUR_MS), `${model}\t${scan.project}`, [c ?? 0, total(b), b.output, 1, c === null ? 1 : 0])
  remember(scan, ts, c ?? 0, b.output, model)
}

// Feeds a piece of a file, read from `scan.offset` (always a line's start), to
// the scan: whole lines only. Returns the bytes it used; the caller adds them
// to the offset. A full piece (as long as was asked) with no line end is part
// of a line too long to read whole: it sets `isSkipping`, returns 0, and the
// caller finds that line's end in bytes (firstNewline), so offsets stay exact.
export function feed(scan: FileScan, text: string, isFull: boolean, now: number, claim?: Claim) {
  const end = text.lastIndexOf('\n')
  if (end < 0) {
    if (isFull) scan.isSkipping = true

    return 0
  }
  let at = 0
  while (at <= end) {
    const nl = text.indexOf('\n', at)
    const line = text.slice(at, nl)
    if (line && scan.provider === 'claude') claudeLine(scan, line, claim)
    else if (line) codexLine(scan, line)
    at = nl + 1
  }
  prune(scan, now)

  return utf8Length(text.slice(0, end + 1))
}

const B64 = new Int8Array(128)
'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/'.split('').forEach((c, i) => (B64[c.charCodeAt(0)] = i))

// The index of the first "\n" byte in base64 data, or -1.
export function firstNewline(base64: string) {
  const at = (i: number) => B64[base64.charCodeAt(i) & 127] ?? 0
  let n = 0
  for (let i = 0; i + 3 < base64.length; i += 4) {
    const a = at(i)
    const b = at(i + 1)
    const c = at(i + 2)
    const d = at(i + 3)
    const count = base64[i + 2] === '=' ? 1 : base64[i + 3] === '=' ? 2 : 3
    if (((a << 2) | (b >> 4)) === 10) return n
    if (count > 1 && (((b & 15) << 4) | (c >> 2)) === 10) return n + 1
    if (count > 2 && (((c & 3) << 6) | d) === 10) return n + 2
    n += count
  }

  return -1
}

// Drops what no figure reads any more: hours before the 30-day window (with a
// day's slack for time zones) and "Now" entries older than RECENT_MS.
export function prune(scan: FileScan, now: number) {
  const oldest = Math.floor((now - (WINDOW_DAYS + 1) * DAY_MS) / HOUR_MS)
  for (const h of Object.keys(scan.hours)) if (Number(h) < oldest) delete scan.hours[h]
  const since = now - RECENT_MS
  if (scan.recent.length > 0 && (scan.recent[0]?.[0] ?? 0) < since) scan.recent = scan.recent.filter(r => r[0] >= since)
}

// ---- The last 30 days ----

export type Share = { name: string; cost: number }
export type Totals = {
  // Oldest first, ending with today (local days).
  days: number[]
  firstDay: number
  value: number
  byProvider: { claude: number; codex: number }
  unpriced: number
  unpricedBy: { claude: number; codex: number }
  models: Share[]
  projects: Share[]
}

// The 30 local days ending today, as Vorssaint's month: from local midnight
// 29 days ago. `offsetMs` is the local zone's offset from UTC.
export function totals(scans: Iterable<FileScan>, now: number, offsetMs: number): Totals {
  const today = Math.floor((now + offsetMs) / DAY_MS) * DAY_MS - offsetMs
  const first = today - (WINDOW_DAYS - 1) * DAY_MS
  const end = today + DAY_MS
  const days = new Array<number>(WINDOW_DAYS).fill(0)
  const models = new Map<string, number>()
  const projects = new Map<string, number>()
  const out: Totals = {
    days,
    firstDay: first,
    value: 0,
    byProvider: { claude: 0, codex: 0 },
    unpriced: 0,
    unpricedBy: { claude: 0, codex: 0 },
    models: [],
    projects: [],
  }
  const names = new Map<string, string>()
  for (const scan of scans) {
    for (const [h, buckets] of Object.entries(scan.hours)) {
      const t = Number(h) * HOUR_MS
      if (t < first || t >= end) continue
      const day = Math.floor((t - first) / DAY_MS)
      for (const [bucket, a] of Object.entries(buckets)) {
        const [model = '', project = ''] = bucket.split('\t')
        const c = a[0]
        out.unpriced += a[4]
        out.unpricedBy[scan.provider] += a[4]
        days[day] = (days[day] ?? 0) + c
        out.value += c
        out.byProvider[scan.provider] += c
        let name = names.get(model)
        if (name === undefined) {
          name = displayModel(model) || model
          names.set(model, name)
        }
        models.set(name, (models.get(name) ?? 0) + c)
        if (project) projects.set(project, (projects.get(project) ?? 0) + c)
      }
    }
  }
  const ranked = (m: Map<string, number>) =>
    [...m].map(([name, c]) => ({ name, cost: c })).sort((a, b) => b.cost - a.cost || a.name.localeCompare(b.name))
  out.models = ranked(models)
  out.projects = ranked(projects)

  return out
}

// What one live session's turn has cost so far: its own responses and its
// subagents' since the turn began (a second's slack, as Vorssaint allows).
export function turnSoFar(scans: FileScan[], since: number) {
  let c = 0
  let written = 0
  for (const s of scans) {
    for (const r of s.recent) {
      if (r[0] < since - 1000) continue
      c += r[1]
      written += r[2]
    }
  }

  return { cost: c, written }
}

// ---- Drawing it as text ----

// "$3,595", "$41", "$1.46" under $10.
export function money(v: number) {
  if (Math.abs(v) < 10) return `$${v.toFixed(2)}`

  return `$${Math.round(v).toLocaleString('en-US')}`
}

// "13K", "1.2M", "940".
export function tokens(n: number) {
  if (n >= 1e6) return `${(n / 1e6).toFixed(n >= 1e7 ? 0 : 1)}M`
  if (n >= 1e3) return `${Math.round(n / 1e3)}K`

  return String(Math.round(n))
}

// "18×" from 10 on, "0.2×" under.
export function multiple(ratio: number) {
  return `${ratio < 10 ? ratio.toFixed(1) : Math.round(ratio)}×`
}

// "1d 8h", "4h 59m", "12m": how long until a window renews.
export function countdown(ms: number) {
  const m = Math.max(1, Math.round(ms / 60_000))
  if (m >= 1440) return `${Math.floor(m / 1440)}d ${Math.floor((m % 1440) / 60)}h`
  if (m >= 60) return `${Math.floor(m / 60)}h ${m % 60}m`

  return `${m}m`
}

// "3:04", "1:02:09": a turn's clock.
export function clock(ms: number) {
  const s = Math.max(0, Math.floor(ms / 1000))
  const h = Math.floor(s / 3600)
  const mm = Math.floor((s % 3600) / 60)
  const ss = String(s % 60).padStart(2, '0')

  return h > 0 ? `${h}:${String(mm).padStart(2, '0')}:${ss}` : `${mm}:${ss}`
}

// A bar of `width` cells, `left` (0..1) of it full, with "│" where the window's
// time left would put an even pace (Vorssaint's tick): the full part reaching
// past the mark means the allowance outlasts the window at this rate.
export function bar(left: number, timeLeft: number | null, width: number) {
  const w = Math.max(4, width)
  const full = Math.round(Math.min(1, Math.max(0, left)) * w)
  const cells: string[] = Array.from({ length: w }, (_, i) => (i < full ? '█' : '░'))
  if (timeLeft !== null) {
    const at = Math.min(w - 1, Math.max(0, Math.round(Math.min(1, Math.max(0, timeLeft)) * w) - 1))
    cells[at] = '│'
  }

  return cells.join('')
}

const SPARKS = ['▁', '▂', '▃', '▄', '▅', '▆', '▇', '█']

// One cell per day (pairs of days summed when narrower than the days), a
// blank for a day with nothing.
export function sparkline(days: number[], width: number) {
  const per = Math.max(1, Math.ceil(days.length / Math.max(1, width)))
  const cells: number[] = []
  for (let i = 0; i < days.length; i += per) cells.push(days.slice(i, i + per).reduce((a, b) => a + b, 0))
  const max = Math.max(0, ...cells)

  return cells.map(v => (v <= 0 || max <= 0 ? ' ' : SPARKS[Math.min(7, Math.floor((v / max) * 7.999))])).join('')
}

// "Oct 29" as the axis reads it, in the local zone.
export function dayLabel(ms: number, offsetMs: number) {
  const d = new Date(ms + offsetMs)
  const month = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'][d.getUTCMonth()]

  return `${month} ${d.getUTCDate()}`
}

// `left` then `right`, padded apart to `width`; `left` cut first.
export function spread(left: string, right: string, width: number) {
  const room = width - right.length - 1
  if (room < 4) return `${left.slice(0, Math.max(1, width - right.length - 2))}… ${right}`.slice(0, Math.max(width, right.length))
  const l = left.length > room ? `${left.slice(0, room - 1)}…` : left

  return `${l}${' '.repeat(width - l.length - right.length)}${right}`
}

// ---- The section, row by row ----

export type Row = { key: string; text: string; tone?: 'head' | 'dim' | 'warn' | 'accent' }

function limitRows(id: string, card: UsageCard, now: number, w: number): Row[] {
  const rows: Row[] = []
  for (const l of card.limits) {
    const isRenewed = l.resetsAt > 0 && l.resetsAt <= now
    if (isRenewed) {
      rows.push({ key: `${id}-${l.label}`, text: `  ${l.label} · renewed since this reading`, tone: 'dim' })
      continue
    }
    const when = l.resetsAt > 0 ? ` · ↻ ${countdown(l.resetsAt - now)}` : ''
    rows.push({ key: `${id}-${l.label}`, text: spread(`  ${l.label}`, `${Math.round(l.left)}% left${when}`, w) })
    const timeLeft = l.resetsAt > 0 && l.spanMs > 0 ? (l.resetsAt - now) / l.spanMs : null
    rows.push({ key: `${id}-${l.label}-bar`, text: `  ${bar(l.left / 100, timeLeft, Math.min(32, w - 2))}`, tone: l.left < 15 ? 'warn' : 'accent' })
  }

  return rows
}

function ago(ms: number) {
  const m = Math.floor(ms / 60_000)
  if (m < 60) return `${m}m`
  if (m < 2880) return `${Math.floor(m / 60)}h`

  return `${Math.floor(m / 1440)}d`
}

// The Usage pane for a width of `width` cells. Every row fits the width; none
// wraps. Until the first pass over the logs is done: the limits, and how far
// the pass got, never a partial total.
export function usageRows(u: Usage, now: number, width: number): Row[] {
  const w = Math.max(20, width)
  const cut = (t: string) => (t.length > w ? `${t.slice(0, w - 1)}…` : t)

  return paneRows(u, now, w).map(r => ({ ...r, text: cut(r.text) }))
}

function paneRows(u: Usage, now: number, w: number): Row[] {
  const rows: Row[] = []
  if (!u.isReady) {
    rows.push({ key: 'u-reading', text: `reading logs ${u.of > 0 ? Math.floor((u.done / u.of) * 100) : 0}%`, tone: 'dim' })
  }

  if (u.claude) {
    rows.push({ key: 'u-claude', text: `Claude ${u.claude.plan}`.trim() })
    if (u.claude.limits.length === 0) rows.push({ key: 'u-claude-none', text: '  no limit reading yet', tone: 'dim' })
    rows.push(...limitRows('u-claude', u.claude, now, w))
  }
  if (u.codex) {
    const read = u.codex.readAt > 0 ? ` · read ${ago(now - u.codex.readAt)} ago` : ''
    rows.push({ key: 'u-codex', text: spread(`Codex ${u.codex.plan}`.trim(), read.slice(3), w) })
    rows.push(...limitRows('u-codex', u.codex, now, w))
  }

  if (!u.isReady) return rows

  rows.push({ key: 'u-value', text: spread('API value', `${money(u.value)} · 30d`, w), tone: 'head' })
  const badges = u.multiples.map(m => `${m.text} ${m.of}`).join(' · ')
  if (badges) rows.push({ key: 'u-multiples', text: `  ${badges}`.slice(0, w), tone: 'dim' })
  if (u.unpriced > 0) rows.push({ key: 'u-unpriced', text: `  +${u.unpriced} responses with no list price`.slice(0, w), tone: 'warn' })

  if (u.now.length > 0) {
    rows.push({ key: 'u-now', text: 'now' })
    for (const s of u.now) {
      rows.push({ key: `u-now-${s.sessionId}`, text: spread(`  ${s.name}`, clock(now - s.since), w) })
      const meta = [displayModel(s.model), s.written > 0 ? `${tokens(s.written)} written` : '', s.cost > 0 ? money(s.cost) : '']
      rows.push({ key: `u-now-${s.sessionId}-m`, text: `    ${meta.filter(Boolean).join(' · ')}`.slice(0, w), tone: 'dim' })
    }
  }

  rows.push({ key: 'u-trend', text: 'trend' })
  const line = sparkline(u.days, w - 2)
  rows.push({ key: 'u-trend-bars', text: `  ${line}`, tone: 'accent' })
  const last = u.firstDay + (u.days.length - 1) * DAY_MS
  rows.push({ key: 'u-trend-axis', text: `  ${spread(dayLabel(u.firstDay, u.offsetMs), dayLabel(last, u.offsetMs), line.length)}`, tone: 'dim' })

  for (const [id, label, list] of [
    ['models', 'models', u.models],
    ['projects', 'projects', u.projects],
  ] as const) {
    if (list.length === 0) continue
    rows.push({ key: `u-${id}`, text: label })
    for (const s of list) rows.push({ key: `u-${id}-${s.name}`, text: spread(`  ${s.name}`, money(s.cost), w), tone: 'dim' })
  }

  return rows
}
