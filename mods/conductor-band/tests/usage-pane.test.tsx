import { expect, mock, test } from 'claude-code/testing'
import type { Engine } from 'claude-code/testing'
import type { On } from 'claude-code'

// The usage section through the mod's own hooks, on a made-up home whose
// files are held as bytes, so ranged reads and byte offsets behave as on disk.
const HOME = '/tmp/usage-pane-test'
const NOW = Date.parse('2027-01-15T08:00:00Z')
const SELF = 'self-0000'
const SLUG = '-work-alpha'
const PROJECTS = `${HOME}/.claude/projects/${SLUG}`

const enc = new TextEncoder()
const B64 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/'

function base64(bytes: Uint8Array) {
  let out = ''
  for (let i = 0; i < bytes.length; i += 3) {
    const [a = 0, b = 0, c = 0] = [bytes[i], bytes[i + 1], bytes[i + 2]]
    out += B64[a >> 2]! + B64[((a & 3) << 4) | (b >> 4)]!
    out += i + 1 < bytes.length ? B64[((b & 15) << 2) | (c >> 6)]! : '='
    out += i + 2 < bytes.length ? B64[c & 63]! : '='
  }

  return out
}

type Fake = {
  files: Map<string, Uint8Array>
  mtimes: Map<string, number>
  reads: { path: string; offset: number }[]
  lists: string[]
  storeReads: number
  limits: { kind: string; percentUsed: number; resetsAt?: string }[]
  panes: Map<string, boolean>
  kept: Map<string, string>
  opens: string[]
}

function blankFake(): Fake {
  return { files: new Map(), mtimes: new Map(), reads: [], lists: [], storeReads: 0, limits: [], panes: new Map(), kept: new Map(), opens: [] }
}

function engine(on: On, store: Record<string, unknown> = {}) {
  const fake = blankFake()
  const clock = mock.clock(on, { now: NOW })
  mock.env(on, { HOME })
  // The plugin's store, in memory, counting reads.
  const kept = fake.kept
  for (const [k, v] of Object.entries(store)) kept.set(k, JSON.stringify(v))
  on('store.get', (_, e) => {
    fake.storeReads += 1
    const v = kept.get(e.key)

    return { value: v === undefined ? undefined : JSON.parse(v) }
  })
  on('store.set', (_, e) => {
    kept.set(e.key, JSON.stringify(e.value))

    return { value: undefined }
  })
  on('store.keys', () => ({ value: [...kept.keys()] }))
  on('session.id', () => ({ value: SELF }))
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  on('session.usage', () => ({ value: { startedAt: NOW - 3_600_000, context: {}, rateLimits: fake.limits } as never }))
  on('ui.open', (_, e) => {
    fake.panes.set(e.id, true)
    fake.opens.push(e.id)

    return { value: { isPlaced: true as const } }
  })
  on('ui.close', (_, e) => {
    fake.panes.delete(e.id)

    return { value: undefined }
  })
  on('ui.panes', () => ({ value: [...fake.panes.keys()].map(id => ({ id, title: id, isShown: true, isFocused: false, isPlaced: true })) }))
  on('command.register', () => ({ value: { command: 'fleet' } }))
  on('fs.read', (_, e) => {
    const bytes = fake.files.get(e.path)
    if (!bytes) return { deny: `ENOENT ${e.path}` }
    const offset = e.offset ?? 0
    fake.reads.push({ path: e.path, offset })
    const slice = bytes.slice(offset, e.length === undefined ? undefined : offset + e.length)

    return { value: e.as === 'bytes' ? { base64: base64(slice) } : new TextDecoder().decode(slice) } as never
  })
  on('fs.exists', (_, e) => ({ value: fake.files.has(e.path) }))
  on('fs.stat', (_, e) => {
    const bytes = fake.files.get(e.path)
    if (!bytes) return { deny: `ENOENT ${e.path}` }

    return { value: { kind: 'file', size: bytes.length, mtimeMs: fake.mtimes.get(e.path) ?? NOW, isLink: false } }
  })
  on('fs.list', (_, e) => {
    fake.lists.push(e.path)
    const dir = `${e.path}/`
    const seen = new Map<string, { kind: 'file' | 'dir'; size: number; mtimeMs: number }>()
    for (const [path, bytes] of fake.files) {
      if (!path.startsWith(dir)) continue
      const [name = '', ...rest] = path.slice(dir.length).split('/')
      const isDir = rest.length > 0
      seen.set(name, { kind: isDir ? 'dir' : 'file', size: isDir ? 0 : bytes.length, mtimeMs: isDir ? 0 : (fake.mtimes.get(path) ?? NOW) })
    }

    return { value: [...seen].map(([name, s]) => ({ name, ...s, isLink: false })) }
  })
  const ran = (exitCode: number, stdout: string) => ({ value: { exitCode, stdout, stderr: '', isStdoutTruncated: false, isStderrTruncated: false } })
  on('process.run', (_, e) => {
    const [cmd, ...args] = e.argv
    if (cmd === 'ps') return ran(0, (args.at(-1) ?? '').split(',').map(p => `  ${p}\n`).join(''))
    if (cmd === 'date') return ran(0, '+0800\n')
    if (cmd === 'tail') {
      const bytes = fake.files.get(args.at(-1) ?? '') ?? new Uint8Array()

      return ran(0, new TextDecoder().decode(bytes.slice(-Number(args[1]))))
    }

    return ran(127, '')
  })
  on('ui.render', ($, e) => {
    const { Text } = $.ui.resolve(e)

    return <Text>engine</Text>
  })

  return { fake, clock }
}

function write(fake: Fake, path: string, text: string, mtime = NOW) {
  fake.files.set(path, enc.encode(text))
  fake.mtimes.set(path, mtime)
}

function append(fake: Fake, path: string, text: string, mtime: number) {
  const old = fake.files.get(path) ?? new Uint8Array()
  const add = enc.encode(text)
  const both = new Uint8Array(old.length + add.length)
  both.set(old)
  both.set(add, old.length)
  fake.files.set(path, both)
  fake.mtimes.set(path, mtime)
}

const iso = (ms: number) => new Date(ms).toISOString()

function reply(id: string, at: number, usage: Record<string, number>, model = 'claude-opus-5-5', text = 'ok', stop: string | null = null) {
  const u = { input_tokens: 0, cache_creation_input_tokens: 0, cache_read_input_tokens: 0, output_tokens: 0, ...usage }

  return JSON.stringify({
    type: 'assistant',
    timestamp: iso(at),
    requestId: `req_${id}`,
    sessionId: SELF,
    cwd: '/work/alpha',
    message: { id: `msg_${id}`, model, stop_reason: stop, content: [{ type: 'text', text }], usage: u },
  })
}

const prompt = (at: number) => JSON.stringify({ type: 'user', timestamp: iso(at), message: { role: 'user', content: 'go on — продолжай' } })

// The conductor (this session) is busy on a turn begun 3:04 before the poll
// that reads it; 30 days hold $3,600 of Opus, a subagent's $2, and Codex's $4.
function seed(fake: Fake) {
  write(fake, `${HOME}/.claude/conductor.json`, JSON.stringify({ sessionId: SELF, name: 'me as conductor', pid: 98, beat: NOW / 1000 }))
  write(fake, `${HOME}/.claude/sessions/98.json`, JSON.stringify({ pid: 98, sessionId: SELF, name: 'usage-builder', cwd: '/work/alpha', status: 'busy', statusUpdatedAt: NOW - 60_000 }))
  write(
    fake,
    `${HOME}/.claude.json`,
    JSON.stringify({ oauthAccount: { emailAddress: 'someone@example.com', displayName: 'Someone', organizationType: 'claude_max', organizationRateLimitTier: 'default_claude_max_20x' } }),
  )
  const t0 = NOW + 4000 - 184_000
  write(
    fake,
    `${PROJECTS}/${SELF}.jsonl`,
    [
      reply('big', NOW - 3 * 86_400_000, { output_tokens: 180_000_000 }, 'claude-opus-5-5', 'ok', 'end_turn'),
      prompt(t0),
      reply('turn', t0 + 5000, { output_tokens: 13_000, cache_read_input_tokens: 100_000 }, 'claude-opus-5-5', 'Готово ✓'),
    ].join('\n') + '\n',
  )
  write(fake, `${PROJECTS}/${SELF}/subagents/agent-1.jsonl`, reply('sub', t0 + 7000, { input_tokens: 1_000_000 }, 'claude-sonnet-5-5') + '\n')
  write(
    fake,
    `${HOME}/.codex/sessions/2027/01/14/rollout-1.jsonl`,
    [
      JSON.stringify({ timestamp: iso(NOW - 86_400_000), type: 'turn_context', payload: { model: 'gpt-6-astra', cwd: '/work/gamma' } }),
      JSON.stringify({
        timestamp: iso(NOW - 86_400_000 + 1000),
        type: 'event_msg',
        payload: {
          type: 'token_count',
          info: { total_token_usage: { total_tokens: 80_000 }, last_token_usage: { input_tokens: 0, output_tokens: 80_000 } },
          rate_limits: {
            limit_id: 'codex',
            plan_type: 'plus',
            primary: { used_percent: 11, window_minutes: 300, resets_at: (NOW - 80_000_000) / 1000 },
            secondary: { used_percent: 22, window_minutes: 10080, resets_at: (NOW + 2 * 3_600_000 + 39 * 60_000) / 1000 },
          },
        },
      }),
    ].join('\n') + '\n',
  )
  fake.limits = [
    { kind: 'five_hour', percentUsed: 12, resetsAt: iso(NOW + 3 * 3_600_000) },
    { kind: 'seven_day', percentUsed: 36, resetsAt: iso(NOW + 32 * 3_600_000) },
  ]
}

const USAGE = {
  plugin: 'conductor-band',
  component: 'Pane',
  requestId: 'usage',
  props: { title: 'Usage', isFocused: false, bodyColumns: 44, placement: 'dock', scroll: { offset: 0, bodyRows: 80 }, view: {} },
} as const

const FLEET = { ...USAGE, requestId: 'fleet', props: { ...USAGE.props, title: 'Fleet' } } as const

async function paneText($: Engine, columns = 44, pane: typeof USAGE | typeof FLEET = USAGE) {
  const ui = await $.ui.mount({ ...pane, props: { ...pane.props, bodyColumns: columns }, surface: 'terminal' })
  const rows = (await ui.findAll({ type: 'Text' })).map(t => t.text)
  await ui.unmount()

  return rows.join('\n')
}

// The conductor's fullscreen band tells the mod it may dock; the next poll docks the sidebar.
async function startConducting($: Engine, clock: { settle: () => Promise<void>; advance: (ms: number) => Promise<void> }) {
  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })
  await clock.settle()
  const band = await $.ui.mount({
    plugin: 'conductor-band',
    component: 'AbovePrompt',
    requestId: 'above-prompt',
    props: { hasSurvey: false, isCollapsed: false, isWorking: false, maxRows: 10, bodyColumns: 145, scroll: { offset: 0, bodyRows: 10 }, view: {} },
    surface: 'terminal',
    viewport: { columns: 150, rows: 40, isFullscreen: true },
  })
  await band.unmount()
  await clock.advance(4000)
  await clock.settle()
}

test('usage: the conductor\'s sidebar shows each of Vorssaint\'s figures from its logs, and never the account', async ($, on) => {
  const { fake, clock } = engine(on)
  seed(fake)
  await startConducting($, clock)

  const text = await paneText($)
  for (const want of [
    'Claude Ultra',
    '64% left · ↻ 1d 8h',
    '88% left · ↻ 3h 0m',
    'Codex Plus',
    'read 24h ago',
    '78% left · ↻ 2h 39m',
    '5h · renewed since this reading',
    '$3,606 · 30d',
    '18× Claude Ultra · 0.2× Codex Plus',
    'usage-builder',
    '3:04',
    'Opus 5.5 · 13K written · $2.28',
    'Dec 17',
    'Jan 15',
    'alpha',
    'gamma',
  ]) {
    expect(text).toContain(want)
  }
  expect(text).toMatch(/ {2}Opus 5\.5 +\$3,600/)
  expect(fake.storeReads).toBeGreaterThan(0)
  expect(text).not.toContain('someone@example.com')
  expect(text).not.toContain('Someone')
  // Its own pane, opened before the sidebar so the sidebar is the tab in front;
  // the sidebar draws what it drew before.
  expect(fake.opens).toEqual(['usage', 'fleet'])
  const fleet = await paneText($, 44, FLEET)
  expect(fleet).toContain('open tasks: none')
  expect(fleet).not.toContain('Claude Ultra')
  expect(fleet).not.toContain('API value')
  // Every row fits a narrow sidebar.
  for (const row of (await paneText($, 24)).split('\n').filter(r => r.length > 0)) {
    expect(row.length <= 24).toBe(true)
  }
})

test('usage: logs are read by byte range, only what grew, and what was read is kept in the store', async ($, on) => {
  const { fake, clock } = engine(on)
  seed(fake)
  await startConducting($, clock)
  const main = `${PROJECTS}/${SELF}.jsonl`
  const size = fake.files.get(main)?.length ?? 0
  fake.reads.length = 0

  // Nothing grew: nothing is read on later passes.
  await clock.advance(20_000)
  await clock.settle()
  expect(fake.reads.filter(r => r.path.endsWith('.jsonl') && r.path !== main)).toEqual([])
  expect(fake.reads.filter(r => r.path === main && r.offset > 0)).toEqual([])

  // A reply appended: read from where the last read ended, and counted.
  append(fake, main, `${reply('more', NOW + 20_000, { output_tokens: 1_000_000 })}\n`, NOW + 21_000)
  await clock.advance(16_000)
  await clock.settle()
  expect(fake.reads.some(r => r.path === main && r.offset === size)).toBe(true)
  expect(await paneText($)).toContain('$3,626 · 30d')

  // A minute on, the scan is in the store for the next session.
  await clock.advance(64_000)
  await clock.settle()
  const saved = JSON.parse(fake.kept.get('usage-scan') ?? 'null') as { v: number; files: Record<string, { offset: number }> }
  expect(saved.v).toBe(2)
  expect(saved.files[main]?.offset).toBe(fake.files.get(main)?.length)
})

test('usage: a session starting with a saved scan reads only what grew since', async ($, on) => {
  const first = blankFake()
  seed(first)
  const main = `${PROJECTS}/${SELF}.jsonl`
  const size = first.files.get(main)?.length ?? 0
  const hour = String(Math.floor((NOW - 3 * 86_400_000) / 3_600_000))
  const saved = {
    v: 2,
    files: {
      [main]: {
        provider: 'claude', offset: size, size, mtime: NOW, isSkipping: false,
        hours: { [hour]: { 'claude-opus-5-5\talpha': [3600, 180_000_000, 180_000_000, 1, 0] } },
        tail: [], keys: [], recent: [], model: 'claude-opus-5-5', promptAt: 0, isTurnOpen: false, project: '', lastTotal: 0, tier: 'standard', limits: null,
      },
    },
  }
  const { fake, clock } = engine(on, { 'usage-scan': saved })
  seed(fake)
  await startConducting($, clock)
  expect(fake.reads.filter(r => r.path === main)).toEqual([])
  expect(await paneText($)).toMatch(/ {2}Opus 5\.5 +\$3,600/)
})

test('usage: a line longer than a piece (an image in a tool result) is stepped over, the replies around it counted', async ($, on) => {
  const { fake, clock } = engine(on)
  seed(fake)
  const main = `${PROJECTS}/${SELF}.jsonl`
  const huge = JSON.stringify({ type: 'user', timestamp: iso(NOW - 1000), message: { content: [{ type: 'tool_result', content: 'é'.repeat(1_600_000) }] } })
  append(fake, main, `${huge}\n${reply('after', NOW - 500, { output_tokens: 1_000_000 })}\n`, NOW)
  await startConducting($, clock)
  for (let i = 0; i < 4; i++) {
    await clock.advance(4000)
    await clock.settle()
  }
  expect(await paneText($)).toContain('$3,626 · 30d')
})

test('usage: a forked session\'s copy of earlier replies is not counted twice', async ($, on) => {
  const { fake, clock } = engine(on)
  seed(fake)
  write(fake, `${PROJECTS}/fork-1.jsonl`, `${reply('big', NOW - 3 * 86_400_000, { output_tokens: 180_000_000 })}\n`, NOW - 1000)
  await startConducting($, clock)
  expect(await paneText($)).toContain('$3,606 · 30d')
})

test('usage: Codex folders are named by the local date, a day ahead of UTC included', async ($, on) => {
  const { fake, clock } = engine(on)
  seed(fake)
  // 01:00 local on 01-16 is still 01-15 in UTC.
  const at = Date.parse('2027-01-15T17:00:00Z')
  write(
    fake,
    `${HOME}/.codex/sessions/2027/01/16/rollout-2.jsonl`,
    [
      JSON.stringify({ timestamp: iso(NOW - 1000), type: 'turn_context', payload: { model: 'gpt-6-astra', cwd: '/work/gamma' } }),
      JSON.stringify({ timestamp: iso(NOW - 500), type: 'event_msg', payload: { type: 'token_count', info: { total_token_usage: { total_tokens: 40_000 }, last_token_usage: { output_tokens: 40_000 } } } }),
    ].join('\n') + '\n',
    at,
  )
  await startConducting($, clock)
  expect(await paneText($)).toContain('$3,608 · 30d')
})

test('usage: a subagent log that appears while its parent is quiet joins the turn', async ($, on) => {
  const { fake, clock } = engine(on)
  seed(fake)
  await startConducting($, clock)
  expect(await paneText($)).toContain('Opus 5.5 · 13K written · $2.28')
  write(fake, `${PROJECTS}/${SELF}/subagents/agent-2.jsonl`, `${reply('sub2', NOW + 10_000, { input_tokens: 1_000_000 }, 'claude-sonnet-5-5')}\n`, NOW + 11_000)
  for (let i = 0; i < 9; i++) {
    await clock.advance(4000)
    await clock.settle()
  }
  expect(await paneText($)).toContain('Opus 5.5 · 13K written · $4.28')
})

test('usage: a large new log read over several passes shows "reading logs" again, never a partial total', async ($, on) => {
  const { fake, clock } = engine(on)
  seed(fake)
  await startConducting($, clock)
  expect(await paneText($)).toContain('$3,606 · 30d')
  // About 60 MB of replies: more than one pass reads.
  const line = reply('pad', NOW - 86_400_000, { output_tokens: 1 }, 'claude-opus-5-5', 'x'.repeat(3000))
  const many = Array.from({ length: 20_000 }, (_, i) => line.replace('msg_pad', `msg_pad${i}`)).join('\n') + '\n'
  write(fake, `${PROJECTS}/resumed-1.jsonl`, many, NOW + 20_000)
  let sawReading = false
  for (let i = 0; i < 12; i++) {
    await clock.advance(4000)
    await clock.settle()
    const text = await paneText($)
    if (text.includes('reading logs')) {
      sawReading = true
      expect(text).not.toContain('API value')
    }
  }
  expect(sawReading).toBe(true)
  expect(await paneText($)).toContain('API value')
})

test('usage: /fleet-usage toggles the pane; closed by hand in the conductor it stays shut; stepping down closes it', async ($, on) => {
  const { fake, clock } = engine(on)
  seed(fake)
  await startConducting($, clock)
  expect(fake.panes.has('usage')).toBe(true)
  expect(await $.command.run({ command: 'fleet-usage' } as never)).toMatchObject({ text: 'Usage pane closed.' })
  expect(fake.panes.has('usage')).toBe(false)
  for (let i = 0; i < 3; i++) await clock.advance(4000)
  expect(fake.panes.has('usage')).toBe(false)
  expect(fake.panes.has('fleet')).toBe(true)
  expect(await $.command.run({ command: 'fleet-usage' } as never)).toMatchObject({ text: 'Usage pane opened.' })
  expect(fake.panes.has('usage')).toBe(true)
  // Not the conductor any more: a pane opened by hand stays.
  write(fake, `${HOME}/.claude/conductor.json`, JSON.stringify({ sessionId: 'other', name: 'conductor', pid: 77, beat: NOW / 1000 }))
  await clock.advance(4000)
  expect(fake.panes.has('usage')).toBe(true)
})

test('usage: the conductor stepping down closes the Usage pane it opened for itself', async ($, on) => {
  const { fake, clock } = engine(on)
  seed(fake)
  await startConducting($, clock)
  expect(fake.panes.has('usage')).toBe(true)
  write(fake, `${HOME}/.claude/conductor.json`, JSON.stringify({ sessionId: 'other', name: 'conductor', pid: 77, beat: NOW / 1000 }))
  await clock.advance(4000)
  await clock.settle()
  expect(fake.panes.has('usage')).toBe(false)
})

test('usage: /fleet-usage opens the pane in any session, which then reads the logs', async ($, on) => {
  const { fake, clock } = engine(on)
  seed(fake)
  write(fake, `${HOME}/.claude/conductor.json`, JSON.stringify({ sessionId: 'other', name: 'conductor', pid: 77, beat: NOW / 1000 }))
  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })
  await clock.settle()
  expect(fake.panes.size).toBe(0)
  await $.command.run({ command: 'fleet-usage' } as never)
  await clock.advance(4000)
  await clock.settle()
  expect(fake.panes.has('fleet')).toBe(false)
  expect(await paneText($)).toContain('$3,606 · 30d')
})

test('usage: a session without the Usage pane reads no logs, no plan and no store', async ($, on) => {
  const { fake, clock } = engine(on)
  seed(fake)
  // Another session is the conductor; this one has no sidebar open.
  write(fake, `${HOME}/.claude/conductor.json`, JSON.stringify({ sessionId: 'other', name: 'conductor', pid: 77, beat: NOW / 1000 }))
  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })
  await clock.settle()
  await clock.advance(40_000)
  await clock.settle()
  expect(fake.reads.some(r => r.path.endsWith('.claude.json'))).toBe(false)
  expect(fake.lists.some(p => p.includes('.codex'))).toBe(false)
  expect(fake.reads.some(r => r.path.includes('subagents'))).toBe(false)
  expect(fake.storeReads).toBe(0)
})
