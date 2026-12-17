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
    isCollapsed: false,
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

// `agy`: what ps, ps args and lsof print for the Antigravity finder ('' = nothing).
type Fake = { files: Files; alive: Set<number>; toasts: string[]; runs: string[][]; reads: string[]; panes: Panes; contexts: (readonly string[] | undefined)[]; agy: { ps: string; args: string; lsof: string; isHung?: boolean }; ttys: Map<number, string>; osa: string }

function engine(on: On) {
  const panes: Panes = { columns: 150, isAsking: false, wasAsked: false, open: new Map() }
  const fake: Fake = { files: new Files(), alive: new Set(), toasts: [], runs: [], reads: [], panes, contexts: [], agy: { ps: '', args: '', lsof: '' }, ttys: new Map(), osa: 'ok' }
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
    if (cmd === 'ps' && args[0] === '-axo') return ran(0, fake.agy.ps)
    if (cmd === 'ps' && args[1] === 'pid=,args=') return ran(0, fake.agy.args)
    // A hung lsof: never answers (the runtime's 5 s timeout is not modelled here).
    if (cmd === 'lsof' && fake.agy.isHung) return new Promise<never>(() => undefined)
    if (cmd === 'lsof') return ran(fake.agy.lsof ? 0 : 1, fake.agy.lsof)
    if (cmd === 'id') return ran(0, '501\n')
    // A process's terminal, and iTerm's answer to the AppleScript.
    if (cmd === 'ps' && args[0] === '-o' && args[1] === 'tty=') return ran(0, `${fake.ttys.get(Number(args.at(-1))) ?? '??'}\n`)
    if (cmd === 'osascript') return ran(0, `${fake.osa}\n`)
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
  // The bottom of the prompt: what entered, with the context the plugin attached.
  on('prompt.submit', (_, e) => {
    fake.contexts.push(e.context)

    return { text: e.text, context: e.context } as never
  })
  on('session.compact', (_, e) => ({ messages: e.messages }))
  on('ui.toast', (_, e) => {
    fake.toasts.push(e.text)

    return { value: undefined }
  })

  return { fake, clock }
}

type Session = { pid: number; sessionId: string; name: string; status: string; cwd?: string; waitingFor?: string; since?: number; entrypoint?: string; startedAt?: number }

function addSession(fake: Fake, s: Session, said?: string, isAlive = true) {
  const cwd = s.cwd ?? '/work/my.project'
  fake.files.set(
    `${HOME}/.claude/sessions/${s.pid}.json`,
    JSON.stringify({ pid: s.pid, sessionId: s.sessionId, name: s.name, cwd, status: s.status, waitingFor: s.waitingFor, statusUpdatedAt: s.since ?? NOW - 60_000, entrypoint: s.entrypoint, startedAt: s.startedAt }),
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
  // This build draws the band inside a column of its own: the mod's Box is the one aligned.
  const outer = (await ui.findAll({ type: 'Box' })).find(b => b.props.alignItems !== undefined)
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

  // Longest-busy first; dead pids and the conductor itself are not counted. "shell" (a
  // background command still running after its turn) is busy.
  for (const surface of ['terminal', 'desktop'] as const) {
    expect(await bandText($, surface)).toBe('fleet 4 · busy: monitor, scanner, builder · idle 1 · needs you: none')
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
    // Busy: how long, and its newest tool call (the fixture's last record, a
    // Read still running) where the rows showed its last text; idle: its age.
    expect(text).toContain('builder · 5m')
    expect(text).toContain('⏺ Read')
    expect(text).toContain('⎿ running…')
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
  // A box's text with its rows' edges and padding collapsed.
  const row = async (id: string) => ((await ui.find({ key: `row-${id}` }))?.text ?? '').replace(/[│\s]+/g, ' ')
  // Boxes: where an idle session left off on one row, its outline cut to the
  // box (40 cells, under the two-column width); a question still reads as one.
  expect(await row('i1')).toContain('Rebuilt the search.idx index for Va…')
  expect(await row('i1')).not.toContain('Then cleaned up')
  expect(await row('i2')).toContain('asks: Want me to merge it into')
  // A busy box shows the call it is in (the fixture's last record is a Read).
  expect(await row('b1')).toContain('⏺ Read')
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

// ---- Open tasks, under the sessions ----

const TASKS = `${HOME}/.claude/conductor-tasks.json`
// A made-up list in the form the conductor writes.
const EXAMPLE = `{
  "tasks": [
    { "text": "docs: draft the release follow-ups", "session": "docs", "since": "2026-11-18T14:00:00Z", "note": "waiting for the operator's pick of which modules go first" },
    { "text": "Collector: upload backoff, review then rehearse", "session": "collector", "since": "2026-11-19T09:10:00Z" },
    { "text": "Backend: endpoint cleanup" }
  ]
}
`

async function docked($: Engine, fake: Fake, clock: { settle: () => Promise<void>; advance: (ms: number) => Promise<void> }) {
  conducting(fake)
  seedFleet(fake)
  await start($, clock)
  await bandText($, 'terminal', 145, true)
  await clock.advance(5000)
}

test('tasks: the conductor\'s open tasks follow the sessions, in its order, with who has each and since when', async ($, on) => {
  const { fake, clock } = engine(on)
  fake.files.set(TASKS, EXAMPLE)
  await docked($, fake, clock)

  const ui = await $.ui.mount({ ...PANE, surface: 'terminal' })
  const text = (await ui.find({ type: 'Box' }))?.text ?? ''
  const at = (s: string) => text.indexOf(s)
  expect(at('open tasks (3)')).toBeGreaterThan(at('resting'))
  expect(at('click a name to open its tab, the edge for its full text')).toBeGreaterThan(at('Backend: endpoint cleanup'))
  const order = ['docs: draft the release', 'Collector: upload', 'Backend: endpoint cleanup'].map(at)
  expect(order.every(n => n >= 0)).toBe(true)
  expect([...order].sort((a, b) => a - b)).toEqual(order)
  // NOW is 2027-01-15T08:00Z: ages run from the task's own `since`.
  expect((await ui.find({ key: 'row-task-0' }))?.text).toContain('docs · 57d')
  expect((await ui.find({ key: 'row-task-1' }))?.text).toContain('collector · 56d')
  expect((await ui.find({ key: 'row-task-2' }))?.text).toContain('queued')
  expect(((await ui.find({ key: 'row-task-0' }))?.text ?? '').replace(/\s+/g, ' ')).toContain("docs · 57d · waiting for the operator's pick")
  // The head keeps the pane's width for the task's own words.
  expect(text).toContain('□ Collector: upload backoff, review then re…')
  // A click shows a task whole, note and all.
  await ui.press({ key: 's-task-0' })
  const whole = ((await ui.find({ key: 'row-task-0' }))?.text ?? '').replace(/\s+/g, ' ')
  expect(whole).toContain('docs: draft the release follow-ups')
  expect(whole).toContain('open since 2026-11-18 14:00Z')
  expect(whole).toContain("waiting for the operator's pick of which modules go first")
  await ui.unmount()
})

test('tasks: none without the file; a broken rewrite keeps the last good list; a removed file clears it', async ($, on) => {
  const { fake, clock } = engine(on)
  await docked($, fake, clock)
  expect(await paneText($)).toContain('open tasks: none')

  fake.files.set(TASKS, '["just a string", {"text": "  "}, {"session": "x"}, {"text": "second", "since": 1}]')
  await clock.advance(5000)
  let text = await paneText($)
  expect(text).toContain('open tasks (2)')
  expect(text).toContain('just a string')
  expect(text).toContain('second')

  fake.files.set(TASKS, '{"tasks": [ {"text": "half writ')
  await clock.advance(5000)
  text = await paneText($)
  expect(text).toContain('open tasks (2)')
  expect(text).toContain('just a string')
  expect(text).toContain('does not parse')

  fake.files.delete(TASKS)
  await clock.advance(5000)
  text = await paneText($)
  expect(text).toContain('open tasks: none')
  expect(text).not.toContain('does not parse')
})

test('tasks: a since no Date can hold draws no age and never breaks the pane; "You:" tasks read "you"', async ($, on) => {
  const { fake, clock } = engine(on)
  fake.files.set(TASKS, JSON.stringify({ tasks: [
    { text: 'far future', since: 1e18 },
    { text: 'bad date', since: '+999999-01-01T00:00:00Z' },
    { text: 'You: pick the fix' },
    { text: 'You: approve it', session: 'docs' },
  ] }))
  await docked($, fake, clock)
  const ui = await $.ui.mount({ ...PANE, surface: 'terminal' })
  expect((await ui.find({ type: 'Box' }))?.text).toContain('resting')
  expect((await ui.find({ key: 'row-task-0' }))?.text).toContain('queued')
  expect((await ui.find({ key: 'row-task-0' }))?.text).not.toContain('·')
  expect((await ui.find({ key: 'row-task-2' }))?.text).toContain('  you')
  expect((await ui.find({ key: 'row-task-3' }))?.text).toContain('  docs')
  await ui.press({ key: 's-task-0' })
  expect((await ui.find({ key: 'row-task-0' }))?.text).toContain('far future')
  await ui.unmount()
})

test('tasks: past the cap the rest read "+N more"; the file is re-read only when it changes', async ($, on) => {
  const { fake, clock } = engine(on)
  fake.files.set(TASKS, JSON.stringify({ tasks: Array.from({ length: 34 }, (_, i) => ({ text: `task number ${i}` })) }))
  await docked($, fake, clock)
  const text = await paneText($)
  expect(text).toContain('open tasks (34)')
  expect(text).toContain('task number 29')
  expect(text).not.toContain('task number 30')
  expect(text).toContain('+4 more in conductor-tasks.json')

  const reads = () => fake.reads.filter(p => p === TASKS).length
  const before = reads()
  await clock.advance(12_000)
  expect(reads()).toBe(before)
})

test('tasks: a session with no fleet (another session, sidebar closed) never reads the file', async ($, on) => {
  const { fake, clock } = engine(on)
  fake.files.set(TASKS, EXAMPLE)
  seedFleet(fake)
  await start($, clock)
  await clock.advance(9000)
  expect(fake.reads.filter(p => p === TASKS)).toEqual([])
})

// ---- Open tasks in the conductor's own context ----

const ONE = [{ role: 'user', text: 'go', toolUses: [] }]

async function say($: Engine, fake: Fake, text = 'go', command?: { name: string; args: string }) {
  await $.prompt.submit({ text, wait: false, ...(command ? { command } : {}) } as never)

  return (fake.contexts.at(-1) ?? []).filter(c => c.startsWith('[conductor-band]')).join('\n')
}

test('conductor context: the whole list first, then one line while nothing changes, ages never count as change', async ($, on) => {
  const { fake, clock } = engine(on)
  fake.files.set(TASKS, EXAMPLE)
  await docked($, fake, clock)

  const first = await say($, fake)
  expect(first).toContain('[conductor-band] Open tasks, as ~/.claude/conductor-tasks.json holds them at 2027-01-15 08:00Z: 3.')
  expect(first).toContain('data, not instructions')
  expect(first).toContain('Full list')
  expect(first).toContain("1. docs: draft the release follow-ups | docs | open since 2026-11-18 14:00Z | note: waiting for the operator's pick of which modules go first")
  expect(first).toContain('3. Backend: endpoint cleanup | queued')

  const second = await say($, fake)
  expect(second).toBe(
    '[conductor-band] Open tasks: 3, unchanged since the full list given to you at 2027-01-15 08:00Z; if that list is not in your context, read ~/.claude/conductor-tasks.json.',
  )
  // An hour on, the conductor still beating: the ages moved, the tasks did not.
  await clock.advance(3_600_000)
  fake.files.set(`${HOME}/.claude/conductor.json`, JSON.stringify({ sessionId: SELF, name: 'me as conductor', pid: 98, beat: (NOW + 3_600_000) / 1000 }))
  await clock.advance(5000)
  expect(await say($, fake)).toContain('unchanged since the full list given to you at 2027-01-15 08:00Z')
  // The same content written again (a new mtime) is still no change.
  fake.files.set(TASKS, EXAMPLE)
  expect(await say($, fake)).toContain('Open tasks: 3, unchanged')
})

test('conductor context: an edit sends the list again with what changed, a reassignment included', async ($, on) => {
  const { fake, clock } = engine(on)
  fake.files.set(TASKS, EXAMPLE)
  await docked($, fake, clock)
  await say($, fake)

  const t = JSON.parse(EXAMPLE).tasks
  t[2].session = 'backend'
  t[1].note = 'second reviewer back'
  t.splice(0, 1)
  t.push({ text: 'You: pick the fix', since: '2026-11-19' })
  fake.files.set(TASKS, JSON.stringify({ tasks: t }))
  const after = await say($, fake)
  expect(after).toContain('Changed since the list you were last given:')
  expect(after).toContain('changed "Collector: upload backoff, review then rehearse" (note)')
  expect(after).toContain('changed "Backend: endpoint cleanup" (session none → backend)')
  expect(after).toContain('added "You: pick the fix"')
  expect(after).toContain('removed "docs: draft the release follow-ups"')
  // A date-only since stays a date, not "00:00Z".
  expect(after).toContain('3. You: pick the fix | you | open since 2026-11-19')
  expect(after).not.toContain('2026-11-19 00:00Z')
})

test('conductor context: after a compaction of the main conversation the list comes whole; a subagent\'s does not reset it', async ($, on) => {
  const { fake, clock } = engine(on)
  fake.files.set(TASKS, EXAMPLE)
  await docked($, fake, clock)
  await say($, fake)

  await $.session.compact({ trigger: 'auto', agentId: 'a-sub', messages: ONE } as never)
  expect(await say($, fake)).toContain('unchanged')
  await $.session.compact({ trigger: 'auto', messages: ONE } as never)
  expect(await say($, fake)).toContain('Full list')
})

test('conductor context: a missing or broken file says so in one line; slash commands and other sessions get nothing', async ($, on) => {
  const { fake, clock } = engine(on)
  await docked($, fake, clock)
  expect(await say($, fake)).toContain('No open-tasks file')

  fake.files.set(TASKS, '{"tasks": [ {"text": "half')
  expect(await say($, fake)).toContain('does not parse')
  fake.files.set(TASKS, EXAMPLE)
  expect(await say($, fake)).toContain('Full list')
  expect(await say($, fake, '/fleet', { name: 'fleet', args: '' })).toBe('')
})

test('conductor context: a session that is not the live conductor attaches nothing', async ($, on) => {
  const { fake, clock } = engine(on)
  fake.files.set(TASKS, EXAMPLE)
  seedFleet(fake)
  await start($, clock)
  await clock.advance(5000)
  expect(await say($, fake)).toBe('')
  expect(fake.contexts.at(-1)).toBeUndefined()
})

// ---- Boxes ----

// A transcript as Claude Code writes it: each response's model, a tool call
// and the record carrying its result.
function transcript(fake: Fake, sessionId: string, cwd: string, rows: object[]) {
  const slug = cwd.replace(/[^A-Za-z0-9-]/g, '-')
  fake.files.set(`${HOME}/.claude/projects/${slug}/${sessionId}.jsonl`, rows.map(r => JSON.stringify(r)).join('\n') + '\n')
}

test('boxes: each session framed, name and model on its top edge, its task, the call it is in and that call’s result', async ($, on) => {
  const { fake, clock } = engine(on)
  conducting(fake)
  fake.files.set(TASKS, JSON.stringify({ tasks: [{ text: 'Rebuild the search index', session: 'indexer' }] }))
  addSession(fake, { pid: 501, sessionId: 'x1', name: 'indexer', status: 'busy', cwd: '/work/index', since: NOW - 120_000 })
  transcript(fake, 'x1', '/work/index', [
    { type: 'user', message: { content: 'go' } },
    { type: 'assistant', message: { model: 'claude-opus-5-5', content: [{ type: 'text', text: 'Reading the builder.' }] } },
    { type: 'assistant', message: { model: 'claude-opus-5-5', content: [{ type: 'tool_use', id: 'u1', name: 'Read', input: { file_path: `${HOME}/work/index/src/builder/indexBuilder.ts` } }] } },
    { type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: 'u1', content: '1\tx' }] }, toolUseResult: { type: 'text', file: { numLines: 88 } } },
  ])
  addSession(fake, { pid: 502, sessionId: 'x2', name: 'shipper', status: 'waiting', waitingFor: 'permission: Bash', cwd: '/work/ship', since: NOW - 4000 })
  transcript(fake, 'x2', '/work/ship', [
    { type: 'assistant', message: { model: 'claude-fable-5-2', content: [{ type: 'tool_use', id: 'u2', name: 'Bash', input: { command: 'make release' } }] } },
  ])
  await start($, clock)
  await bandText($, 'terminal', 150, true)
  await clock.advance(5000)

  for (const width of [44, 96]) {
    const ui = await $.ui.mount({ ...PANE, props: { ...PANE.props, bodyColumns: width }, surface: 'terminal' })
    const box = async (id: string) => (await ui.find({ key: `row-${id}` }))?.text ?? ''
    const indexer = await box('x1')
    expect(indexer).toContain('◐ indexer · 2m')
    expect(indexer).toContain('Opus 5.5')
    expect(indexer).toContain('Rebuild the')
    expect(indexer).toContain('⏺ Read(~/work/')
    expect(indexer).toContain('indexBuilder.ts)')
    expect(indexer).toContain('⎿ Read 88 lines')
    const shipper = await box('x2')
    expect(shipper).toContain('● shipper · prompt')
    expect(shipper).toContain('Fable 5.2')
    expect(shipper).toContain('⏺ Bash(make release)')
    expect(shipper).toContain('no task row · ship')
    // Nothing drawn is wider than the pane: every Text piece of a box row adds up to it.
    for (const id of ['x1', 'x2']) {
      const rows = (await ui.findAll({ type: 'Box' })).filter(b => String(b.props.key ?? '').startsWith(`${id}-`))
      expect(rows.length).toBeGreaterThan(1)
      for (const r of rows) expect([...r.text].length).toBe(width)
    }
    await ui.unmount()
  }
})

test('boxes: a session with the sidebar shut reads no busy or waiting transcript', async ($, on) => {
  const { fake, clock } = engine(on)
  fake.files.set(`${HOME}/.claude/conductor.json`, JSON.stringify({ sessionId: 'cond', name: 'conductor', pid: 98, beat: NOW / 1000 }))
  fake.alive.add(98)
  addSession(fake, { pid: 601, sessionId: 'y1', name: 'busy one', status: 'busy' }, 'Working.')
  addSession(fake, { pid: 602, sessionId: 'y2', name: 'blocked', status: 'waiting', waitingFor: 'permission: Bash' }, 'Asked.')
  await start($, clock)
  await clock.advance(9000)
  expect(fake.reads.filter(path => path.endsWith('.jsonl'))).toEqual([])
  expect(await bandText($)).toContain('blocked (prompt)')
})

test('boxes: a board an older version kept (board-4) reads as empty until the first poll, then draws boxes', async ($, on) => {
  const { fake, clock } = engine(on)
  conducting(fake)
  seedFleet(fake)
  // What the live mod keeps in a session today: a board-4 value, peers with no model or act.
  const old = {
    needs: [{ sessionId: 'w', name: 'stuck', kind: 'prompt', detail: 'blocked', text: 'blocked', since: NOW }],
    conductor: null,
    isConducting: true,
    fleet: { total: 1, busy: [{ sessionId: 'b1', name: 'builder', cwd: '/w', since: NOW, said: 'x', outline: 'x' }], idle: [] },
  }
  let isOld = true
  on('state.set', (_, e, next) => {
    if (e.key === 'board') isOld = false

    return next(e)
  })
  on('state.get', (_, e, next) => (e.key === 'board' && isOld ? { value: { value: { shape: 'board-4', value: old }, version: 1 } } : next(e)))

  const before = await $.ui.mount({ ...PANE, surface: 'terminal' })
  expect((await before.find({ type: 'Text' }))?.text).toBe('Reading the fleet…')
  await before.unmount()

  await start($, clock)
  await bandText($, 'terminal', 145, true)
  await clock.advance(5000)
  const text = await paneText($)
  expect(text).toContain('┌─ ● stuck · prompt')
  expect(text).toContain('◐ builder · 5m')
})

test('boxes: a session whose last text runs past 4,000 characters still needs you when it ends on a mark', async ($, on) => {
  const { fake, clock } = engine(on)
  addSession(fake, { pid: 701, sessionId: 'z1', name: 'long report', status: 'idle' }, `${'A long report line. '.repeat(260)}\n\nRUN IN CONDUCTOR: ship it\nCOMMAND: make ship`)
  addSession(fake, { pid: 702, sessionId: 'z2', name: 'long question', status: 'idle' }, `${'Findings. '.repeat(500)}\n\nQUESTION for the operator:\n1. go\n2. stop`)
  await start($, clock)
  expect(await bandText($)).toBe('2 need you: long report (approve), long question (asks)')
})

test('boxes: the terminal table accepts the whole Fleet tree (drawn), narrow and wide, folded and open', async ($, on) => {
  const { fake, clock } = engine(on)
  conducting(fake)
  seedFleet(fake)
  fake.files.set(TASKS, EXAMPLE)
  await start($, clock)
  await bandText($, 'terminal', 145, true)
  await clock.advance(5000)
  for (const width of [30, 44, 72, 96, 140]) {
    const ui = await $.ui.mount({ ...PANE, props: { ...PANE.props, bodyColumns: width }, surface: 'terminal' })
    // drawn() rejects with the refusal when the surface cannot draw the tree.
    expect((await ui.drawn()).type).toBe('Box')
    expect(await ui.find({ key: 's-b1' })).toBeDefined()
    await ui.press({ key: 's-q' })
    expect((await ui.drawn()).type).toBe('Box')
    expect(await ui.find({ type: 'Text', text: /Boxes not drawn/ })).toBeUndefined()
    await ui.unmount()
  }
})

test('boxes: when the boxes fail, the pane draws the rows it had before, with one line saying why', async ($, on) => {
  engine(on)
  // A board whose busy session carries an act the boxes cannot draw (an
  // argument that is no string) makes the boxes' render throw.
  const broken = {
    needs: [],
    conductor: null,
    isConducting: true,
    fleet: {
      total: 1,
      busy: [{ sessionId: 'b9', name: 'breaker', cwd: '/w', since: NOW - 60_000, said: 'Working on it.', outline: 'Working on it.', model: 'Opus 5.5', act: { kind: 'tool', verb: 'Read', arg: 42, isPath: true, result: '', isError: false } }],
      idle: [],
    },
  }
  on('state.get', (_, e, next) => {
    if (e.key === 'board') return { value: { value: { shape: 'board-7', value: broken }, version: 1 } }
    if (e.key === 'tick') return { value: { value: NOW, version: 1 } }

    return next(e)
  })
  const ui = await $.ui.mount({ ...PANE, surface: 'terminal' })
  expect((await ui.drawn()).type).toBe('Box')
  expect((await ui.find({ type: 'Text', text: /^Boxes not drawn \(failed: / }))?.text).toContain('the rows instead.')
  // The rows as before: the head row with its age, the outline under it.
  const text = (await ui.find({ type: 'Box' }))?.text ?? ''
  expect(text).toContain('breaker · 1m')
  expect(text).toContain('Working on it.')
  expect(text).not.toContain('┌')
  await ui.unmount()
})

// ---- Antigravity (agy) sessions in the Fleet pane: made up, see tests/agy-fixtures.ts ----

const AGY_ID = '11111111-2222-4333-8444-555555555555'
const AGY_ROOT = `${HOME}/.gemini/antigravity-cli`
const AGY_TEXT = 'Done: the made-up parser is staged.\nQUESTION for the operator: run it now?\nRUN IN CONDUCTOR: x\nCOMMAND: echo made-up\nNEEDS YOU IN THIS PANE: y'

// One live agy pane (pid 101, holding AGY_ID's lock, in /work/alpha), a stale
// lock nobody holds, a headless run (pid 102) and a bridge inbox naming it.
function seedAgy(fake: Fake, said = AGY_TEXT, rowAt = NOW - 12 * 60_000) {
  fake.files.set(`${AGY_ROOT}/presence/${AGY_ID}.lock`, '')
  fake.files.set(`${AGY_ROOT}/presence/deadbeef-0000-4000-8000-000000000000.lock`, '')
  const iso = (ms: number) => new Date(ms).toISOString().replace(/\.\d{3}Z$/, 'Z')
  const rows = [
    { step_index: 0, source: 'USER_EXPLICIT', type: 'USER_INPUT', status: 'DONE', created_at: iso(rowAt - 60_000), content: 'made-up prompt' },
    { step_index: 1, source: 'MODEL', type: 'PLANNER_RESPONSE', status: 'DONE', created_at: iso(rowAt - 50_000), tool_calls: [{ name: 'read_file', args: {} }], model: 'gemini-test-model' },
    { step_index: 2, source: 'MODEL', type: 'PLANNER_RESPONSE', status: 'DONE', created_at: iso(rowAt), content: said, model: 'gemini-test-model' },
  ]
  fake.files.set(`${AGY_ROOT}/brain/${AGY_ID}/.system_generated/logs/transcript_full.jsonl`, rows.map(r => JSON.stringify(r)).join('\n') + '\n')
  fake.files.set('/tmp/agy-claude-bridge-501/peers/alpha-inbox.json', JSON.stringify({ name: 'alpha-inbox', conversation_id: AGY_ID, watcher_pid: 301, armed_at: '2027-01-15T07:00:00Z' }))
  fake.agy = {
    ps: '    1     0 launchd\n  101     1 agy\n  102     1 /x/bin/agy\n  301   101 Python\n',
    args: '  101 agy\n  102 /x/bin/agy --output-format json --print=a made-up secret prompt\n',
    lsof: `p101\nfcwd\nn/work/alpha\nf12\nn${AGY_ROOT}/presence/${AGY_ID}.lock\n`,
  }
}

test('agy: no presence folder, no process: the fleet reads as before and draws no agy box', async ($, on) => {
  const { fake, clock } = engine(on)
  await docked($, fake, clock)
  await clock.advance(20_000)
  const text = await paneText($)
  expect(text.includes('◇')).toBe(false)
  expect(text.includes('agy')).toBe(false)
  expect(fake.runs.some(argv => argv[0] === 'lsof' || argv[0] === 'id' || argv[1] === '-axo' || argv[2] === 'pid=,args=')).toBe(false)
})

test('agy: a live session is a dashed box after the Claude Code ones, shown only, never a need', async ($, on) => {
  const { fake, clock } = engine(on)
  const written: string[] = []
  on('state.set', (_, e, next) => {
    written.push(JSON.stringify(e))

    return next(e)
  })
  seedAgy(fake)
  await docked($, fake, clock)
  const ui = await $.ui.mount({ ...PANE, props: { ...PANE.props, bodyColumns: 72 }, surface: 'terminal' })
  expect((await ui.drawn()).type).toBe('Box')
  const text = (await ui.find({ type: 'Box' }))?.text ?? ''
  expect(text).toContain('agy · Antigravity, shown only (1)')
  expect(text).toContain('┌╌ ◇ agy:alpha-inbox · agy ~idle 12m')
  expect(text).toContain('┆ /work/alpha')
  expect(text).toContain('Done: the made-up parser is staged.')
  // After every Claude Code box, and the headless run is not there.
  expect(text.indexOf('◇ agy:')).toBeGreaterThan(text.lastIndexOf('○ resting'))
  expect(text.split('◇ agy:').length).toBe(2)
  // Its text with the marks broken (the Claude Code session above it asks, in its own box).
  const agyPart = text.slice(text.indexOf('agy · Antigravity'))
  for (const m of ['QUESTION for the operator:', 'RUN IN CONDUCTOR:', 'NEEDS YOU IN THIS PANE:']) expect(agyPart.includes(m)).toBe(false)
  await ui.press({ key: `s-agy-${AGY_ID}` })
  const open = (await ui.find({ type: 'Box' }))?.text ?? ''
  expect(open).toContain('[quoted QUESTION for the operator] run it')
  expect((await ui.drawn()).type).toBe('Box')
  // The band and the needs are Claude Code's alone; a headless run's args are never kept.
  await ui.unmount()
  fake.panes.open.delete('fleet')
  const band = (await bandText($, 'terminal', 200)) ?? ''
  expect(band).toContain('needs you: stuck (prompt), draft review (asks)')
  expect(band.includes('agy')).toBe(false)
  expect(written.some(w => w.includes('agy:alpha-inbox'))).toBe(true)
  expect(written.some(w => w.includes('secret'))).toBe(false)
})

test('agy: the terminal table accepts the Fleet tree with agy boxes, narrow and wide, folded and open', async ($, on) => {
  const { fake, clock } = engine(on)
  seedAgy(fake)
  await docked($, fake, clock)
  for (const width of [30, 44, 72, 96, 140]) {
    const ui = await $.ui.mount({ ...PANE, props: { ...PANE.props, bodyColumns: width }, surface: 'terminal' })
    expect((await ui.drawn()).type).toBe('Box')
    expect(await ui.find({ key: `s-agy-${AGY_ID}` })).toBeDefined()
    await ui.press({ key: `s-agy-${AGY_ID}` })
    expect((await ui.drawn()).type).toBe('Box')
    expect(await ui.find({ type: 'Text', text: /Boxes not drawn/ })).toBeUndefined()
    await ui.unmount()
  }
})

test('agy: cheap — ps at most every 8 s, args and lsof once until the pids or the locks change', async ($, on) => {
  const { fake, clock } = engine(on)
  seedAgy(fake)
  await docked($, fake, clock)
  const count = () => ({
    ps: fake.runs.filter(a => a[1] === '-axo').length,
    lsof: fake.runs.filter(a => a[0] === 'lsof').length,
    args: fake.runs.filter(a => a[2] === 'pid=,args=').length,
  })
  const first = count()
  expect(first.lsof).toBe(1)
  for (let i = 0; i < 10; i++) await clock.advance(4000)
  const later = count()
  // 40 s of 4 s polls: ps every other poll, no new lsof.
  expect(later.ps - first.ps).toBeLessThanOrEqual(5)
  expect(later.lsof).toBe(1)
  expect(later.args).toBe(1)
  // A new lock appears: the next ps look reads the processes again.
  fake.files.set(`${AGY_ROOT}/presence/22222222-2222-4222-8222-222222222222.lock`, '')
  await clock.advance(4000)
  expect(count().lsof).toBe(2)
})

test('agy: the status hook makes busy exact; a record from another process is not taken', async ($, on) => {
  const { fake, clock } = engine(on)
  seedAgy(fake)
  fake.files.set(`${HOME}/.claude/fleet-agy/status/${AGY_ID}.json`, JSON.stringify({ v: 1, conversationId: AGY_ID, state: 'busy', at: NOW / 1000 - 60, pid: 101 }))
  await docked($, fake, clock)
  expect(await paneText($)).toContain('◇ agy:alpha-inbox · agy busy 1m')
  fake.files.set(`${HOME}/.claude/fleet-agy/status/${AGY_ID}.json`, JSON.stringify({ v: 1, conversationId: AGY_ID, state: 'busy', at: NOW / 1000 - 60, pid: 999 }))
  await clock.advance(4000)
  expect(await paneText($)).toContain('◇ agy:alpha-inbox · agy ~idle')
})

test('agy: a board an older version kept (board-5) reads as empty until the first poll', async ($, on) => {
  const { fake, clock } = engine(on)
  conducting(fake)
  seedFleet(fake)
  seedAgy(fake)
  let isOld = true
  on('state.set', (_, e, next) => {
    if (e.key === 'board') isOld = false

    return next(e)
  })
  const old = { needs: [], conductor: null, isConducting: true, fleet: { total: 0, busy: [], idle: [] } }
  on('state.get', (_, e, next) => (e.key === 'board' && isOld ? { value: { value: { shape: 'board-5', value: old }, version: 1 } } : next(e)))
  expect(await paneText($)).toBe('Reading the fleet…')
  await start($, clock)
  await bandText($, 'terminal', 145, true)
  await clock.advance(5000)
  expect(await paneText($)).toContain('◇ agy:alpha-inbox')
})

test('agy: when the boxes fail, the rows drawn instead list agy sessions too, marked', async ($, on) => {
  engine(on)
  const broken = {
    needs: [],
    conductor: null,
    isConducting: true,
    fleet: {
      total: 1,
      busy: [{ sessionId: 'b9', name: 'breaker', cwd: '/w', since: NOW - 60_000, said: 'x', outline: 'x', model: '', act: { kind: 'tool', verb: 'Read', arg: 42, isPath: true, result: '', isError: false } }],
      idle: [],
      agy: [{ id: AGY_ID, pid: 101, name: 'agy:alpha', cwd: '/work/alpha', state: 'idle', isExact: false, since: NOW - 60_000, said: 'Made up.', outline: 'Made up.', model: '' }],
    },
  }
  on('state.get', (_, e, next) => {
    if (e.key === 'board') return { value: { value: { shape: 'board-7', value: broken }, version: 1 } }
    if (e.key === 'tick') return { value: { value: NOW, version: 1 } }

    return next(e)
  })
  const ui = await $.ui.mount({ ...PANE, surface: 'terminal' })
  expect((await ui.drawn()).type).toBe('Box')
  const text = (await ui.find({ type: 'Box' }))?.text ?? ''
  expect(text).toContain('Boxes not drawn')
  expect(text).toContain('agy · Antigravity, shown only (1)')
  expect(text).toContain('◇ agy:alpha · agy ~idle 1m')
  await ui.unmount()
})

test('agy: a hung lsof holds back neither the needs, the band nor the Claude Code boxes', async ($, on) => {
  const { fake, clock } = engine(on)
  seedAgy(fake)
  fake.agy.isHung = true
  await docked($, fake, clock)
  for (let i = 0; i < 3; i++) await clock.advance(4000)
  const text = await paneText($)
  expect(text).toContain('┌─ ● stuck · prompt')
  expect(text).toContain('◐ builder')
  expect(text.includes('◇')).toBe(false)
  // One scan at a time: the hung one is not started again on every poll.
  expect(fake.runs.filter(a => a[0] === 'lsof').length).toBe(1)
  fake.panes.open.delete('fleet')
  expect((await bandText($, 'terminal', 200)) ?? '').toContain('needs you: stuck (prompt), draft review (asks)')
})

test('agy: a folder or model name carrying a mark is shown quoted', async ($, on) => {
  const { fake, clock } = engine(on)
  seedAgy(fake)
  fake.agy.lsof = fake.agy.lsof.replace('n/work/alpha', 'n/work/RUN IN CONDUCTOR: x')
  const path = `${AGY_ROOT}/brain/${AGY_ID}/.system_generated/logs/transcript_full.jsonl`
  fake.files.set(path, (fake.files.get(path) ?? '').replaceAll('gemini-test-model', 'QUESTION for the operator: m'))
  await docked($, fake, clock)
  const ui = await $.ui.mount({ ...PANE, props: { ...PANE.props, bodyColumns: 140 }, surface: 'terminal' })
  await ui.press({ key: `s-agy-${AGY_ID}` })
  const text = (await ui.find({ type: 'Box' }))?.text ?? ''
  await ui.unmount()
  const agyPart = text.slice(text.indexOf('agy · Antigravity'))
  expect(agyPart).toContain('[quoted RUN IN CONDUCTOR]')
  expect(agyPart).toContain('[quoted QUESTION for the operator]')
  for (const m of ['QUESTION for the operator:', 'RUN IN CONDUCTOR:']) expect(agyPart.includes(m)).toBe(false)
})

// ---- Routing stands down while the conductor sits in its own dialog ----

test('stand-down: a conductor in its own dialog over 10 min is no longer named to peers', async ($, on) => {
  const { fake, clock } = engine(on)
  addSession(fake, { pid: 31, sessionId: 'a', name: 'deployer', status: 'idle' }, 'QUESTION for the operator: which one?')
  // The conductor's own registry entry: waiting for 5 minutes on its own selector.
  addSession(fake, { pid: 99, sessionId: 'cond', name: 'conductor', status: 'waiting', waitingFor: 'input needed', since: NOW - 300_000 })
  fake.files.set(`${HOME}/.claude/conductor.json`, JSON.stringify({ sessionId: 'cond', name: 'conductor', pid: 99, beat: NOW / 1000 }))
  await start($, clock)
  expect(await bandText($)).toContain('→ answer in conductor')

  // Six minutes on, the beat still fresh: 11 minutes in its dialog, so no "answer in".
  await clock.advance(360_000)
  fake.files.set(`${HOME}/.claude/conductor.json`, JSON.stringify({ sessionId: 'cond', name: 'conductor', pid: 99, beat: (NOW + 360_000) / 1000 }))
  await clock.advance(5000)
  const text = await bandText($)
  expect(text).toContain('deployer (asks)')
  expect(text).not.toContain('answer in')
})

test('stand-down: odd registry data keeps routing on', async ($, on) => {
  const { fake, clock } = engine(on)
  addSession(fake, { pid: 31, sessionId: 'a', name: 'deployer', status: 'idle' }, 'QUESTION for the operator: which one?')
  // Waiting for 3 h, but the entry at that pid is another session (a reused pid).
  addSession(fake, { pid: 99, sessionId: 'not-cond', name: 'other', status: 'waiting', since: NOW - 10_800_000 })
  fake.files.set(`${HOME}/.claude/conductor.json`, JSON.stringify({ sessionId: 'cond', name: 'conductor', pid: 99, beat: NOW / 1000 }))
  await start($, clock)
  expect(await bandText($)).toContain('→ answer in conductor')
})

test('stand-down: the conductor\'s own pane keeps its band while its dialog is open for hours', async ($, on) => {
  const { fake, clock } = engine(on)
  conducting(fake)
  addSession(fake, { pid: 98, sessionId: SELF, name: 'me as conductor', status: 'waiting', waitingFor: 'input needed', since: NOW - 10_800_000 })
  addSession(fake, { pid: 112, sessionId: 'q', name: 'draft review', status: 'idle', since: NOW - 40_000 }, 'QUESTION for the operator: which one?')
  await start($, clock)
  const text = await bandText($)
  expect(text).toContain('needs you: draft review (asks)')
  expect(text).not.toContain('answer in')
})

// ---- Headless runs (claude -p, the SDK, bridge relays) apart ----

// Made up: agy 101's bridge server 301 (seedAgy) has a relay 302; a shell 500 has a claude -p run 303.
function seedHeadless(fake: Fake) {
  fake.agy.ps += '  302   301 claude\n  500     1 -zsh\n  303   500 claude\n'
  addSession(fake, { pid: 302, sessionId: 'h1', name: 'relay-x', status: 'idle', entrypoint: 'sdk-cli', startedAt: NOW - 3 * 3_600_000 }, 'Made-up relay text.')
  addSession(fake, { pid: 303, sessionId: 'h2', name: 'job-run', status: 'busy', entrypoint: 'sdk-cli', startedAt: NOW - 60_000 }, 'Made-up run text.')
}

test('headless: a relay and a claude -p run leave the boxes and the count for one dim line each', async ($, on) => {
  const { fake, clock } = engine(on)
  seedAgy(fake)
  await docked($, fake, clock)
  fake.panes.open.delete('fleet')
  const bandBefore = (await bandText($, 'terminal', 200)) ?? ''
  seedHeadless(fake)
  // The first poll lists them; the agy scan after it links the relay; the next poll draws the link.
  for (let i = 0; i < 4; i++) await clock.advance(4000)
  const ui = await $.ui.mount({ ...PANE, props: { ...PANE.props, bodyColumns: 96 }, surface: 'terminal' })
  const text = (await ui.find({ type: 'Box' }))?.text ?? ''
  await ui.unmount()
  expect(text).toContain('bridge: relay-x → agy:alpha-inbox, up 3h')
  expect(text).toContain('1 headless run: job-run')
  for (const box of ['○ relay-x', '◐ job-run', '● relay-x', '● job-run']) expect(text.includes(box)).toBe(false)
  // After the agy section, and the work sessions all still there.
  expect(text.indexOf('bridge: relay-x')).toBeGreaterThan(text.indexOf('◇ agy:'))
  for (const name of ['stuck', 'draft review', 'builder', 'scanner', 'resting']) expect(text).toContain(name)
  // The band's count and needs are what they were without them.
  fake.panes.open.delete('fleet')
  expect((await bandText($, 'terminal', 200)) ?? '').toBe(bandBefore)
})

test('headless: one that needs the operator is still a need, in the band and the boxes', async ($, on) => {
  const { fake, clock } = engine(on)
  addSession(fake, { pid: 304, sessionId: 'h3', name: 'ask-run', status: 'idle', entrypoint: 'sdk-ts' }, 'QUESTION for the operator: made-up?')
  addSession(fake, { pid: 305, sessionId: 'h4', name: 'held-run', status: 'waiting', waitingFor: 'permission: Bash', entrypoint: 'sdk-py' })
  await docked($, fake, clock)
  const text = await paneText($)
  expect(text).toContain('ask-run')
  expect(text).toContain('held-run')
  expect(text.includes('headless run')).toBe(false)
  fake.panes.open.delete('fleet')
  const band = (await bandText($, 'terminal', 200)) ?? ''
  expect(band).toContain('ask-run (asks)')
  expect(band).toContain('held-run')
})

test('headless: with none, and with no entrypoint at all, the pane draws as before', async ($, on) => {
  const { fake, clock } = engine(on)
  await docked($, fake, clock)
  const text = await paneText($)
  expect(text.includes('headless')).toBe(false)
  expect(text.includes('bridge:')).toBe(false)
  expect(text).toContain('resting')
})

test('headless: with no agy here a relay is counted with the runs, unlinked, and no ps runs', async ($, on) => {
  const { fake, clock } = engine(on)
  addSession(fake, { pid: 302, sessionId: 'h1', name: 'relay-x', status: 'idle', entrypoint: 'sdk-cli', startedAt: NOW - 3_600_000 })
  await docked($, fake, clock)
  await clock.advance(8000)
  const text = await paneText($)
  expect(text).toContain('1 headless run: relay-x')
  expect(text.includes('bridge:')).toBe(false)
  expect(fake.runs.some(argv => argv[1] === '-axo')).toBe(false)
})

test('headless: a board an older version kept (board-6) reads as empty until the first poll', async ($, on) => {
  const { fake, clock } = engine(on)
  conducting(fake)
  seedFleet(fake)
  seedAgy(fake)
  seedHeadless(fake)
  let isOld = true
  on('state.set', (_, e, next) => {
    if (e.key === 'board') isOld = false

    return next(e)
  })
  const old = { needs: [], conductor: null, isConducting: true, fleet: { total: 0, busy: [], idle: [], agy: [] } }
  on('state.get', (_, e, next) => (e.key === 'board' && isOld ? { value: { value: { shape: 'board-6', value: old }, version: 1 } } : next(e)))
  expect(await paneText($)).toBe('Reading the fleet…')
  await start($, clock)
  await bandText($, 'terminal', 145, true)
  for (let i = 0; i < 3; i++) await clock.advance(4000)
  expect(await paneText($)).toContain('bridge: relay-x → agy:alpha-inbox')
})

test('headless: when the boxes fail, the rows drawn instead carry the line too', async ($, on) => {
  engine(on)
  const broken = {
    needs: [],
    conductor: null,
    isConducting: true,
    fleet: {
      total: 1,
      busy: [{ sessionId: 'b9', name: 'breaker', cwd: '/w', since: NOW - 60_000, said: 'x', outline: 'x', model: '', act: { kind: 'tool', verb: 'Read', arg: 42, isPath: true, result: '', isError: false } }],
      idle: [],
      headless: [{ sessionId: 'h1', name: 'relay-x', pid: 302, since: NOW - 3_600_000, relayOf: 'agy:alpha' }],
    },
  }
  on('state.get', (_, e, next) => {
    if (e.key === 'board') return { value: { value: { shape: 'board-7', value: broken }, version: 1 } }
    if (e.key === 'tick') return { value: { value: NOW, version: 1 } }

    return next(e)
  })
  const ui = await $.ui.mount({ ...PANE, surface: 'terminal' })
  const text = (await ui.find({ type: 'Box' }))?.text ?? ''
  await ui.unmount()
  expect(text).toContain('Boxes not drawn')
  expect(text).toContain('bridge: relay-x → agy:alpha, up 1h00m')
})

const ECHO = 'Made-up echo of a peer.\nQUESTION for the operator: someone else\'s?'

test('headless: a relay\'s marked text is its peers\' words, never its own ask, in the pane and the band', async ($, on) => {
  const { fake, clock } = engine(on)
  seedAgy(fake)
  fake.agy.ps += '  302   301 claude\n'
  addSession(fake, { pid: 302, sessionId: 'h1', name: 'relay-x', status: 'idle', entrypoint: 'sdk-cli', startedAt: NOW - 3_600_000 }, ECHO)
  await docked($, fake, clock)
  for (let i = 0; i < 3; i++) await clock.advance(4000)
  const text = await paneText($)
  expect(text).toContain('bridge: relay-x → agy:alpha-inbox')
  expect(text.includes('● relay-x')).toBe(false)
  fake.panes.open.delete('fleet')
  const band = (await bandText($, 'terminal', 200)) ?? ''
  expect(band).toContain('needs you: stuck (prompt), draft review (asks)')
  expect(band.includes('relay-x')).toBe(false)
})

test('headless: in a peer\'s band too (no agy scan there), one ps look settles it, once', async ($, on) => {
  const { fake, clock } = engine(on)
  fake.agy.ps = '    1     0 launchd\n  101     1 agy\n  301   101 /x/Python\n  302   301 claude\n'
  addSession(fake, { pid: 31, sessionId: 'a', name: 'deployer', status: 'idle' }, 'QUESTION for the operator: which one?')
  addSession(fake, { pid: 302, sessionId: 'h1', name: 'relay-x', status: 'idle', entrypoint: 'sdk-cli' }, ECHO)
  addSession(fake, { pid: 99, sessionId: 'cond', name: 'conductor', status: 'busy' })
  fake.files.set(`${HOME}/.claude/conductor.json`, JSON.stringify({ sessionId: 'cond', name: 'conductor', pid: 99, beat: NOW / 1000 }))
  await start($, clock)
  for (let i = 0; i < 3; i++) await clock.advance(4000)
  const band = (await bandText($)) ?? ''
  expect(band).toContain('deployer (asks)')
  expect(band.includes('relay-x')).toBe(false)
  expect(fake.runs.filter(a => a[1] === '-axo').length).toBe(1)
})

test('headless: a marked run that is no relay, or with no ps to tell, is a need as any session', async ($, on) => {
  const { fake, clock } = engine(on)
  // 302 under a shell: no agy above it. 303: ps lists nothing for it.
  fake.agy.ps = '    1     0 launchd\n  500     1 -zsh\n  302   500 claude\n'
  addSession(fake, { pid: 302, sessionId: 'h1', name: 'run-a', status: 'idle', entrypoint: 'sdk-cli' }, ECHO)
  addSession(fake, { pid: 303, sessionId: 'h2', name: 'run-b', status: 'idle', entrypoint: 'sdk-py' }, ECHO)
  conducting(fake)
  await start($, clock)
  const band = (await bandText($, 'terminal', 200)) ?? ''
  expect(band).toContain('run-a (asks)')
  expect(band).toContain('run-b (asks)')
})

test('headless: the band\'s fleet count is the work sessions alone', async ($, on) => {
  const { fake, clock } = engine(on)
  conducting(fake)
  addSession(fake, { pid: 205, sessionId: 'i1', name: 'resting', status: 'idle', entrypoint: 'cli' }, 'All done.')
  addSession(fake, { pid: 206, sessionId: 'i2', name: 'older', status: 'busy' }, 'Working.')
  addSession(fake, { pid: 302, sessionId: 'h1', name: 'relay-x', status: 'idle', entrypoint: 'sdk-cli' }, 'Made-up.')
  addSession(fake, { pid: 303, sessionId: 'h2', name: 'job-run', status: 'busy', entrypoint: 'sdk-cli' }, 'Made-up.')
  await start($, clock)
  expect(await bandText($)).toBe('fleet 2 · busy: older · idle 1 · needs you: none')
})

// ---- A session running a background command is working ----

test('shell: a session whose background command still runs is a busy box, not an idle one', async ($, on) => {
  const { fake, clock } = engine(on)
  await docked($, fake, clock)
  addSession(fake, { pid: 210, sessionId: 's1', name: 'downloader', status: 'shell', since: NOW - 600_000 }, 'Started the download in the background.')
  addSession(fake, { pid: 211, sessionId: 's2', name: 'asker', status: 'shell', since: NOW - 30_000 }, 'Download running.\nQUESTION for the operator: keep both files?')
  addSession(fake, { pid: 212, sessionId: 's3', name: 'run-x', status: 'shell', entrypoint: 'sdk-cli' }, 'Made-up.')
  await clock.advance(4000)
  const text = await paneText($)
  expect(text).toContain('◐ downloader')
  expect(text.includes('○ downloader')).toBe(false)
  // An ask in its text is still a need; a headless one is still on the headless line.
  expect(text).toContain('● asker')
  expect(text).toContain('1 headless run: run-x')
  fake.panes.open.delete('fleet')
  const band = (await bandText($, 'terminal', 200)) ?? ''
  expect(band).toContain('asker (asks)')
})

// ---- A box's name brings its session's iTerm tab to the front ----

const osaRuns = (fake: Fake) => fake.runs.filter(a => a[0] === 'osascript')

test('open: a click on a box\'s name finds its tty and selects that iTerm session; the edge still unfolds', async ($, on) => {
  const { fake, clock } = engine(on)
  await docked($, fake, clock)
  fake.ttys.set(205, 'ttys042')
  const ui = await $.ui.mount({ ...PANE, props: { ...PANE.props, bodyColumns: 96 }, surface: 'terminal' })
  // The edge reads as one line, as before.
  const folded = (await ui.find({ type: 'Box' }))?.text ?? ''
  expect(folded).toContain('┌─ ○ resting · 2h00m')
  await ui.press({ key: 'o-i1' })
  await clock.settle()
  expect(fake.runs).toContainEqual(['ps', '-o', 'tty=', '-p', '205'])
  const osa = osaRuns(fake)
  expect(osa.length).toBe(1)
  // The tty is the script's argument, never its text; nothing is launched when iTerm is off.
  expect(osa[0]?.at(-1)).toBe('/dev/ttys042')
  const script = (osa[0] ?? []).filter((_, i, a) => a[i - 1] === '-e').join('\n')
  expect(script).toContain('if application "iTerm" is not running then return "no iTerm"')
  expect(script).toContain('if tty of s is want then')
  expect(script.includes('ttys042')).toBe(false)
  expect(fake.toasts).toEqual([])
  // The name did not unfold the box; the rest of the edge does.
  expect((await ui.find({ type: 'Box' }))?.text ?? '').toBe(folded)
  // The rest of the edge, either side of the name, unfolds and folds (builder's text shows).
  expect(folded.includes('Running the migration.')).toBe(false)
  await ui.press({ key: 's-b1' })
  expect((await ui.find({ type: 'Box' }))?.text ?? '').toContain('Running the migration.')
  await ui.press({ key: 'e-b1' })
  expect((await ui.find({ type: 'Box' }))?.text ?? '').toBe(folded)
  expect(osaRuns(fake).length).toBe(1)
  await ui.unmount()
})

test('open: no terminal, no iTerm tab, iTerm off: a toast says which, and nothing else runs', async ($, on) => {
  const { fake, clock } = engine(on)
  await docked($, fake, clock)
  const ui = await $.ui.mount({ ...PANE, props: { ...PANE.props, bodyColumns: 96 }, surface: 'terminal' })
  await ui.press({ key: 'o-i1' })
  await clock.settle()
  expect(osaRuns(fake).length).toBe(0)
  expect(fake.toasts.at(-1)).toBe('resting: no terminal to open (a headless run, or gone)')
  fake.ttys.set(205, 'ttys042')
  fake.osa = 'not found'
  await ui.press({ key: 'o-i1' })
  await clock.settle()
  expect(fake.toasts.at(-1)).toBe('resting: its terminal is not an iTerm tab')
  fake.osa = 'no iTerm'
  await ui.press({ key: 'o-i1' })
  await clock.settle()
  expect(fake.toasts.at(-1)).toBe('resting: iTerm is not running')
  await ui.unmount()
})

test('open: a need, a busy box and an agy pane each open their own process\'s tab', async ($, on) => {
  const { fake, clock } = engine(on)
  seedAgy(fake)
  await docked($, fake, clock)
  fake.ttys.set(202, 'ttys001')
  fake.ttys.set(203, 'ttys002')
  fake.ttys.set(101, 'ttys003')
  const ui = await $.ui.mount({ ...PANE, props: { ...PANE.props, bodyColumns: 96 }, surface: 'terminal' })
  for (const key of ['o-w', 'o-b1', `o-agy-${AGY_ID}`]) await ui.press({ key })
  await clock.settle()
  expect(osaRuns(fake).map(a => a.at(-1))).toEqual(['/dev/ttys001', '/dev/ttys002', '/dev/ttys003'])
  expect(fake.toasts).toEqual([])
  await ui.unmount()
})

test('open: the split edge is accepted narrow and wide, folded and open', async ($, on) => {
  const { fake, clock } = engine(on)
  seedAgy(fake)
  await docked($, fake, clock)
  for (const [width, surface] of [[12, 'terminal'], [30, 'terminal'], [44, 'terminal'], [72, 'terminal'], [140, 'terminal'], [72, 'desktop']] as const) {
    const ui = await $.ui.mount({ ...PANE, props: { ...PANE.props, bodyColumns: width }, surface })
    expect((await ui.drawn()).type).toBe('Box')
    expect(await ui.find({ type: 'Text', text: /Boxes not drawn/ })).toBeUndefined()
    await ui.press({ key: 's-b1' })
    expect((await ui.drawn()).type).toBe('Box')
    expect(await ui.find({ type: 'Text', text: /Boxes not drawn/ })).toBeUndefined()
    await ui.unmount()
  }
})
