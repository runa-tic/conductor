// conductor-band: the other live Claude Code sessions on this machine, from
// local files only (~/.claude/sessions/*.json, transcript tails,
// ~/.claude/conductor.json), polled every few seconds; no model calls, no network.
//
// - Every session: a right-aligned band above the prompt naming the sessions
//   that need the operator, hidden when none do.
// - The live conductor's own session: the band always shows, with the fleet.
//   In the fullscreen layout it also docks a "Fleet" sidebar (one block per
//   session) and then leaves the band out.
// - /fleet opens or closes the sidebar by hand, in any session, at any width.

import { atom, read, update } from 'claude-code'
import type { EngineInterface, Register } from 'claude-code'

import type { Board, Fleet, Need, PaneMode, Peer } from '../types'
import {
  TEXT_MAX,
  classify,
  displayName,
  isBeatFresh,
  lastSaid,
  layout,
  layoutConductor,
  oneLine,
  order,
  outline,
  paneBlocks,
  parseConductor,
  parseEntry,
  slug,
} from './board'
import type { Block, Entry, Piece } from './board'

const POLL_MS = 4000
const TAIL_BYTES = 256 * 1024
const WIDE_TAIL_BYTES = 1024 * 1024
const ALIVE_TTL_MS = 15_000
const LOOKUP_RETRY_MS = 60_000
const PANE = 'fleet'
const TITLE = 'Fleet'

const EMPTY: Board = { needs: [], conductor: null, isConducting: false, fleet: null }
// board-4: Peer.outline (board-3: Need.text, Peer.said, idle as a list,
// isConducting). Older values read as EMPTY.
const board = atom({ plugin: 'conductor-band', key: 'board' } as const, EMPTY, { shape: 'board-4' })
const tick = atom({ plugin: 'conductor-band', key: 'tick' } as const, 0)
const expanded = atom({ plugin: 'conductor-band', key: 'expanded' } as const, null as string | null)
const paneMode = atom({ plugin: 'conductor-band', key: 'paneMode' } as const, 'none' as PaneMode)

// Caches live in the module: a reload starts them over, which is fine.
const registry = new Map<string, { stamp: string; entry: Entry | null }>()
const said = new Map<string, { stamp: string; text: string }>()
const paths = new Map<string, { path: string | null; at: number }>()
const alive = new Map<number, { isAlive: boolean; at: number }>()
// The outline of each session's last text, worked out again only when the text
// changes (the text itself is re-read only when its transcript does).
const outlines = new Map<string, { text: string; outline: string }>()
let lastWritten = ''
let isPolling = false
let projectsDir: string | undefined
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
async function readTail($: EngineInterface, path: string, size: number, bytes: number) {
  if (size <= bytes) return $.fs.read(path).catch(() => '')

  return $.process
    .run(['tail', '-c', String(bytes), path], { timeoutMs: 5000 })
    .then(r => r.stdout)
    .catch(() => '')
}

// What the session last said, from the transcript's last ~256 KB, or its last
// 1 MiB when large records after the text push it out of that; re-read only
// when the file changed.
async function lastText($: EngineInterface, projects: string, d: Entry, now: number) {
  const path = await transcriptPath($, projects, d, now)
  if (!path) return ''
  const stat = await $.fs.stat(path).catch(() => null)
  if (!stat) {
    paths.delete(d.sessionId)

    return ''
  }
  const stamp = `${path}:${stat.mtimeMs}:${stat.size}`
  const cached = said.get(d.sessionId)
  if (cached?.stamp === stamp) return cached.text
  let text = lastSaid(await readTail($, path, stat.size, TAIL_BYTES))
  if (!text && stat.size > TAIL_BYTES) text = lastSaid(await readTail($, path, stat.size, WIDE_TAIL_BYTES))
  said.set(d.sessionId, { stamp, text })

  return text
}

function outlineOf(sessionId: string, text: string) {
  const known = outlines.get(sessionId)
  if (known?.text === text) return known.outline
  const made = outline(text)
  outlines.set(sessionId, { text, outline: made })

  return made
}

async function findPane($: EngineInterface) {
  return (await $.ui.panes().catch(() => [])).find(p => p.id === PANE)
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

async function poll($: EngineInterface, isRepoll = false): Promise<void> {
  if (isPolling) return
  isPolling = true
  let isOpened = false
  try {
    const home = await $.env.get('HOME')
    if (!home) return
    const root = `${home}/.claude`
    const [self, now, entries, conductorText, pane] = await Promise.all([
      $.session.id(),
      $.clock.now(),
      readRegistry($, `${root}/sessions`),
      $.fs.read(`${root}/conductor.json`).catch(() => ''),
      findPane($),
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
    let total = 0
    for (const d of others) {
      if (!live.has(d.pid)) continue
      total += 1
      const peer = (text: string): Peer => ({
        sessionId: d.sessionId,
        name: displayName(d),
        cwd: d.cwd ?? '',
        since: d.statusUpdatedAt ?? 0,
        said: text.slice(0, TEXT_MAX),
        outline: outlineOf(d.sessionId, text),
      })
      if (d.status === 'busy') {
        // A busy session's text is read only for the sidebar, which shows it.
        busy.push(peer(pane ? await lastText($, projectsDir, d, now) : ''))
        continue
      }
      if (!asked(d)) continue
      const text = d.status === 'waiting' ? '' : await lastText($, projectsDir, d, now)
      const need = classify(d, text)
      if (need) needs.push(need)
      else idle.push(peer(text))
    }
    for (const id of outlines.keys()) if (!others.some(d => d.sessionId === id)) outlines.delete(id)
    const isConducting = isLive && isSelf
    const conductor = isLive && !isSelf ? fresh.name?.trim() || 'the conductor' : null
    const fleet: Fleet | null =
      wantsFleet && (isConducting || pane) ? { total, busy: busy.sort((a, b) => a.since - b.since), idle } : null
    const next: Board = { needs: order(needs), conductor, isConducting, fleet }
    const json = JSON.stringify(next)
    if (json !== lastWritten) {
      lastWritten = json
      await update($, board, () => next)
    }
    if (pane) await update($, tick, () => now)
    isOpened = await syncPane($, isConducting)
  } finally {
    isPolling = false
  }
  if (isOpened && !isRepoll) await poll($, true)
}

// A busy peer's name clicked in the band: the start of what it last said.
async function showBusy($: EngineInterface, peer: Peer) {
  const dir = projectsDir ?? `${(await $.env.get('HOME')) ?? ''}/.claude/projects`
  const entry: Entry = { pid: 0, sessionId: peer.sessionId, cwd: peer.cwd }
  const text = await lastText($, dir, entry, await $.clock.now()).catch(() => '')
  $.ui.toast(`${peer.name} (busy): ${text ? oneLine(text, 160) : '(no text yet)'}`, { timeoutMs: 8000 })
}

export const register: Register = on => {
  let timer: { cancel: () => void } | undefined

  on('session.start', async ($, e, next) => {
    const started = await next(e)
    await $.command.register({
      name: 'fleet',
      description: 'Open or close the Fleet sidebar: every other session, the ones that need you first',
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

  // Closed by the person's own mark or key: it stays shut until /fleet. Only
  // observes: every close goes on, this one included, whatever happens here.
  on('ui.close', async ($, e, next) => {
    if (e.id === PANE && e.origin.kind === 'person') {
      await update($, paneMode, () => 'dismissed' as PaneMode).catch(() => undefined)
    }

    return next(e)
  })

  on('ui.render', { component: 'Pane', requestId: PANE }, async ($, e) => {
    if (e.props.placement === 'dock') isFullscreen = true
    const { Box, Button, Text } = $.ui.resolve(e)
    const { needs, fleet } = await read($, board)
    const now = await read($, tick)
    const open = await read($, expanded)
    if (!fleet) return <Text dimColor>Reading the fleet…</Text>

    const blocks = paneBlocks(needs, fleet, now, e.props.bodyColumns)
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
        ) : (
          <Text dimColor>○ {b.name}</Text>
        )
      const body = isOpen ? (b.full ? [b.full] : ['(no text yet)']) : b.lines

      return (
        <Box key={`row-${b.sessionId}`} flexDirection="column">
          <Button key={`s-${b.sessionId}`} plain onPress={toggle}>
            {head}
            <Text dimColor> · {b.tag}</Text>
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
        {needs.length === 0 && <Text dimColor>needs you: none</Text>}
        {header('needs', 'needs you')}
        {blocks.filter(b => b.section === 'needs').map(row)}
        {header('busy', 'busy')}
        {blocks.filter(b => b.section === 'busy').map(row)}
        {header('idle', 'idle')}
        {blocks.filter(b => b.section === 'idle').map(row)}
        {blocks.length > 0 && <Text dimColor>click a name for its full text</Text>}
        {blocks.length === 0 && <Text dimColor>No other sessions.</Text>}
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
