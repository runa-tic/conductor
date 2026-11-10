import { expect, mock, test } from 'claude-code/testing'
import type { Engine } from 'claude-code/testing'
import type { On } from 'claude-code'

// A made-up home: the kit has no file system, so these hooks stand for one,
// holding fake registry, transcript and conductor files under it.
const HOME = '/tmp/conductor-band-test'
const NOW = 1_800_000_000_000
const SELF = 'self-0000'

const BAND = {
  plugin: 'conductor-band',
  component: 'AbovePrompt',
  requestId: 'above-prompt',
  props: {
    hasSurvey: false,
    isWorking: false,
    maxRows: 10,
    bodyColumns: 120,
    scroll: { offset: 0, bodyRows: 10 },
    view: {},
  },
} as const

// Each write moves a file's mtime, as a real write does, so the mod's caches see it.
class Files extends Map<string, string> {
  mtimes = new Map<string, number>()
  override set(path: string, text: string) {
    this.mtimes.set(path, (this.mtimes.get(path) ?? NOW) + 1)

    return super.set(path, text)
  }
}

// Panes as the engine keeps them: an open the plugin makes on its own is placed
// from 144 columns (110 once the person asked for it); one made during the
// person's /fleet is placed at any width.
type Panes = { columns: number; isAsking: boolean; wasAsked: boolean; open: Map<string, { title: string; isPlaced: boolean }> }

type Fake = { files: Files; alive: Set<number>; toasts: string[]; runs: string[][]; reads: string[]; panes: Panes }

function engine(on: On) {
  const panes: Panes = { columns: 150, isAsking: false, wasAsked: false, open: new Map() }
  const fake: Fake = { files: new Files(), alive: new Set(), toasts: [], runs: [], reads: [], panes }
  const clock = mock.clock(on, { now: NOW })
  mock.env(on, { HOME })
  on('session.id', () => ({ value: SELF }))
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  on('command.register', () => ({ value: { command: 'fleet' } }))
  on('ui.open', (_, e) => {
    if (panes.isAsking) panes.wasAsked = true
    const needs = panes.wasAsked ? 110 : 144
    const isPlaced = panes.isAsking || panes.columns >= needs
    panes.open.set(e.id, { title: e.title ?? e.id, isPlaced })

    return { value: isPlaced ? { isPlaced: true as const } : { isPlaced: false as const, reason: `waits for ${needs} columns` } }
  })
  on('ui.close', (_, e) => {
    panes.open.delete(e.id)

    return { value: undefined }
  })
  on('ui.panes', () => ({
    value: [...panes.open].map(([id, p]) => ({ id, title: p.title, isShown: p.isPlaced, isFocused: false, isPlaced: p.isPlaced })),
  }))
  on('fs.read', (_, e) => {
    fake.reads.push(e.path)
    const text = fake.files.get(e.path)

    return text === undefined ? { deny: `ENOENT ${e.path}` } : { value: text }
  })
  on('fs.exists', (_, e) => ({ value: fake.files.has(e.path) }))
  on('fs.stat', (_, e) => {
    const text = fake.files.get(e.path)
    if (text === undefined) return { deny: `ENOENT ${e.path}` }

    return { value: { kind: 'file', size: text.length, mtimeMs: fake.files.mtimes.get(e.path) ?? NOW, isLink: false } }
  })
  on('fs.list', (_, e) => {
    const dir = `${e.path}/`
    const seen = new Map<string, { kind: 'file' | 'dir'; size: number; mtimeMs: number }>()
    for (const [path, text] of fake.files) {
      if (!path.startsWith(dir)) continue
      const [name = '', ...rest] = path.slice(dir.length).split('/')
      const isDir = rest.length > 0
      seen.set(name, { kind: isDir ? 'dir' : 'file', size: isDir ? 0 : text.length, mtimeMs: isDir ? 0 : (fake.files.mtimes.get(path) ?? NOW) })
    }
    const value = [...seen].map(([name, s]) => ({ name, ...s, isLink: false }))

    return { value }
  })
  const ran = (exitCode: number, stdout: string) => ({
    value: { exitCode, stdout, stderr: '', isStdoutTruncated: false, isStderrTruncated: false },
  })
  on('process.run', (_, e) => {
    fake.runs.push([...e.argv])
    const [cmd, ...args] = e.argv
    if (cmd === 'ps') {
      const pids = (args.at(-1) ?? '').split(',').map(Number).filter(pid => fake.alive.has(pid))

      return ran(pids.length > 0 ? 0 : 1, pids.map(p => `  ${p}\n`).join(''))
    }
    if (cmd === 'tail') {
      const text = fake.files.get(args.at(-1) ?? '') ?? ''

      return ran(0, text.slice(-Number(args[1])))
    }

    return ran(127, '')
  })
  // Beneath the plugin this stands for the engine's own band: drawn when ours yields.
  on('ui.render', ($, e) => {
    const { Text } = $.ui.resolve(e)

    return <Text>engine</Text>
  })
  on('ui.toast', (_, e) => {
    fake.toasts.push(e.text)

    return { value: undefined }
  })

  return { fake, clock }
}

type Session = { pid: number; sessionId: string; name: string; status: string; cwd?: string; waitingFor?: string; since?: number }

function addSession(fake: Fake, s: Session, said?: string, isAlive = true) {
  const cwd = s.cwd ?? '/work/my.project'
  fake.files.set(
    `${HOME}/.claude/sessions/${s.pid}.json`,
    JSON.stringify({ pid: s.pid, sessionId: s.sessionId, name: s.name, cwd, status: s.status, waitingFor: s.waitingFor, statusUpdatedAt: s.since ?? NOW - 60_000 }),
  )
  if (isAlive) fake.alive.add(s.pid)
  if (said !== undefined) {
    const rows = [
      { type: 'user', message: { role: 'user', content: 'go' } },
      { type: 'assistant', message: { role: 'assistant', content: [{ type: 'text', text: 'an older reply' }] } },
      { type: 'user', message: { role: 'user', content: 'and?' } },
      { type: 'assistant', message: { role: 'assistant', content: [{ type: 'text', text: said }, { type: 'tool_use', name: 'Bash', input: {} }] } },
      { type: 'assistant', message: { role: 'assistant', content: [{ type: 'tool_use', name: 'Read', input: {} }] } },
    ]
    // The slug: every char outside [A-Za-z0-9-] becomes '-'.
    const slug = cwd.replace(/[^A-Za-z0-9-]/g, '-')
    fake.files.set(`${HOME}/.claude/projects/${slug}/${s.sessionId}.jsonl`, rows.map(r => JSON.stringify(r)).join('\n') + '\n')
  }
}

async function start($: Engine, clock: { settle: () => Promise<void> }) {
  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })
  await clock.settle()
}

// The band's rows joined by newlines, or 'engine' when the mod drew nothing and
// handed the band on. Every band drawn is checked right-aligned at full width.
async function bandText($: Engine, surface: 'terminal' | 'desktop' = 'terminal', columns = 120, isFullscreen = false) {
  const viewport = { columns: columns + 5, rows: 40, isFullscreen }
  const ui = await $.ui.mount({ ...BAND, props: { ...BAND.props, bodyColumns: columns }, surface, viewport })
  const outer = await ui.find({ type: 'Box' })
  const rows: string[] = []
  for (const n of [0, 1, 2, 3]) {
    const row = await ui.find({ key: `line-${n}` })
    if (row) rows.push(row.text)
  }
  const engineOwn = await ui.find({ type: 'Text', text: /^engine$/ })
  await ui.unmount()
  if (rows.length === 0) return engineOwn?.text
  expect(outer?.props.alignItems).toBe('flex-end')
  expect(outer?.props.width).toBe(columns)

  return rows.join('\n')
}

test('each kind is classified, plain idle and busy are not, and the band reads as one line', async ($, on) => {
  const { fake, clock } = engine(on)
  addSession(fake, { pid: 11, sessionId: 'a', name: 'deployer', status: 'idle', since: NOW - 50_000 }, 'Ready.\nRUN IN CONDUCTOR: deploy the thing')
  addSession(fake, { pid: 12, sessionId: 'b', name: 'draft review', status: 'shell', since: NOW - 40_000 }, 'QUESTION for the operator: which draft?')
  addSession(fake, { pid: 13, sessionId: 'c', name: 'pane one', status: 'idle', since: NOW - 30_000 }, 'NEEDS YOU IN THIS PANE: confirm the restart')
  addSession(fake, { pid: 14, sessionId: 'd', name: 'blocked', status: 'waiting', waitingFor: 'permission: Bash', since: NOW - 10_000 })
  addSession(fake, { pid: 15, sessionId: 'e', name: 'plain idle', status: 'idle' }, 'All done, tests pass.')
  addSession(fake, { pid: 16, sessionId: 'f', name: 'busy one', status: 'busy' }, 'QUESTION for the operator: stale, it is busy now')
  await start($, clock)

  for (const surface of ['terminal', 'desktop'] as const) {
    const text = await bandText($, surface)
    expect(text).toBe('4 need you: blocked (prompt), deployer (approve), draft review (asks), pane one (in its pane)')
  }
})

test('dead pids and the band’s own session are left out; nothing left hides the band', async ($, on) => {
  const { fake, clock } = engine(on)
  addSession(fake, { pid: 21, sessionId: SELF, name: 'me', status: 'idle' }, 'QUESTION for the operator: my own')
  addSession(fake, { pid: 22, sessionId: 'gone', name: 'ghost', status: 'waiting' }, undefined, false)
  addSession(fake, { pid: 23, sessionId: 'quiet', name: 'quiet', status: 'idle' }, 'Nothing to ask.')
  fake.files.set(`${HOME}/.claude/sessions/23.5c1f.key`, 'not json')
  await start($, clock)

  expect(await bandText($)).toBe('engine')
})

test('a live conductor is named after asks/approve, not after prompt-only, and never in its own band', async ($, on) => {
  const { fake, clock } = engine(on)
  addSession(fake, { pid: 31, sessionId: 'a', name: 'deployer', status: 'idle' }, 'RUN IN CONDUCTOR: pm2 restart x')
  fake.files.set(`${HOME}/.claude/conductor.json`, JSON.stringify({ sessionId: 'cond', name: 'conductor', pid: 99, beat: NOW / 1000 - 30 }))
  fake.alive.add(99)
  await start($, clock)
  expect(await bandText($)).toBe('1 needs you: deployer (approve) → answer in conductor')

  // 70 s later the heartbeat is 100 s old: past 90 s it is no conductor.
  await clock.advance(70_000)
  expect(await bandText($)).toBe('1 needs you: deployer (approve)')
})

test('prompt-only needs get no conductor suffix', async ($, on) => {
  const { fake, clock } = engine(on)
  addSession(fake, { pid: 41, sessionId: 'w', name: 'stuck', status: 'waiting', waitingFor: 'input needed' })
  fake.files.set(`${HOME}/.claude/conductor.json`, JSON.stringify({ sessionId: 'cond', name: 'conductor', pid: 98, beat: NOW / 1000 }))
  fake.alive.add(98)
  await start($, clock)

  expect(await bandText($)).toBe('1 needs you: stuck (prompt)')
})

test('a click shows the waitingFor or the question line', async ($, on) => {
  const { fake, clock } = engine(on)
  addSession(fake, { pid: 51, sessionId: 'w', name: 'stuck', status: 'waiting', waitingFor: 'permission: Bash' })
  addSession(fake, { pid: 52, sessionId: 'q', name: 'asker', status: 'idle' }, 'Did the first half.\n\nQUESTION for the operator: ship\n  it today?')
  await start($, clock)

  const ui = await $.ui.mount({ ...BAND, surface: 'terminal' })
  await ui.press({ key: 's-w' })
  await ui.press({ key: 's-q' })
  await ui.unmount()
  expect(fake.toasts).toEqual([
    'stuck: blocked on a prompt in its pane: permission: Bash',
    'asker: QUESTION for the operator: ship it today?',
  ])
})

test('a narrow band truncates names and folds the rest into "+N more"', async ($, on) => {
  const { fake, clock } = engine(on)
  addSession(fake, { pid: 61, sessionId: 'a', name: 'a really very long session name indeed', status: 'idle', since: NOW - 3000 }, 'QUESTION for the operator: a')
  addSession(fake, { pid: 62, sessionId: 'b', name: 'second', status: 'idle', since: NOW - 2000 }, 'QUESTION for the operator: b')
  addSession(fake, { pid: 63, sessionId: 'c', name: 'third', status: 'idle', since: NOW - 1000 }, 'QUESTION for the operator: c')
  await start($, clock)

  expect(await bandText($, 'terminal', 64)).toBe('3 need you: a really very long se… (asks), second (asks) +1 more')
})

test('a transcript past the tail size is read with tail, and found by sessionId when the cwd slug misses', async ($, on) => {
  const { fake, clock } = engine(on)
  addSession(fake, { pid: 71, sessionId: 'big', name: 'big one', status: 'idle', cwd: '/elsewhere' })
  const padding = JSON.stringify({ type: 'user', message: { content: 'x'.repeat(300 * 1024) } })
  const last = JSON.stringify({ type: 'assistant', message: { content: [{ type: 'text', text: 'NEEDS YOU IN THIS PANE: approve the migration' }] } })
  fake.files.set(`${HOME}/.claude/projects/-moved-dir/big.jsonl`, `${padding}\n${last}\n`)
  await start($, clock)

  expect(await bandText($)).toBe('1 needs you: big one (in its pane)')
  expect(fake.runs.some(argv => argv[0] === 'tail')).toBe(true)
})

test('a session that gets answered drops off at the next poll', async ($, on) => {
  const { fake, clock } = engine(on)
  addSession(fake, { pid: 81, sessionId: 'a', name: 'asker', status: 'idle' }, 'QUESTION for the operator: go?')
  await start($, clock)
  expect(await bandText($)).toBe('1 needs you: asker (asks)')

  addSession(fake, { pid: 81, sessionId: 'a', name: 'asker', status: 'busy', since: NOW + 1 })
  await clock.advance(5000)
  expect(await bandText($)).toBe('engine')
})

// The conductor's own session: SELF is the live conductor.
function conducting(fake: Fake) {
  fake.files.set(`${HOME}/.claude/conductor.json`, JSON.stringify({ sessionId: SELF, name: 'me as conductor', pid: 98, beat: NOW / 1000 }))
  fake.alive.add(98)
}

test('conductor: the band always shows, with the fleet and "needs you: none" when nothing does', async ($, on) => {
  const { fake, clock } = engine(on)
  conducting(fake)
  await start($, clock)
  expect(await bandText($)).toBe('fleet 0 · needs you: none')

  addSession(fake, { pid: 101, sessionId: 'b1', name: 'builder', status: 'busy', since: NOW - 9000 })
  addSession(fake, { pid: 102, sessionId: 'b2', name: 'scanner', status: 'busy', since: NOW - 20_000 })
  addSession(fake, { pid: 103, sessionId: 'i1', name: 'resting', status: 'idle' }, 'All done.')
  addSession(fake, { pid: 104, sessionId: 'i2', name: 'monitor', status: 'shell' }, 'Watching the log.')
  addSession(fake, { pid: 105, sessionId: 'x', name: 'ghost', status: 'busy' }, undefined, false)
  await clock.advance(5000)

  // Longest-busy first; dead pids and the conductor itself are not counted.
  for (const surface of ['terminal', 'desktop'] as const) {
    expect(await bandText($, surface)).toBe('fleet 4 · busy: scanner, builder · idle 2 · needs you: none')
  }
})

test('conductor: what needs the operator leads, waiting first, with no "answer in" suffix', async ($, on) => {
  const { fake, clock } = engine(on)
  conducting(fake)
  addSession(fake, { pid: 111, sessionId: 'a', name: 'deployer', status: 'idle', since: NOW - 50_000 }, 'RUN IN CONDUCTOR: ship it')
  addSession(fake, { pid: 112, sessionId: 'q', name: 'draft review', status: 'idle', since: NOW - 40_000 }, 'QUESTION for the operator: which one?')
  addSession(fake, { pid: 113, sessionId: 'w', name: 'stuck', status: 'waiting', since: NOW - 1000 })
  addSession(fake, { pid: 114, sessionId: 'b', name: 'builder', status: 'busy' })
  addSession(fake, { pid: 115, sessionId: 'i', name: 'resting', status: 'idle' }, 'Nothing to ask.')
  await start($, clock)

  expect(await bandText($)).toBe('needs you: stuck (prompt), deployer (approve), draft review (asks) · busy: builder · idle 1')
})

test('conductor: what one line can\'t hold goes to up to three right-aligned lines, needs, busy, idle', async ($, on) => {
  const { fake, clock } = engine(on)
  conducting(fake)
  for (const [i, name] of ['alpha', 'bravo', 'charlie', 'delta', 'echo'].entries()) {
    addSession(fake, { pid: 120 + i, sessionId: `b${i}`, name, status: 'busy', since: NOW - 10_000 + i })
  }
  await start($, clock)
  // Wide enough: one line.
  expect(await bandText($, 'terminal', 80)).toBe('fleet 5 · busy: alpha, bravo, charlie, delta, echo · needs you: none')
  // Too narrow for one line: the summary, then the busy names.
  expect(await bandText($, 'terminal', 60)).toBe('fleet 5 · needs you: none\nbusy: alpha, bravo, charlie, delta, echo')
  // Narrower still: the busy line folds into "+N" rather than vanishing.
  expect(await bandText($, 'terminal', 30)).toBe('fleet 5 · needs you: none\nbusy: alpha, bravo, charlie +2')

  addSession(fake, { pid: 130, sessionId: 'q1', name: 'first asker', status: 'idle', since: NOW - 3000 }, 'QUESTION for the operator: a')
  addSession(fake, { pid: 131, sessionId: 'q2', name: 'second asker', status: 'idle', since: NOW - 2000 }, 'QUESTION for the operator: b')
  addSession(fake, { pid: 132, sessionId: 'r', name: 'resting', status: 'idle' }, 'Done.')
  await clock.advance(5000)
  expect(await bandText($, 'terminal', 50)).toBe(
    'needs you: first asker (asks), second asker (asks)\nbusy: alpha, bravo, charlie, delta, echo\nidle 1',
  )
  expect(await bandText($, 'terminal', 40)).toBe('needs you: first asker (asks) +1\nbusy: alpha, bravo, charlie, delta, echo\nidle 1')
})

test('conductor: a click on a busy name shows the start of its last text', async ($, on) => {
  const { fake, clock } = engine(on)
  conducting(fake)
  addSession(fake, { pid: 141, sessionId: 'b', name: 'builder', status: 'busy' }, `Running the migration now.\n${'step '.repeat(60)}`)
  addSession(fake, { pid: 142, sessionId: 'e', name: 'fresh', status: 'busy' })
  await start($, clock)

  const ui = await $.ui.mount({ ...BAND, surface: 'terminal' })
  await ui.press({ key: 's-b' })
  await ui.press({ key: 's-e' })
  await ui.unmount()
  expect(fake.toasts[0]).toMatch(/^builder \(busy\): Running the migration now\. step step .*…$/)
  expect(fake.toasts[0]!.length).toBeLessThan(200)
  expect(fake.toasts[1]).toBe('fresh (busy): (no text yet)')
})

test('another session keeps the old band while a conductor runs elsewhere', async ($, on) => {
  const { fake, clock } = engine(on)
  fake.files.set(`${HOME}/.claude/conductor.json`, JSON.stringify({ sessionId: 'cond', name: 'conductor', pid: 98, beat: NOW / 1000 }))
  fake.alive.add(98)
  addSession(fake, { pid: 151, sessionId: 'b', name: 'builder', status: 'busy' })
  addSession(fake, { pid: 152, sessionId: 'i', name: 'resting', status: 'idle' }, 'Done.')
  await start($, clock)

  expect(await bandText($)).toBe('engine')
})

// ---- The Fleet sidebar (fullscreen) ----

const PANE = {
  plugin: 'conductor-band',
  component: 'Pane',
  requestId: 'fleet',
  props: {
    title: 'Fleet',
    isFocused: false,
    bodyColumns: 44,
    placement: 'dock',
    scroll: { offset: 0, bodyRows: 40 },
    view: {},
  },
} as const

async function paneText($: Engine, surface: 'terminal' | 'desktop' = 'terminal') {
  const ui = await $.ui.mount({ ...PANE, surface })
  const text = (await ui.find({ type: 'Box' }))?.text ?? (await ui.find({ type: 'Text' }))?.text
  await ui.unmount()

  return text ?? ''
}

// The person types /fleet: an open made while it runs counts as asked.
async function fleetCommand($: Engine, fake: Fake) {
  fake.panes.isAsking = true
  try {
    return await $.command.run({ command: 'fleet', args: '' } as never)
  } finally {
    fake.panes.isAsking = false
  }
}

function seedFleet(fake: Fake) {
  addSession(fake, { pid: 201, sessionId: 'q', name: 'draft review', status: 'idle', since: NOW - 120_000 }, 'Half done.\nQUESTION for the operator: which draft?\nA is shorter.\nB is safer.')
  addSession(fake, { pid: 202, sessionId: 'w', name: 'stuck', status: 'waiting', waitingFor: 'permission: Bash', since: NOW - 5000 })
  addSession(fake, { pid: 203, sessionId: 'b1', name: 'builder', status: 'busy', since: NOW - 300_000 }, 'Running the migration.\nStep two next.')
  addSession(fake, { pid: 204, sessionId: 'b2', name: 'scanner', status: 'busy', since: NOW - 30_000 }, 'Scanning the repo.')
  addSession(fake, { pid: 205, sessionId: 'i1', name: 'resting', status: 'idle', since: NOW - 7_200_000 }, 'All done.')
}

test('fullscreen conductor: the Fleet sidebar docks itself and the band steps aside', async ($, on) => {
  const { fake, clock } = engine(on)
  conducting(fake)
  seedFleet(fake)
  await start($, clock)
  // The band's first draw tells the mod it is fullscreen; the next poll docks the pane.
  await bandText($, 'terminal', 145, true)
  await clock.advance(5000)

  expect(fake.panes.open.get('fleet')).toEqual({ title: 'Fleet', isPlaced: true })
  expect(await bandText($, 'terminal', 145, true)).toBe('engine')

  for (const surface of ['terminal', 'desktop'] as const) {
    const text = await paneText($, surface)
    // needs-you first (waiting first), then busy (longest first), then idle.
    const order = ['stuck', 'draft review', 'builder', 'scanner', 'resting'].map(name => text.indexOf(name))
    expect(order.every(at => at >= 0)).toBe(true)
    expect([...order].sort((a, b) => a - b)).toEqual(order)
    expect(text).toContain('stuck · prompt')
    expect(text).toContain('draft review · asks')
    // The first two lines of the question, not the third.
    expect(text).toContain('QUESTION for the operator: which draft?')
    expect(text).toContain('A is shorter.')
    expect(text).not.toContain('B is safer.')
    // Busy: how long and the first line of its last text; idle: its age.
    expect(text).toContain('builder · 5m')
    expect(text).toContain('Running the migration.')
    expect(text).not.toContain('Step two next.')
    expect(text).toContain('resting · 2h00m')
    expect(text).not.toContain('me as conductor')
  }
})

test('a sidebar row clicked shows its full text, clicked again folds', async ($, on) => {
  const { fake, clock } = engine(on)
  conducting(fake)
  seedFleet(fake)
  await start($, clock)
  await bandText($, 'terminal', 145, true)
  await clock.advance(5000)

  const ui = await $.ui.mount({ ...PANE, surface: 'terminal' })
  await ui.press({ key: 's-q' })
  expect((await ui.find({ key: 'row-q' }))?.text).toContain('B is safer.')
  await ui.press({ key: 's-b1' })
  expect((await ui.find({ key: 'row-b1' }))?.text).toContain('Step two next.')
  expect((await ui.find({ key: 'row-q' }))?.text).not.toContain('B is safer.')
  await ui.press({ key: 's-b1' })
  expect((await ui.find({ key: 'row-b1' }))?.text).not.toContain('Step two next.')
  await ui.unmount()
})

test('main screen (not fullscreen): no sidebar, the right-aligned band as before', async ($, on) => {
  const { fake, clock } = engine(on)
  conducting(fake)
  seedFleet(fake)
  await start($, clock)
  await bandText($, 'terminal', 160, false)
  await clock.advance(5000)

  expect(fake.panes.open.size).toBe(0)
  expect(await bandText($, 'terminal', 160, false)).toBe(
    'needs you: stuck (prompt), draft review (asks) · busy: builder, scanner · idle 1',
  )
})

test('width: under 144 columns the sidebar waits and the band stays; /fleet places it at any width', async ($, on) => {
  const { fake, clock } = engine(on)
  fake.panes.columns = 120
  conducting(fake)
  seedFleet(fake)
  await start($, clock)
  await bandText($, 'terminal', 115, true)
  await clock.advance(5000)

  expect(fake.panes.open.get('fleet')?.isPlaced).toBe(false)
  expect(await bandText($, 'terminal', 115, true)).toContain('needs you: stuck (prompt)')

  const opened = await fleetCommand($, fake)
  expect(JSON.stringify(opened)).toContain('Fleet sidebar opened.')
  expect(fake.panes.open.get('fleet')?.isPlaced).toBe(true)
  expect(await bandText($, 'terminal', 115, true)).toBe('engine')
})

test('/fleet toggles; closed in the conductor, the sidebar stays shut until /fleet', async ($, on) => {
  const { fake, clock } = engine(on)
  conducting(fake)
  seedFleet(fake)
  await start($, clock)
  await bandText($, 'terminal', 150, true)
  await clock.advance(5000)
  expect(fake.panes.open.get('fleet')?.isPlaced).toBe(true)

  // Closed: later polls do not reopen it, and the band comes back.
  expect(JSON.stringify(await fleetCommand($, fake))).toContain('Fleet sidebar closed.')
  await clock.advance(12_000)
  expect(fake.panes.open.has('fleet')).toBe(false)
  expect(await bandText($, 'terminal', 150, true)).toContain('needs you: stuck (prompt)')

  expect(JSON.stringify(await fleetCommand($, fake))).toContain('Fleet sidebar opened.')
  expect(fake.panes.open.get('fleet')?.isPlaced).toBe(true)
  expect(await bandText($, 'terminal', 150, true)).toBe('engine')
})

test('other sessions: no sidebar on their own, but /fleet opens one with the whole fleet', async ($, on) => {
  const { fake, clock } = engine(on)
  fake.files.set(`${HOME}/.claude/conductor.json`, JSON.stringify({ sessionId: 'cond', name: 'conductor', pid: 98, beat: NOW / 1000 }))
  fake.alive.add(98)
  seedFleet(fake)
  await start($, clock)
  await bandText($, 'terminal', 150, true)
  await clock.advance(5000)
  expect(fake.panes.open.size).toBe(0)
  // Today's band, unchanged.
  expect(await bandText($, 'terminal', 150, true)).toBe('2 need you: stuck (prompt), draft review (asks) → answer in conductor')

  await fleetCommand($, fake)
  await clock.advance(5000)
  const text = await paneText($)
  expect(text).toContain('builder · 5m')
  expect(text).toContain('resting')
  expect(await bandText($, 'terminal', 150, true)).toBe('engine')
})

test('the conductor stepping down closes the sidebar it opened for itself', async ($, on) => {
  const { fake, clock } = engine(on)
  conducting(fake)
  seedFleet(fake)
  await start($, clock)
  await bandText($, 'terminal', 150, true)
  await clock.advance(5000)
  expect(fake.panes.open.has('fleet')).toBe(true)

  // 100 s on, the heartbeat is stale: no conductor, so the auto sidebar goes.
  await clock.advance(100_000)
  expect(fake.panes.open.has('fleet')).toBe(false)
})

test('sidebar: idle and busy rows say where each left off, read again only when a transcript changes', async ($, on) => {
  const { fake, clock } = engine(on)
  conducting(fake)
  addSession(fake, { pid: 301, sessionId: 'i1', name: 'indexer', status: 'idle', since: NOW - 60_000 },
    '## Result\n\n**Rebuilt** the `search.idx` index for [[Vault Health]], e.g. 2.1.3 notes. Then cleaned up.')
  addSession(fake, { pid: 302, sessionId: 'i2', name: 'asker', status: 'idle', since: NOW - 30_000 },
    'Staged the branch. Tests pass.\n\nWant me to merge it into main?')
  addSession(fake, { pid: 303, sessionId: 'i3', name: 'talker', status: 'idle', since: NOW - 10_000 },
    'This first sentence is long enough that the sidebar has to wrap it over two lines and then cut the rest of it off. Second.')
  addSession(fake, { pid: 304, sessionId: 'b1', name: 'builder', status: 'busy', since: NOW - 5000 },
    'Migrating the tables now, one at a time, so expect this to take a while. Then tests.')
  await start($, clock)
  await bandText($, 'terminal', 150, true)
  await clock.advance(5000)

  const ui = await $.ui.mount({ ...PANE, props: { ...PANE.props, bodyColumns: 40 }, surface: 'terminal' })
  // A row's text with its wrapped lines' indents collapsed.
  const row = async (id: string) => ((await ui.find({ key: `row-${id}` }))?.text ?? '').replace(/\s+/g, ' ')
  expect(await row('i1')).toContain('Rebuilt the search.idx index for Vault Health, e.g. 2.1.3 notes.')
  expect(await row('i1')).not.toContain('Then cleaned up')
  expect(await row('i2')).toContain('asks: Want me to merge it into main?')
  // Two lines at most, each within the body (40 less the indent), cut with "…".
  const talker = (await ui.findAll({ type: 'Text' })).map(t => t.text).filter(t => t.startsWith('  ') && /sentence|wrap|lines|cut/.test(t))
  expect(talker.length).toBe(2)
  expect(talker.every(t => t.length <= 40)).toBe(true)
  expect(talker[1]?.endsWith('…')).toBe(true)
  // A busy row gets one line.
  expect(await row('b1')).toContain('Migrating the tables now')
  expect(await row('b1')).not.toContain('Then tests')
  // The full text is still a click away.
  await ui.press({ key: 's-i1' })
  expect(await row('i1')).toContain('Then cleaned up.')
  await ui.unmount()

  // Unchanged transcripts are not read again on later polls; a changed one is.
  const transcripts = () => fake.reads.filter(path => path.endsWith('.jsonl')).length
  const before = transcripts()
  await clock.advance(8000)
  expect(transcripts()).toBe(before)
  addSession(fake, { pid: 302, sessionId: 'i2', name: 'asker', status: 'idle', since: NOW - 30_000 }, 'Merged it. All green.')
  await clock.advance(5000)
  expect(transcripts()).toBe(before + 1)
  expect(await paneText($)).toContain('Merged it.')
})

test('a last text pushed past 256 KB by later records is found in a wider tail', async ($, on) => {
  const { fake, clock } = engine(on)
  addSession(fake, { pid: 401, sessionId: 'far', name: 'far one', status: 'idle', cwd: '/far' })
  const said = JSON.stringify({ type: 'assistant', message: { content: [{ type: 'text', text: 'QUESTION for the operator: keep going?' }] } })
  const bulky = JSON.stringify({ type: 'user', message: { content: 'x'.repeat(400 * 1024) } })
  fake.files.set(`${HOME}/.claude/projects/-far/far.jsonl`, `${said}\n${bulky}\n`)
  await start($, clock)

  expect(await bandText($)).toBe('1 needs you: far one (asks)')
  // 256 KB by tail first; the file is under 1 MiB, so the wider read is the whole file.
  expect(fake.runs.filter(argv => argv[0] === 'tail').map(argv => argv[2])).toEqual([String(256 * 1024)])
  expect(fake.reads.filter(path => path.endsWith('far.jsonl')).length).toBe(1)
})
