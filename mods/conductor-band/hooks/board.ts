// The rules, with no engine calls: what a registry file says, what a transcript
// tail last said, who needs the operator, and how that fits on one line.
// Mirrors fleet.py (sessions, transcript, last_said, marks).

import type { Fleet, Need, NeedKind, Peer } from '../types'

export const QUESTION_MARK = 'QUESTION for the operator:'
export const HERE_MARK = 'NEEDS YOU IN THIS PANE:'
export const RUN_MARK = 'RUN IN CONDUCTOR:'

export const BEAT_TTL_S = 90
const NAME_MAX = 22
const DETAIL_MAX = 200
// What the sidebar keeps of a text: enough to read, bounded in $.state.
export const TEXT_MAX = 4000

export type Entry = {
  pid: number
  sessionId: string
  name?: string
  cwd?: string
  status?: string
  waitingFor?: string
  statusUpdatedAt?: number
}

export type Conductor = { sessionId?: string; name?: string; pid: number; beat: number }

export const KIND_LABEL: Record<NeedKind, string> = {
  prompt: 'prompt',
  approve: 'approve',
  pane: 'in its pane',
  asks: 'asks',
}

export function parseEntry(text: string): Entry | null {
  try {
    const d = JSON.parse(text) as Partial<Entry>
    if (typeof d.pid !== 'number' || typeof d.sessionId !== 'string') return null

    return d as Entry
  } catch {
    return null
  }
}

export function parseConductor(text: string): Conductor | null {
  try {
    const c = JSON.parse(text) as Partial<Conductor>
    if (typeof c.pid !== 'number' || typeof c.beat !== 'number') return null

    return c as Conductor
  } catch {
    return null
  }
}

// `beat` is epoch seconds (fleet.py writes time.time()).
export function isBeatFresh(c: Conductor, nowMs: number) {
  return nowMs / 1000 - c.beat < BEAT_TTL_S
}

// ~/.claude/projects/<cwd, every char outside [A-Za-z0-9-] replaced by '-'>
export function slug(cwd: string) {
  return cwd.replace(/[^A-Za-z0-9-]/g, '-')
}

// The last assistant text in a transcript tail, as fleet.last_said reads it:
// newest assistant record first, within it the last text block; an
// AskUserQuestion call in that record stands as "[asked] <questions>".
export function lastSaid(tail: string) {
  const lines = tail.split('\n')
  for (let i = lines.length - 1; i >= 0; i--) {
    let r: { type?: string; message?: { content?: unknown } }
    try {
      r = JSON.parse(lines[i] ?? '')
    } catch {
      continue
    }
    if (r?.type !== 'assistant') continue
    const content = r.message?.content
    if (!Array.isArray(content)) continue
    let text = ''
    let tool = ''
    for (let j = content.length - 1; j >= 0; j--) {
      const block = content[j] as { type?: string; name?: string; text?: string; input?: { questions?: unknown } }
      if (!tool && block?.type === 'tool_use') {
        tool = block.name ?? ''
        if (tool === 'AskUserQuestion') {
          const qs = Array.isArray(block.input?.questions) ? block.input.questions : []
          const asked = qs
            .map(q => (q && typeof q === 'object' ? String((q as { question?: unknown }).question ?? '') : ''))
            .join(' / ')
          if (asked.replace(/[ /]/g, '') !== '') text = `[asked] ${asked}`
        }
      }
      if (!text && block?.type === 'text' && typeof block.text === 'string' && block.text.trim() !== '') {
        text = block.text.trim()
      }
    }
    if (text) return text
  }

  return ''
}

export function oneLine(text: string, max: number) {
  const flat = text.split(/\s+/).filter(Boolean).join(' ')

  return flat.length <= max ? flat : `${flat.slice(0, max - 1)}…`
}

export function displayName(d: Entry) {
  const base = (d.cwd ?? '').split('/').filter(Boolean).pop()

  return d.name?.trim() || base || d.sessionId.slice(0, 8)
}

// Who needs the operator. Busy and plain idle don't; `text` is what the
// session last said (only read for idle/shell sessions).
export function classify(d: Entry, text: string): Need | null {
  const base = { sessionId: d.sessionId, name: displayName(d), since: d.statusUpdatedAt ?? 0 }
  if (d.status === 'waiting') {
    const detail = `blocked on a prompt in its pane: ${d.waitingFor || 'input needed'}`

    return { ...base, kind: 'prompt', detail, text: detail }
  }
  if (d.status !== 'idle' && d.status !== 'shell') return null
  const marks: [string, NeedKind][] = [
    [RUN_MARK, 'approve'],
    [HERE_MARK, 'pane'],
    [QUESTION_MARK, 'asks'],
  ]
  for (const [mark, kind] of marks) {
    const at = text.indexOf(mark)
    if (at >= 0) {
      const ask = text.slice(at)

      return { ...base, kind, detail: oneLine(ask, DETAIL_MAX), text: ask.slice(0, TEXT_MAX) }
    }
  }

  return null
}

// Waiting first, then the longest-standing.
export function order(needs: Need[]) {
  const rank = (n: Need) => (n.kind === 'prompt' ? 0 : 1)

  return [...needs].sort((a, b) => rank(a) - rank(b) || a.since - b.since)
}

export type Piece = { text: string; isDim?: boolean } | { need: Need; label: string } | { peer: Peer; label: string }

// One line, at most `width` cells: "2 need you: a (approve), b (asks) → answer in c".
// Items that don't fit become "+N more"; the first is kept, its name clipped.
export function layout(needs: Need[], conductor: string | null, width: number): Piece[] {
  if (needs.length === 0) return []
  const head = `${needs.length} ${needs.length === 1 ? 'needs' : 'need'} you: `
  const routed = conductor !== null && needs.some(n => n.kind === 'asks' || n.kind === 'approve')
  const tail = routed ? ` → answer in ${oneLine(conductor, NAME_MAX)}` : ''
  const items = needs.map(n => ({ need: n, label: oneLine(n.name, NAME_MAX), kind: ` (${KIND_LABEL[n.kind]})` }))
  const cost = (i: (typeof items)[number]) => i.label.length + i.kind.length

  let used = head.length + tail.length
  let shown = 0
  for (const [i, item] of items.entries()) {
    const sep = i > 0 ? 2 : 0
    const more = i < items.length - 1 ? ` +${items.length - i - 1} more`.length : 0
    if (i > 0 && used + sep + cost(item) + more > width) break
    used += sep + cost(item)
    shown = i + 1
  }
  const first = items[0]
  if (first && used > width) {
    const more = items.length > 1 ? ` +${items.length - 1} more`.length : 0
    const room = Math.max(4, width - head.length - tail.length - first.kind.length - more)
    first.label = oneLine(first.need.name, Math.min(NAME_MAX, room))
  }

  const pieces: Piece[] = [{ text: head }]
  items.slice(0, shown).forEach((item, i) => {
    if (i > 0) pieces.push({ text: ', ' })
    pieces.push({ need: item.need, label: item.label })
    pieces.push({ text: item.kind, isDim: true })
  })
  if (shown < items.length) pieces.push({ text: ` +${items.length - shown} more`, isDim: true })
  if (tail) pieces.push({ text: tail, isDim: true })

  return pieces
}

// How many of a list's items fit, comma-separated, leaving `reserve` cells for
// what follows; the rest become " +N". `atLeast` items are kept regardless.
function fit(costs: number[], used: number, reserve: number, width: number, atLeast: number) {
  let shown = 0
  for (const [i, cost] of costs.entries()) {
    const sep = i > 0 ? 2 : 0
    const more = i < costs.length - 1 ? ` +${costs.length - i - 1}`.length : 0
    if (i >= atLeast && used + sep + cost + more + reserve > width) break
    used += sep + cost
    shown = i + 1
  }
  if (shown < costs.length) used += `${shown > 0 ? ' ' : ''}+${costs.length - shown}`.length

  return { shown, used }
}

type Item = { piece: Piece; cost: number; kind?: string }

// One list as pieces: its head, the items that fit, then "+N".
function list(head: string, items: Item[], used: number, reserve: number, width: number, atLeast: number) {
  const r = fit(items.map(i => i.cost), used + head.length, reserve, width, atLeast)
  const pieces: Piece[] = [{ text: head, isDim: !head.startsWith('needs') }]
  items.slice(0, r.shown).forEach((item, i) => {
    if (i > 0) pieces.push({ text: ', ', isDim: true })
    pieces.push(item.piece)
    if (item.kind) pieces.push({ text: item.kind, isDim: true })
  })
  if (r.shown < items.length) pieces.push({ text: `${r.shown > 0 ? ' ' : ''}+${items.length - r.shown}`, isDim: true })

  return { pieces, used: r.used, isWhole: r.shown === items.length }
}

// The conductor's own band, always shown. One line when it all fits:
//   needs you: a (approve), b (asks) · busy: c, d · idle 3
//   fleet 8 · busy: c, d · idle 4 · needs you: none
// otherwise up to three short lines, needs first, then busy, then idle,
// each folding what doesn't fit into "+N".
export function layoutConductor(needs: Need[], fleet: Fleet, width: number): Piece[][] {
  const SEP = ' · '
  const needItems: Item[] = needs.map(n => {
    const label = oneLine(n.name, NAME_MAX)
    const kind = ` (${KIND_LABEL[n.kind]})`

    return { piece: { need: n, label }, cost: label.length + kind.length, kind }
  })
  const busyItems: Item[] = fleet.busy.map(p => {
    const label = oneLine(p.name, NAME_MAX)

    return { piece: { peer: p, label }, cost: label.length }
  })
  const idle = fleet.idle.length > 0 ? `idle ${fleet.idle.length}` : ''
  const none = 'needs you: none'

  // The one-line form, kept only when nothing in it had to fold.
  const line: Piece[] = []
  let used = 0
  let isWhole = true
  if (needItems.length > 0) {
    const r = list('needs you: ', needItems, 0, 0, width, 1)
    line.push(...r.pieces)
    used = r.used
    isWhole = r.isWhole
  } else {
    const head = `fleet ${fleet.total}`
    line.push({ text: head })
    used = head.length
  }
  if (busyItems.length > 0) {
    const r = list(`${SEP}busy: `, busyItems, used, 0, width, 1)
    line.push(...r.pieces)
    used = r.used
    isWhole &&= r.isWhole
  }
  if (idle) {
    line.push({ text: `${SEP}${idle}`, isDim: true })
    used += SEP.length + idle.length
  }
  if (needItems.length === 0) {
    line.push({ text: `${SEP}${none}`, isDim: true })
    used += SEP.length + none.length
  }
  if (isWhole && used <= width) return [line]

  const lines: Piece[][] = [
    needItems.length > 0 ? list('needs you: ', needItems, 0, 0, width, 1).pieces : [{ text: `fleet ${fleet.total}${SEP}${none}` }],
  ]
  if (busyItems.length > 0) lines.push(list('busy: ', busyItems, 0, 0, width, 1).pieces)
  if (idle) lines.push([{ text: idle, isDim: true }])

  return lines
}

// "12s", "4m", "1h05m": how long, as fleet.py's ago() prints it.
export function ago(ms: number) {
  const s = Math.max(0, Math.floor(ms / 1000))
  if (s < 60) return `${s}s`
  if (s < 3600) return `${Math.floor(s / 60)}m`

  return `${Math.floor(s / 3600)}h${String(Math.floor((s % 3600) / 60)).padStart(2, '0')}m`
}

// The first `n` non-empty lines of a text, each cut to `width`.
export function firstLines(text: string, n: number, width: number) {
  return text
    .split('\n')
    .map(line => line.trim())
    .filter(Boolean)
    .slice(0, n)
    .map(line => oneLine(line, width))
}

// One block of the Fleet sidebar: a clickable head row, then a few lines.
export type Block = {
  sessionId: string
  section: 'needs' | 'busy' | 'idle'
  name: string
  // After the name: the kind of ask, or how long busy / idle.
  tag: string
  lines: string[]
  // The whole text, shown when the row is expanded.
  full: string
}

// The sidebar, top to bottom: needs-you (waiting first, then longest-standing),
// then busy (longest first, with the first line of its last text), then idle
// (longest first). The band's own session is never in `fleet`.
export function paneBlocks(needs: Need[], fleet: Fleet, now: number, width: number): Block[] {
  const w = Math.max(10, width)
  const name = (s: string) => oneLine(s, Math.max(8, w - 14))

  return [
    ...needs.map(n => ({
      sessionId: n.sessionId,
      section: 'needs' as const,
      name: name(n.name),
      tag: KIND_LABEL[n.kind],
      lines: firstLines(n.text, 2, w - 2),
      full: n.text,
    })),
    ...fleet.busy.map(p => ({
      sessionId: p.sessionId,
      section: 'busy' as const,
      name: name(p.name),
      tag: ago(now - p.since),
      lines: wrap(p.outline, w - 2, 1),
      full: p.said,
    })),
    ...[...fleet.idle]
      .sort((a, b) => a.since - b.since)
      .map(p => ({
        sessionId: p.sessionId,
        section: 'idle' as const,
        name: name(p.name),
        tag: ago(now - p.since),
        lines: wrap(p.outline, w - 2, 2),
        full: p.said,
      })),
  ]
}

// ---- Where a session left off ----

// Words whose trailing dot is not a sentence's end.
const ABBREV = new Set(['e.g', 'i.e', 'eg', 'ie', 'etc', 'vs', 'cf', 'approx', 'incl', 'mr', 'mrs', 'ms', 'dr', 'st', 'no', 'fig'])

// Code fences dropped; a heading, list item or quote starts a line of its own.
function unfence(text: string) {
  return text.replace(/```[\s\S]*?(?:```|$)/g, '\n\n')
}

// The text's sentences, markdown left in. A sentence ends at . ! or ? followed
// by whitespace (so 2.1.3 and fleet.py don't end one), never inside a code span
// or after an abbreviation (e.g., i.e.) or a single initial, and always at a
// blank line or before a line that starts a heading, list item or quote.
export function sentences(text: string) {
  const src = unfence(text)
  // Same length as src: punctuation inside `code spans` cannot end a sentence.
  const masked = src.replace(/`[^`\n]*`/g, m => m.replace(/[.!?]/g, '_'))
  const out: string[] = []
  let start = 0
  const cut = (end: number) => {
    const one = src.slice(start, end).trim()
    if (one) out.push(one)
    start = end
  }
  for (let i = 0; i < masked.length; i++) {
    const ch = masked[i] ?? ''
    if (ch === '\n') {
      const rest = masked.slice(i + 1)
      if (/^[ \t]*\n/.test(rest) || /^\s{0,3}(#{1,6}\s|[-*+]\s|\d+[.)]\s|>)/.test(rest)) cut(i)
      continue
    }
    if (ch !== '.' && ch !== '!' && ch !== '?') continue
    let j = i + 1
    while (j < masked.length && /[.!?)"'\u201d\u2019\]*]/.test(masked[j] ?? '')) j++
    if (j < masked.length && !/\s/.test(masked[j] ?? '')) continue
    if (ch === '.') {
      const word = (masked.slice(start, i).split(/\s+/).pop() ?? '').replace(/^[(["'*_]+/, '').toLowerCase()
      if (ABBREV.has(word) || /^[a-z]$/.test(word)) continue
    }
    cut(j)
    i = j - 1
  }
  cut(masked.length)

  return out
}

// Markdown to plain words: code spans, bold and emphasis, [[wiki links]],
// [links](url) and images keep their text; heading, list and quote marks go.
export function stripMarkdown(text: string) {
  return unfence(text)
    .replace(/\[\[([^\]|]+)\|([^\]]+)\]\]/g, '$2')
    .replace(/\[\[([^\]]+)\]\]/g, '$1')
    .replace(/!?\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/`([^`]*)`/g, '$1')
    .replace(/(\*\*|__)(.+?)\1/g, '$2')
    .replace(/(^|[\s(])[*_](?=\S)([^*_\n]+?)[*_](?=[\s).,;:!?]|$)/g, '$1$2')
    .replace(/^\s{0,3}(#{1,6}\s+|>\s?|[-*+]\s+|\d+[.)]\s+)/gm, '')
    .replace(/\s+/g, ' ')
    .trim()
}

// Where a session left off, in one plain line: its first sentence (sessions
// lead with the outcome), or "asks: <question>" when its text ends on one.
export function outline(text: string) {
  const all = sentences(text).filter(one => !/^#{1,6}\s/.test(one))
  const last = all.at(-1)
  if (last === undefined) return ''
  const question = stripMarkdown(last)
  if (question.endsWith('?')) return `asks: ${question}`
  // "Here's where it stands:" says little alone; take what it introduces too.
  const first = stripMarkdown(all[0] ?? '')
  const next = all[1]

  return first.endsWith(':') && next !== undefined ? `${first} ${stripMarkdown(next)}` : first
}

// Word-wrapped to `width`, at most `maxLines` lines; what doesn't fit ends in "…".
export function wrap(text: string, width: number, maxLines: number) {
  const w = Math.max(4, width)
  const lines: string[] = []
  let line = ''
  for (const raw of text.split(/\s+/).filter(Boolean)) {
    const word = raw.length > w ? `${raw.slice(0, w - 1)}…` : raw
    const joined = line ? `${line} ${word}` : word
    if (joined.length <= w) {
      line = joined
      continue
    }
    lines.push(line)
    line = word
    if (lines.length === maxLines) {
      const end = lines[maxLines - 1] ?? ''
      lines[maxLines - 1] = end.length < w ? `${end}…` : `${end.slice(0, w - 1)}…`

      return lines
    }
  }
  if (line && lines.length < maxLines) lines.push(line)

  return lines
}
