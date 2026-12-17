// The Fleet pane as boxes: every session in a frame of its own, drawn in
// characters so its name and model sit on the top edge, with what it works on
// at the left and what it is doing now at the right. Pure, no engine calls:
// every row is exactly `width` cells, a list of toned pieces register.tsx
// paints. Text from transcripts is cleaned (escapes, controls, joiners) and
// measured in terminal cells, so a wide glyph never pushes a border out.

import type { Act, AgyPeer, Fleet, Need, NeedKind, Peer, Task } from '../types'
import { KIND_LABEL, agyTag, ago, lastSaid } from './board'
import { displayModel, projectName } from './usage'

// ---- Cells ----

// Wide in a terminal: East Asian wide and fullwidth, and emoji shown as
// emoji by default (string-width counts these two cells, as Ink does).
const WIDE: [number, number][] = [
  [0x1100, 0x115f], [0x231a, 0x231b], [0x2329, 0x232a], [0x23e9, 0x23ec], [0x23f0, 0x23f0], [0x23f3, 0x23f3],
  [0x25fd, 0x25fe], [0x2614, 0x2615], [0x2648, 0x2653], [0x267f, 0x267f], [0x2693, 0x2693], [0x26a1, 0x26a1],
  [0x26aa, 0x26ab], [0x26bd, 0x26be], [0x26c4, 0x26c5], [0x26ce, 0x26ce], [0x26d4, 0x26d4], [0x26ea, 0x26ea],
  [0x26f2, 0x26f3], [0x26f5, 0x26f5], [0x26fa, 0x26fa], [0x26fd, 0x26fd], [0x2705, 0x2705], [0x270a, 0x270b],
  [0x2728, 0x2728], [0x274c, 0x274c], [0x274e, 0x274e], [0x2753, 0x2755], [0x2757, 0x2757], [0x2795, 0x2797],
  [0x27b0, 0x27b0], [0x27bf, 0x27bf], [0x2b1b, 0x2b1c], [0x2b50, 0x2b50], [0x2b55, 0x2b55], [0x2e80, 0x303e],
  [0x3041, 0x33ff], [0x3400, 0x4dbf], [0x4e00, 0x9fff], [0xa000, 0xa4cf], [0xa960, 0xa97f], [0xac00, 0xd7a3],
  [0xf900, 0xfaff], [0xfe10, 0xfe19], [0xfe30, 0xfe6f], [0xff00, 0xff60], [0xffe0, 0xffe6], [0x1f004, 0x1f004],
  [0x1f0cf, 0x1f0cf], [0x1f18e, 0x1f18e], [0x1f191, 0x1f19a], [0x1f200, 0x1f2ff], [0x1f300, 0x1f64f],
  [0x1f680, 0x1f6ff], [0x1f7e0, 0x1f7eb], [0x1f90c, 0x1f9ff], [0x1fa70, 0x1faff], [0x20000, 0x3fffd],
]

// Drawn as nothing: combining marks, zero-width spaces and joiners, variation
// selectors, skin tones; regional indicators (flags) are dropped as well.
const ZERO: [number, number][] = [
  [0x0300, 0x036f], [0x0483, 0x0489], [0x0591, 0x05bd], [0x0610, 0x061a], [0x064b, 0x065f], [0x0e31, 0x0e31],
  [0x0e34, 0x0e3a], [0x0e47, 0x0e4e], [0x1ab0, 0x1aff], [0x1dc0, 0x1dff], [0x200b, 0x200f], [0x202a, 0x202e],
  [0x2060, 0x2064], [0x20d0, 0x20ff], [0xfe00, 0xfe0f], [0xfe20, 0xfe2f], [0xfeff, 0xfeff], [0x1f1e6, 0x1f1ff],
  [0x1f3fb, 0x1f3ff], [0xe0000, 0xe007f], [0xe0100, 0xe01ef],
]

function within(cp: number, table: [number, number][]) {
  let lo = 0
  let hi = table.length - 1
  while (lo <= hi) {
    const mid = (lo + hi) >> 1
    const [a, b] = table[mid] ?? [0, -1]
    if (cp < a) hi = mid - 1
    else if (cp > b) lo = mid + 1
    else return true
  }

  return false
}

export function charCells(cp: number) {
  if (cp < 0x20 || (cp >= 0x7f && cp < 0xa0) || within(cp, ZERO)) return 0

  return within(cp, WIDE) ? 2 : 1
}

export function cells(text: string) {
  let n = 0
  for (const ch of text) n += charCells(ch.codePointAt(0) ?? 0)

  return n
}

// eslint-disable-next-line no-control-regex
const ESCAPES = /\x1b\[[0-?]*[ -/]*[@-~]|\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)?|\x1b[@-_]/g

// One line of plain text: escapes gone, every run of whitespace (tabs and
// newlines too) one space, controls and zero-width marks dropped, and a glyph
// joined on by a zero-width joiner dropped with it (a family reads as its first).
export function cleanLine(text: string) {
  let out = ''
  let isJoined = false
  for (const ch of text.replace(ESCAPES, '')) {
    const cp = ch.codePointAt(0) ?? 0
    if (cp === 0x200d) {
      isJoined = true
      continue
    }
    if (isJoined) {
      isJoined = false
      if (charCells(cp) === 2) continue
    }
    if (cp === 0x09 || cp === 0x0a || cp === 0x0d || cp === 0x0b || cp === 0x0c || cp === 0xa0 || cp === 0x2028 || cp === 0x2029) {
      out += ' '
      continue
    }
    if (charCells(cp) === 0) continue
    out += ch
  }

  return out.replace(/ {2,}/g, ' ').trim()
}

// The text's lines, each cleaned, empty ones dropped.
export function cleanLines(text: string) {
  return text
    .replace(ESCAPES, '')
    .split(/\r?\n|\r/)
    .map(cleanLine)
    .filter(Boolean)
}

// At most `width` cells, cut at the end with "…".
export function cutEnd(text: string, width: number) {
  if (width <= 0) return ''
  if (cells(text) <= width) return text
  let out = ''
  let used = 0
  for (const ch of text) {
    const c = charCells(ch.codePointAt(0) ?? 0)
    if (used + c > width - 1) break
    out += ch
    used += c
  }

  return `${out}…`
}

// At most `width` cells, cut in the middle with "…": a path keeps its start
// and, longer, its end ("~/Desktop/…/agent/leadPipeline.ts").
export function cutMiddle(text: string, width: number) {
  if (width <= 0) return ''
  if (cells(text) <= width) return text
  if (width < 8) return cutEnd(text, width)
  const room = width - 1
  const headRoom = Math.floor(room / 3)
  let head = ''
  let used = 0
  for (const ch of text) {
    const c = charCells(ch.codePointAt(0) ?? 0)
    if (used + c > headRoom) break
    head += ch
    used += c
  }
  const chars = [...text]
  let tail = ''
  let tailUsed = 0
  for (let i = chars.length - 1; i >= 0; i--) {
    const ch = chars[i] ?? ''
    const c = charCells(ch.codePointAt(0) ?? 0)
    if (used + tailUsed + c > room) break
    tail = ch + tail
    tailUsed += c
  }

  return `${head}…${tail}`
}

// A line that more text follows: ending in "…", within `width` cells.
function more(line: string, width: number) {
  if (line.endsWith('…')) return line
  if (cells(line) < width) return `${line}…`
  let out = ''
  let used = 0
  for (const ch of line) {
    const c = charCells(ch.codePointAt(0) ?? 0)
    if (used + c > width - 1) break
    out += ch
    used += c
  }

  return `${out}…`
}

// Exactly `width` cells: cut, then padded with spaces.
export function fit(text: string, width: number) {
  const cut = cutEnd(text, width)

  return cut + ' '.repeat(Math.max(0, width - cells(cut)))
}

// Word-wrapped to `width` cells, at most `maxLines` lines; what doesn't fit
// ends in "…". A word wider than a line is cut, in the middle when it is a path.
export function fold(text: string, width: number, maxLines: number) {
  const w = Math.max(4, width)
  const flat = cleanLine(text)
  // One row: cut where the row ends, not at the last whole word.
  if (maxLines === 1) return flat ? [cutEnd(flat, w)] : []
  const lines: string[] = []
  let line = ''
  const words = flat.split(' ').filter(Boolean)
  for (const raw of words) {
    const word = cells(raw) <= w ? raw : raw.includes('/') ? cutMiddle(raw, w) : cutEnd(raw, w)
    const joined = line ? `${line} ${word}` : word
    if (cells(joined) <= w) {
      line = joined
      continue
    }
    lines.push(line)
    line = word
    if (lines.length === maxLines) {
      const end = lines[maxLines - 1] ?? ''
      lines[maxLines - 1] = more(end, w)

      return lines
    }
  }
  if (line && lines.length < maxLines) lines.push(line)

  return lines
}

// Several paragraphs (lines of a text) folded one after another, `maxLines` in all.
export function foldLines(text: string, width: number, maxLines: number) {
  const out: string[] = []
  const paras = cleanLines(text)
  for (const [i, para] of paras.entries()) {
    const room = maxLines - out.length
    if (room <= 0) break
    const got = fold(para, width, room)
    out.push(...got)
    // The last row holds, cut, when more text follows it.
    if (out.length === maxLines && i < paras.length - 1) {
      const end = out[maxLines - 1] ?? ''
      out[maxLines - 1] = more(end, width)
    }
  }

  return out
}

// ---- What a session is doing, from its transcript tail ----

const ARG_MAX = 400
const RESULT_MAX = 300

type Block = { type?: string; name?: string; id?: string; text?: string; input?: Record<string, unknown>; tool_use_id?: string; content?: unknown; is_error?: boolean }
type Rec = { type?: string; message?: { model?: unknown; content?: unknown }; toolUseResult?: unknown }

// A home folder as "~".
function tilde(path: string, home: string) {
  if (home && (path === home || path.startsWith(`${home}/`))) return `~${path.slice(home.length)}`

  return path
}

function str(v: unknown) {
  return typeof v === 'string' ? v : ''
}

// A tool call as the terminal heads it: "Read", "Bash", "Update", an MCP
// tool as "server - tool", with its main argument.
export function describe(name: string, input: Record<string, unknown>, home: string): Pick<Act, 'verb' | 'arg' | 'isPath'> {
  const path = (k: string) => ({ arg: tilde(str(input[k]), home), isPath: true })
  const first = () => {
    for (const v of Object.values(input)) if (typeof v === 'string' && v.trim()) return cleanLine(v)

    return ''
  }
  let out: Pick<Act, 'verb' | 'arg' | 'isPath'>
  switch (name) {
    case 'Read':
    case 'Write':
      out = { verb: name, ...path('file_path') }
      break
    case 'Edit':
    case 'MultiEdit':
      out = { verb: 'Update', ...path('file_path') }
      break
    case 'NotebookEdit':
      out = { verb: 'Update', ...path('notebook_path') }
      break
    case 'Bash':
      out = { verb: 'Bash', arg: cleanLine((str(input.command).split('\n')[0] ?? '').trim()), isPath: false }
      break
    case 'Grep': {
      const where = str(input.path)
      out = { verb: 'Search', arg: `pattern: "${str(input.pattern)}"${where ? `, path: ${tilde(where, home)}` : ''}`, isPath: false }
      break
    }
    case 'Glob':
      out = { verb: 'Search', arg: `pattern: "${str(input.pattern)}"`, isPath: false }
      break
    case 'WebFetch':
      out = { verb: 'Fetch', arg: str(input.url), isPath: true }
      break
    case 'WebSearch':
      out = { verb: 'Web Search', arg: str(input.query), isPath: false }
      break
    case 'Agent':
    case 'Task':
      out = { verb: 'Agent', arg: str(input.description) || str(input.subagent_type), isPath: false }
      break
    case 'TodoWrite':
      out = { verb: 'Update Todos', arg: '', isPath: false }
      break
    case 'Skill':
      out = { verb: 'Skill', arg: str(input.skill), isPath: false }
      break
    case 'AskUserQuestion': {
      const qs = Array.isArray(input.questions) ? input.questions : []
      const q = qs[0] && typeof qs[0] === 'object' ? str((qs[0] as { question?: unknown }).question) : ''
      out = { verb: 'Asks', arg: q, isPath: false }
      break
    }
    default:
      if (name.startsWith('mcp__')) {
        const [, server = '', ...tool] = name.split('__')
        out = { verb: `${server} - ${tool.join('__')}`, arg: first(), isPath: false }
      } else {
        const arg = first()
        out = { verb: name || 'Tool', arg, isPath: arg.startsWith('/') || arg.startsWith('~/') }
      }
  }

  return { ...out, arg: cleanLine(out.arg).slice(0, ARG_MAX) }
}

function firstLine(text: string) {
  return cleanLines(text.length > 20_000 ? text.slice(0, 20_000) : text)[0] ?? ''
}

function contentText(content: unknown) {
  if (typeof content === 'string') return content
  if (!Array.isArray(content)) return ''

  return content
    .map(b => (b && typeof b === 'object' && (b as Block).type === 'text' ? str((b as Block).text) : ''))
    .filter(Boolean)
    .join('\n')
}

const plural = (n: number, one: string) => `${n} ${one}${n === 1 ? '' : 's'}`

// The ⎿ line under a tool call, as the terminal words it where it can.
export function resultLine(verb: string, block: Block, extra: unknown) {
  const isError = block.is_error === true
  const r = (extra && typeof extra === 'object' ? extra : {}) as Record<string, unknown>
  const text = contentText(block.content)
  let line = ''
  if (!isError && verb === 'Read') {
    const file = r.file && typeof r.file === 'object' ? (r.file as { numLines?: unknown }) : null
    const n = typeof file?.numLines === 'number' ? file.numLines : text ? text.split('\n').length : 0
    line = `Read ${plural(n, 'line')}`
  } else if (!isError && verb === 'Update' && Array.isArray(r.structuredPatch)) {
    let added = 0
    let removed = 0
    for (const hunk of r.structuredPatch as { lines?: unknown }[]) {
      for (const l of Array.isArray(hunk?.lines) ? hunk.lines : []) {
        if (typeof l !== 'string') continue
        if (l.startsWith('+')) added += 1
        else if (l.startsWith('-')) removed += 1
      }
    }
    line = `Added ${plural(added, 'line')}, removed ${plural(removed, 'line')}`
  } else if (!isError && verb === 'Bash' && typeof r.stdout === 'string') {
    line = firstLine(r.stdout) || firstLine(str(r.stderr)) || '(No output)'
  } else {
    line = firstLine(text) || (isError ? 'Error' : '(No output)')
  }

  return { line: line.slice(0, RESULT_MAX), isError }
}

// `isActKnown`: the tail reached a response or a typed prompt, so `act` is
// final (null after a prompt); false when the tail held neither.
export type TailInfo = { said: string; model: string; act: Act | null; isActKnown?: boolean }

// From a transcript tail, newest record first: the model of the newest
// response, the newest tool call with its result (or newest text), and the
// last text as lastSaid reads it. A prompt typed after the newest response
// means the session started on it: no act yet.
export function readTail(tail: string, home: string): TailInfo {
  const lines = tail.split('\n')
  const results = new Map<string, { block: Block; extra: unknown }>()
  let model = ''
  let act: Act | null = null
  let isActDone = false
  for (let i = lines.length - 1; i >= 0 && !(model && isActDone); i--) {
    const raw = lines[i] ?? ''
    if (!raw.startsWith('{')) continue
    let r: Rec
    try {
      r = JSON.parse(raw) as Rec
    } catch {
      continue
    }
    const content = r.message?.content
    if (r.type === 'user') {
      if (isActDone) continue
      if ((r as { isMeta?: unknown }).isMeta === true) continue
      if (typeof content === 'string') {
        if (content.trim() && !content.trimStart().startsWith('<')) isActDone = true
        continue
      }
      if (!Array.isArray(content)) continue
      let isPrompt = false
      for (const b of content as Block[]) {
        if (b?.type === 'tool_result' && typeof b.tool_use_id === 'string') results.set(b.tool_use_id, { block: b, extra: r.toolUseResult })
        else if (b?.type === 'text' && str(b.text).trim() && !str(b.text).startsWith('<')) isPrompt = true
      }
      if (isPrompt) isActDone = true
      continue
    }
    if (r.type !== 'assistant') continue
    const m = str(r.message?.model)
    if (!model && m && !m.startsWith('<')) model = displayModel(m)
    if (isActDone || !Array.isArray(content)) continue
    for (let j = content.length - 1; j >= 0 && !isActDone; j--) {
      const b = content[j] as Block
      if (b?.type === 'tool_use') {
        const d = describe(str(b.name), b.input && typeof b.input === 'object' ? b.input : {}, home)
        const got = b.id ? results.get(b.id) : undefined
        const res = got ? resultLine(d.verb, got.block, got.extra) : { line: '', isError: false }
        act = { kind: 'tool', ...d, result: res.line, isError: res.isError }
        isActDone = true
      } else if (b?.type === 'text' && str(b.text).trim()) {
        act = { kind: 'text', verb: '', arg: (cleanLines(str(b.text))[0] ?? '').slice(0, ARG_MAX), isPath: false, result: '', isError: false }
        isActDone = true
      }
    }
  }

  return { said: lastSaid(tail), model, act, isActKnown: isActDone }
}

// ---- Boxes ----

export type Tone = 'plain' | 'dim' | 'bold' | 'alarm' | 'alarmBold'
export type Seg = { text: string; tone: Tone }
export type BoxRow = { key: string; segs: Seg[] }

export type FleetBox = {
  sessionId: string
  section: 'needs' | 'busy' | 'idle' | 'agy'
  // The top edge, which folds the box open and shut.
  head: Seg[]
  // head[name[0]] up to head[name[1]]: the mark and name, the part of the edge that brings
  // the session's own terminal tab to the front instead.
  name: [number, number]
  // The rows under it, the bottom edge last.
  body: BoxRow[]
}

// Two columns from this width; under it the task sits on a row above the output.
export const TWO_COLUMNS = 64
// Rows of output per box, folded: needs, busy, idle.
const ROWS = { needs: 3, busy: 2, idle: 1, agy: 2 } as const
const OPEN_ROWS = 40
const TASK_OPEN_ROWS = 8

type Cell = { ch: string; tone: Tone }

// Pieces from cells: neighbours of one tone joined.
function segs(row: Cell[]): Seg[] {
  const out: Seg[] = []
  for (const c of row) {
    const last = out.at(-1)
    if (last && last.tone === c.tone) last.text += c.ch
    else out.push({ text: c.ch, tone: c.tone })
  }

  return out
}

// Writes `text` into `row` from `at`, a wide glyph taking two cells.
function put(row: Cell[], at: number, text: string, tone: Tone) {
  let i = at
  for (const ch of text) {
    const c = charCells(ch.codePointAt(0) ?? 0)
    if (c === 0) continue
    if (i + c > row.length) break
    row[i] = { ch, tone }
    if (c === 2) row[i + 1] = { ch: '', tone }
    i += c
  }

  return i
}

type Columns = { width: number; left: number; right: number; isTwo: boolean }

export function columns(width: number): Columns {
  const w = Math.max(16, width)
  if (w < TWO_COLUMNS) return { width: w, left: 0, right: w - 4, isTwo: false }
  const inner = w - 7
  const left = Math.min(32, Math.max(14, Math.round(inner * 0.34)))

  return { width: w, left, right: inner - left, isTwo: true }
}

// The frame's strokes: solid for Claude Code sessions, dashed for Antigravity.
type Lines = { h: string; v: string }
const SOLID: Lines = { h: '─', v: '│' }
const DASHED: Lines = { h: '╌', v: '┆' }

type Look = { edge: Tone; name: Tone; mark: string; text: Tone; lines: Lines }

const LOOK: Record<FleetBox['section'], Look> = {
  needs: { edge: 'alarm', name: 'alarmBold', mark: '●', text: 'plain', lines: SOLID },
  busy: { edge: 'plain', name: 'bold', mark: '◐', text: 'plain', lines: SOLID },
  idle: { edge: 'dim', name: 'dim', mark: '○', text: 'dim', lines: SOLID },
  // Never alarm-coloured: an Antigravity session is shown, never asks.
  agy: { edge: 'dim', name: 'bold', mark: '◇', text: 'dim', lines: DASHED },
}

// ┌─ ● name · tag ──────┬──────── Opus 5.5 ─┐ : the name from the left, the
// model to the right; the model goes first when both don't fit, then the tag.
function topEdge(c: Columns, look: Look, name: string, tag: string, model: string): { head: Seg[]; name: [number, number] } {
  const row: Cell[] = Array.from({ length: c.width }, () => ({ ch: look.lines.h, tone: look.edge }))
  row[0] = { ch: '┌', tone: look.edge }
  row[c.width - 1] = { ch: '┐', tone: look.edge }
  if (c.isTwo) row[c.left + 3] = { ch: '┬', tone: look.edge }
  // Title from column 2 to column width-3, a space either side of each label.
  const room = c.width - 4
  const title = `${look.mark} ${cleanLine(name)}`
  const tagText = tag ? ` · ${tag}` : ''
  const modelCost = model ? cells(model) + 3 : 0
  let shownTag = tagText
  let shownModel = model
  if (cells(title + tagText) + 2 + modelCost > room) shownModel = ''
  if (cells(title + shownTag) + 2 > room) shownTag = ''
  const titleText = cutEnd(title, room - 2 - cells(shownTag))
  let at = put(row, 2, ' ', look.edge)
  const titleFrom = at
  at = put(row, at, titleText, look.name)
  const titleTo = at
  at = put(row, at, shownTag, 'dim')
  put(row, at, ' ', look.edge)
  if (shownModel) {
    const from = c.width - 3 - cells(shownModel) - 1
    put(row, from, ` ${shownModel} `, 'dim')
  }
  // A label over the column edge covers its ┬.
  // Three runs, so the title is segments of its own (the same text as one run of the row).
  const before = segs(row.slice(0, titleFrom))
  const named = segs(row.slice(titleFrom, titleTo))
  const after = segs(row.slice(titleTo))

  return { head: [...before, ...named, ...after], name: [before.length, before.length + named.length] }
}

function bottomEdge(c: Columns, look: Look): Seg[] {
  const h = look.lines.h
  const mid = c.isTwo ? `${h.repeat(c.left + 2)}┴${h.repeat(c.right + 2)}` : h.repeat(c.width - 2)

  return [{ text: `└${mid}┘`, tone: look.edge }]
}

type Line = { text: string; tone: Tone }

function bodyRow(c: Columns, look: Look, left: Line | null, right: Line | null): Seg[] {
  const edge = (text: string): Seg => ({ text, tone: look.edge })
  const piece = (l: Line | null, w: number): Seg => ({ text: fit(l?.text ?? '', w), tone: l?.tone ?? look.text })
  const v = look.lines.v
  if (!c.isTwo) return [edge(`${v} `), piece(right, c.right), edge(` ${v}`)]

  return [edge(`${v} `), piece(left, c.left), edge(` ${v} `), piece(right, c.right), edge(` ${v}`)]
}

// What a session works on: the conductor's open-task row whose `session` is
// its name (the first, "+N" for more), else its folder, marked as no task.
export function taskFor(name: string, cwd: string, tasks: Task[]): { text: string; isKnown: boolean } {
  const mine = tasks.filter(t => t.session !== '' && t.session === name)
  const first = mine[0]
  if (first) return { text: `${cleanLine(first.text)}${mine.length > 1 ? ` (+${mine.length - 1})` : ''}`, isKnown: true }
  const folder = projectName(cwd)

  return { text: folder ? `no task row · ${folder}` : 'no task row', isKnown: false }
}

// The ⏺ and ⎿ lines of an act, at most `max` rows of `width` cells; a path
// argument cut in the middle, anything else at the end.
export function actLines(act: Act | null, width: number, max: number, waiting = ''): Line[] {
  if (!act) return [{ text: waiting ? `⎿ ${waiting}` : '⏺ working…', tone: 'dim' }]
  if (act.kind === 'text') return fold(`⏺ ${act.arg}`, width, max).map(text => ({ text, tone: 'plain' }))
  const head = `⏺ ${act.verb}`
  let line = head
  if (act.arg) {
    const room = width - cells(head) - 2
    const arg = act.isPath ? cutMiddle(act.arg, room) : cutEnd(act.arg, room)
    line = `${head}(${arg})`
  }
  const out: Line[] = [{ text: cutEnd(line, width), tone: 'plain' }]
  if (max > 1) {
    const result = act.result || waiting || 'running…'
    out.push({ text: cutEnd(`  ⎿ ${result}`, width), tone: act.isError ? 'alarm' : 'dim' })
  }

  return out
}

const WAITS = 'waiting for you in its pane'

function needLines(n: Need, width: number, max: number): Line[] {
  // Blocked on a prompt: the call that waits, or what the registry says it waits for.
  if (n.kind === 'prompt') {
    if (n.act) return actLines(n.act, width, Math.min(2, max), WAITS)

    return fold(n.detail, width, max).map(text => ({ text, tone: 'plain' as Tone }))
  }

  // RUN IN CONDUCTOR: what it does, and the last row for its COMMAND line.
  const lines = cleanLines(n.text)
  const command = n.kind === 'approve' ? lines.find(l => l.startsWith('COMMAND:')) : undefined
  if (command && max >= 2) {
    const what = fold(lines[0] ?? '', width, max - 1)

    return [...what, cutEnd(command, width)].map(text => ({ text, tone: 'plain' as Tone }))
  }

  return foldLines(n.text, width, max).map(text => ({ text, tone: 'plain' as Tone }))
}

type Spec = {
  sessionId: string
  section: FleetBox['section']
  name: string
  tag: string
  model: string
  task: { text: string; isKnown: boolean }
  // The output column, folded and open.
  out: (width: number, max: number) => Line[]
  full: (width: number) => Line[]
}

function draw(s: Spec, c: Columns, isOpen: boolean): FleetBox {
  const look = LOOK[s.section]
  const taskTone: Tone = s.task.isKnown ? look.text : 'dim'
  const rows: Seg[][] = []
  const max = ROWS[s.section]
  if (c.isTwo) {
    const right = isOpen ? s.full(c.right) : s.out(c.right, max)
    const left = fold(s.task.text, c.left, isOpen ? TASK_OPEN_ROWS : max).map(text => ({ text, tone: taskTone }))
    const n = Math.max(1, right.length, Math.min(left.length, isOpen ? TASK_OPEN_ROWS : max))
    for (let i = 0; i < n; i++) rows.push(bodyRow(c, look, left[i] ?? null, right[i] ?? null))
  } else {
    const task = isOpen ? fold(s.task.text, c.right, TASK_OPEN_ROWS) : [cutEnd(cleanLine(s.task.text), c.right)]
    for (const text of task) rows.push(bodyRow(c, look, null, { text, tone: taskTone }))
    const right = isOpen ? s.full(c.right) : s.out(c.right, max)
    for (const line of right.length > 0 ? right : [{ text: '', tone: look.text }]) rows.push(bodyRow(c, look, null, line))
  }
  rows.push(bottomEdge(c, look))

  return {
    sessionId: s.sessionId,
    section: s.section,
    ...topEdge(c, look, s.name, s.tag, s.model),
    body: rows.map((segs, i) => ({ key: `${s.sessionId}-${i}`, segs })),
  }
}

// The open box's output: the act (busy, or blocked on a prompt), then the
// whole text, folded to the column, OPEN_ROWS rows at most.
function fullLines(act: Line[], text: string, width: number): Line[] {
  const body = foldLines(text || '(no text yet)', width, OPEN_ROWS - act.length).map(t => ({ text: t, tone: 'plain' as Tone }))

  return [...act, ...body]
}

// The pane's boxes, top to bottom: needs-you (waiting first, then
// longest-standing), busy (longest first), idle (longest first). `open` is
// the session whose box is unfolded to its whole text.
export function fleetBoxes(needs: Need[], fleet: Fleet, tasks: Task[], now: number, width: number, open: string | null): FleetBox[] {
  const c = columns(width)
  const kind = (k: NeedKind) => KIND_LABEL[k]
  const specs: Spec[] = [
    ...needs.map(
      (n): Spec => ({
        sessionId: n.sessionId,
        section: 'needs',
        name: n.name,
        tag: kind(n.kind),
        model: n.model,
        task: taskFor(n.name, n.cwd, tasks),
        out: (w, max) => needLines(n, w, c.isTwo ? max : 2),
        full: w => fullLines(n.kind === 'prompt' && n.act ? actLines(n.act, w, 2, WAITS) : [], n.kind === 'prompt' ? n.detail : n.text, w),
      }),
    ),
    ...fleet.busy.map(
      (p: Peer): Spec => ({
        sessionId: p.sessionId,
        section: 'busy',
        name: p.name,
        tag: ago(now - p.since),
        model: p.model,
        task: taskFor(p.name, p.cwd, tasks),
        out: (w, max) => (p.act ? actLines(p.act, w, max) : p.outline ? fold(p.outline, w, max).map(text => ({ text, tone: 'dim' as Tone })) : actLines(null, w, max)),
        full: w => fullLines(actLines(p.act, w, 2), p.said, w),
      }),
    ),
    ...[...fleet.idle]
      .sort((a, b) => a.since - b.since)
      .map(
        (p: Peer): Spec => ({
          sessionId: p.sessionId,
          section: 'idle',
          name: p.name,
          tag: ago(now - p.since),
          model: p.model,
          task: taskFor(p.name, p.cwd, tasks),
          out: (w, max) => fold(p.outline || '(no text yet)', w, max).map(text => ({ text, tone: 'dim' as Tone })),
          full: w => fullLines([], p.said, w),
        }),
      ),
  ]

  return specs.map(s => draw(s, c, open === s.sessionId))
}

// Where an Antigravity session runs, for the left column: its folder from
// home ("~/projects/alpha"), cut in the middle to fit.
function agyWhere(cwd: string, home: string) {
  const path = home && (cwd === home || cwd.startsWith(`${home}/`)) ? `~${cwd.slice(home.length)}` : cwd

  return path || 'folder not known'
}

// The Antigravity boxes, after every Claude Code box: dashed edges, a ◇, the
// "agy:" name and an "agy" state ("~" when guessed), never in the alarm tone;
// its folder at the left, its last text's first sentence at the right (two
// rows while busy or quiet, one idle). `open` unfolds one to its whole text.
export function agyBoxes(agy: AgyPeer[], now: number, width: number, open: string | null, home = ''): FleetBox[] {
  const c = columns(width)

  return agy.map(a => {
    const id = `agy-${a.id}`
    const rows = a.state === 'idle' ? 1 : 2
    const where = agyWhere(a.cwd, home)
    const spec: Spec = {
      sessionId: id,
      section: 'agy',
      name: a.name,
      tag: `${agyTag(a.state, a.isExact)} ${ago(now - a.since)}`,
      model: a.model,
      task: { text: c.isTwo ? cutMiddle(where, c.left) : where, isKnown: false },
      out: (w, max) => fold(a.outline || '(no reply yet)', w, Math.min(max, rows)).map(text => ({ text, tone: 'dim' as Tone })),
      full: w => fullLines([], a.said || '(no reply yet)', w),
    }

    return draw(spec, c, open === id)
  })
}

// A box as plain text, one line per row: the preview, and what tests compare.
export function boxText(b: FleetBox) {
  return [b.head, ...b.body.map(r => r.segs)].map(row => row.map(s => s.text).join('')).join('\n')
}

