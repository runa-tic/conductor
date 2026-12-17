import { expect, test } from 'claude-code/testing'

import type { Usage } from '../types'
import {
  DAY_MS,
  bar,
  claudePlan,
  codexPlan,
  cost,
  countdown,
  displayModel,
  feed,
  firstNewline,
  keyHash,
  money,
  multiple,
  newScan,
  priceFor,
  projectName,
  sparkline,
  totals,
  turnSoFar,
  usageRows,
  utf8Length,
} from '../hooks/usage'
import type { Billable, FileScan } from '../hooks/usage'

// Made-up data throughout: no real sessions, projects or accounts.
const NOW = Date.parse('2027-01-15T08:00:00Z')
const PLUS8 = 8 * 3_600_000

const none: Billable = { input: 0, cacheWrite: 0, cacheRead: 0, output: 0, cacheWriteLong: 0, webSearches: 0, tier: 'standard', isUsOnly: false }
const close = (a: number | null, b: number) => expect(Math.abs((a ?? NaN) - b) < 1e-9).toBe(true)

test('prices: each token kind at its list rate, the 1 h cache write, fast and US-only tiers, web searches', () => {
  const m = 'claude-opus-5-5'
  close(cost({ ...none, input: 1e6 }, m), 4)
  close(cost({ ...none, cacheRead: 1e6 }, m), 0.2)
  close(cost({ ...none, output: 1e6 }, m), 20)
  // 1M written to the cache, 400K of it for an hour: 600K at $5, 400K at $8.
  close(cost({ ...none, cacheWrite: 1e6, cacheWriteLong: 4e5 }, m), 6.2)
  close(cost({ ...none, output: 1e6, tier: 'fast' }, m), 40)
  close(cost({ ...none, input: 1e6, isUsOnly: true }, m), 4.4)
  close(cost({ ...none, webSearches: 3 }, m), 0.03)
  // Past 200K prompt tokens Sonnet 4.5 bills input x2 and output x1.5.
  close(cost({ ...none, input: 300_000, output: 100_000 }, 'claude-sonnet-4-5'), 1.8 + 2.25)
  close(cost({ ...none, input: 100_000, output: 100_000 }, 'claude-sonnet-4-5'), 0.3 + 1.5)
})

test('prices: provider prefixes and snapshot dates are the same model; unknown models and siblings get no price, not $0', () => {
  expect(priceFor('us.anthropic.claude-opus-5-5[1m]')?.input).toBe(4)
  expect(priceFor('claude-opus-5-5-20261101')?.input).toBe(4)
  expect(priceFor('claude-sonnet-4.5')?.input).toBe(3)
  expect(priceFor('claude-nova-9')).toBe(null)
  expect(cost({ ...none, output: 1000 }, 'claude-nova-9')).toBe(null)
  // A later version is not its predecessor, and a sibling the list doesn't name is not its family.
  expect(priceFor('claude-opus-5-6')).toBe(null)
  expect(priceFor('claude-opus-5-5-mini')).toBe(null)
  expect(priceFor('gpt-6-astra')?.output).toBe(50)
  // A tier-aware Codex entry with no fast rate has no fast price.
  expect(cost({ ...none, output: 1000, tier: 'fast' }, 'gpt-6.2-astra-law')).toBe(null)
  expect(cost({ ...none, output: 1000, tier: 'unknown' }, 'gpt-6-astra')).toBe(null)
})

test('names: models, projects and plans read as Vorssaint names them', () => {
  expect(displayModel('claude-opus-5-5')).toBe('Opus 5.5')
  expect(displayModel('claude-fable-5-2')).toBe('Fable 5.2')
  expect(displayModel('claude-sonnet-4-5-20250929')).toBe('Sonnet 4.5')
  expect(displayModel('claude-3-5-haiku')).toBe('Haiku 3.5')
  expect(displayModel('gpt-6-astra')).toBe('GPT-6 Astra')
  expect(displayModel('gpt-6.2-sol')).toBe('GPT-6.2 Sol')
  expect(projectName('/work/alpha/')).toBe('alpha')
  expect(projectName('/work/alpha/.claude/worktrees/fix-1')).toBe('alpha')
  expect(claudePlan('claude_max', 'default_claude_max_20x')).toEqual({ name: 'Ultra', monthly: 200 })
  expect(claudePlan('claude_max', 'default_claude_max_5x')).toEqual({ name: 'Max', monthly: 100 })
  expect(claudePlan('claude_newtier', '')).toEqual({ name: 'Newtier', monthly: null })
  expect(codexPlan('plus')).toEqual({ name: 'Plus', monthly: 20 })
  expect(codexPlan('')).toBe(null)
})

type Reply = { id: string; at: number; model?: string; input?: number; cw?: number; cw1h?: number; cr?: number; out?: number; speed?: string; cwd?: string; stop?: string | null; side?: boolean; text?: string }

const iso = (ms: number) => new Date(ms).toISOString()

function reply(r: Reply) {
  return JSON.stringify({
    type: 'assistant',
    timestamp: iso(r.at),
    requestId: `req_${r.id}`,
    sessionId: 'sess-1',
    cwd: r.cwd ?? '/work/alpha',
    isSidechain: r.side === true,
    message: {
      id: `msg_${r.id}`,
      model: r.model ?? 'claude-opus-5-5',
      stop_reason: r.stop === undefined ? null : r.stop,
      content: [{ type: 'text', text: r.text ?? 'ok' }],
      usage: {
        input_tokens: r.input ?? 0,
        cache_creation_input_tokens: r.cw ?? 0,
        cache_read_input_tokens: r.cr ?? 0,
        output_tokens: r.out ?? 0,
        cache_creation: { ephemeral_1h_input_tokens: r.cw1h ?? 0, ephemeral_5m_input_tokens: 0 },
        ...(r.speed ? { speed: r.speed } : {}),
      },
    },
  })
}

function prompt(at: number, text: string) {
  return JSON.stringify({ type: 'user', timestamp: iso(at), isSidechain: false, message: { role: 'user', content: text } })
}

function toolResult(at: number, body: string) {
  return JSON.stringify({ type: 'user', timestamp: iso(at), message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 't1', content: body }] } })
}

const sum = (s: FileScan) => {
  let c = 0
  let out = 0
  let n = 0
  for (const h of Object.values(s.hours)) for (const a of Object.values(h)) {
    c += a[0]
    out += a[2]
    n += a[3]
  }

  return { cost: c, out, n }
}

test('copies of one response count once, each count the largest any copy has, across pieces too', () => {
  const lines = [
    reply({ id: 'a', at: NOW - 60_000, cr: 1000, out: 5 }),
    reply({ id: 'a', at: NOW - 60_000, cr: 1000, out: 5 }),
    reply({ id: 'b', at: NOW - 50_000, out: 10 }),
    reply({ id: 'a', at: NOW - 60_000, cr: 1000, out: 40 }),
  ]
  const whole = newScan('claude')
  feed(whole, lines.join('\n') + '\n', false, NOW)
  expect(sum(whole).n).toBe(2)
  expect(sum(whole).out).toBe(50)
  close(sum(whole).cost, (1000 * 0.2 + 50 * 20) / 1e6)

  const pieces = newScan('claude')
  feed(pieces, lines.slice(0, 2).join('\n') + '\n', false, NOW)
  feed(pieces, lines.slice(2).join('\n') + '\n', false, NOW)
  expect(sum(pieces)).toEqual(sum(whole))
})

test('pieces cut anywhere, through multi-byte text, end on byte offsets that match the file', () => {
  const lines = [
    prompt(NOW - 300_000, 'Привет — сделай отчёт ✓ 😀'),
    reply({ id: 'a', at: NOW - 290_000, out: 120, text: 'Готово — 完成 😀😀' }),
    toolResult(NOW - 280_000, 'résumé ünïcödé '.repeat(40)),
    reply({ id: 'b', at: NOW - 270_000, cw: 2000, cw1h: 500, out: 30, stop: 'end_turn' }),
  ]
  const bytes = new TextEncoder().encode(lines.join('\n') + '\n')
  const whole = newScan('claude')
  expect(feed(whole, new TextDecoder().decode(bytes), false, NOW)).toBe(bytes.length)
  for (const size of [37, 101, 1000]) {
    const scan = newScan('claude')
    while (scan.offset < bytes.length) {
      const length = Math.min(size, bytes.length - scan.offset)
      const text = new TextDecoder().decode(bytes.slice(scan.offset, scan.offset + length))
      const used = feed(scan, text, length === size, NOW)
      if (used === 0) {
        // A line longer than the piece: the scanner skips it in bytes.
        expect(scan.isSkipping).toBe(true)
        const nl = bytes.indexOf(10, scan.offset)
        scan.offset = nl + 1
        scan.isSkipping = false
        continue
      }
      scan.offset += used
    }
    expect(scan.offset).toBe(bytes.length)
    if (size === 1000) expect(sum(scan)).toEqual(sum(whole))
  }
  expect(utf8Length('é😀')).toBe(6)
})

test('a line too long for a piece is skipped by its first newline byte; base64 is searched exactly', () => {
  const b64 = (s: string) => {
    const bytes = new TextEncoder().encode(s)
    const abc = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/'
    let out = ''
    for (let i = 0; i < bytes.length; i += 3) {
      const [a = 0, b = 0, c = 0] = [bytes[i], bytes[i + 1], bytes[i + 2]]
      out += abc[a >> 2]! + abc[((a & 3) << 4) | (b >> 4)]!
      out += i + 1 < bytes.length ? abc[((b & 15) << 2) | (c >> 6)]! : '='
      out += i + 2 < bytes.length ? abc[c & 63]! : '='
    }

    return out
  }
  expect(firstNewline(b64('ab\ncd'))).toBe(2)
  expect(firstNewline(b64('\n'))).toBe(0)
  expect(firstNewline(b64('é\n'))).toBe(2)
  expect(firstNewline(b64('abcd'))).toBe(-1)
  const scan = newScan('claude')
  expect(feed(scan, 'x'.repeat(64), true, NOW)).toBe(0)
  expect(scan.isSkipping).toBe(true)
})

test('a turn: opened by a typed prompt, its responses and its subagents\' summed from that prompt on', () => {
  const t0 = NOW - 184_000
  const main = newScan('claude')
  const lines = [
    reply({ id: 'old', at: t0 - 600_000, out: 999, stop: 'end_turn' }),
    prompt(t0, 'go'),
    reply({ id: 'a', at: t0 + 5000, out: 8000 }),
    toolResult(t0 + 6000, 'done'),
    reply({ id: 'b', at: t0 + 9000, out: 5000 }),
  ]
  feed(main, lines.join('\n') + '\n', false, NOW)
  expect(main.promptAt).toBe(t0)
  expect(main.isTurnOpen).toBe(true)
  expect(main.model).toBe('claude-opus-5-5')
  const sub = newScan('claude')
  feed(sub, reply({ id: 's', at: t0 + 7000, model: 'claude-sonnet-5-5', input: 1e6, side: true }) + '\n', false, NOW)
  const so = turnSoFar([main, sub], main.promptAt)
  expect(so.written).toBe(13_000)
  close(so.cost, (13_000 * 20) / 1e6 + 2)
  feed(main, reply({ id: 'c', at: t0 + 20_000, out: 1, stop: 'end_turn' }) + '\n', false, NOW)
  expect(main.isTurnOpen).toBe(false)
})

test('30 local days: from local midnight 29 days back, in the zone given; models and projects ranked', () => {
  const scan = newScan('claude')
  const lines = [
    // Local (+8) 2026-12-16 23:00: the day before the window.
    reply({ id: 'out', at: Date.parse('2026-12-16T15:00:00Z'), out: 1e6 }),
    // Local 2026-12-17 00:30: the window's first day.
    reply({ id: 'first', at: Date.parse('2026-12-16T16:30:00Z'), out: 1e6, model: 'claude-fable-5-2', cwd: '/work/beta' }),
    // Local 2027-01-15 01:30: today.
    reply({ id: 'today', at: Date.parse('2027-01-14T17:30:00Z'), out: 5e6 }),
    reply({ id: 'odd', at: Date.parse('2027-01-14T18:00:00Z'), out: 10, model: 'claude-nova-9' }),
  ]
  feed(scan, lines.join('\n') + '\n', false, NOW)
  const t = totals([scan], NOW, PLUS8)
  expect(t.days.length).toBe(30)
  expect(t.firstDay).toBe(Date.parse('2026-12-16T16:00:00Z'))
  expect(t.days[0]).toBe(40)
  expect(t.days[29]).toBe(100)
  expect(t.value).toBe(140)
  expect(t.unpriced).toBe(1)
  expect(t.unpricedBy).toEqual({ claude: 1, codex: 0 })
  expect(t.models).toEqual([
    { name: 'Opus 5.5', cost: 100 },
    { name: 'Fable 5.2', cost: 40 },
    { name: 'Nova 9', cost: 0 },
  ])
  expect(t.projects).toEqual([
    { name: 'alpha', cost: 100 },
    { name: 'beta', cost: 40 },
  ])
  // In UTC the first record falls on 12-16, outside the window.
  expect(totals([scan], NOW, 0).value).toBe(100)
})

test('codex: each growth of the running total is one response; a repeated total is not; limits and plan from the newest', () => {
  const scan = newScan('codex')
  const ev = (at: number, total: number, last: Record<string, number>, used: [number, number]) =>
    JSON.stringify({
      timestamp: iso(at),
      type: 'event_msg',
      payload: {
        type: 'token_count',
        info: { total_token_usage: { total_tokens: total }, last_token_usage: last },
        rate_limits: {
          limit_id: 'codex',
          primary: { used_percent: used[0], window_minutes: 300, resets_at: (at + 3_600_000) / 1000 },
          secondary: { used_percent: used[1], window_minutes: 10080, resets_at: (at + 2 * DAY_MS) / 1000 },
          plan_type: 'plus',
        },
      },
    })
  const lines = [
    JSON.stringify({ timestamp: iso(NOW - 7000), type: 'session_meta', payload: { cwd: '/work/gamma' } }),
    JSON.stringify({ timestamp: iso(NOW - 6000), type: 'turn_context', payload: { model: 'gpt-6-astra', cwd: '/work/gamma' } }),
    ev(NOW - 5000, 1100, { input_tokens: 1000, cached_input_tokens: 800, output_tokens: 100 }, [10, 5]),
    ev(NOW - 4000, 1100, { input_tokens: 1000, cached_input_tokens: 800, output_tokens: 100 }, [11, 6]),
  ]
  feed(scan, lines.join('\n') + '\n', false, NOW)
  close(sum(scan).cost, (200 * 10 + 800 * 1 + 100 * 50) / 1e6)
  expect(sum(scan).n).toBe(1)
  expect(scan.limits?.primary?.usedPercent).toBe(11)
  expect(scan.limits?.secondary?.usedPercent).toBe(6)
  expect(scan.limits?.plan).toBe('plus')
  expect(totals([scan], NOW, 0).projects).toEqual([{ name: 'gamma', cost: sum(scan).cost }])
})

test('figures as text: money, multiples, countdowns, a bar with the even-pace mark, a sparkline', () => {
  expect(money(3594.6)).toBe('$3,595')
  expect(money(1.456)).toBe('$1.46')
  expect(multiple(3595 / 200)).toBe('18×')
  expect(multiple(3.38 / 20)).toBe('0.2×')
  expect(countdown(32 * 3_600_000)).toBe('1d 8h')
  expect(countdown(4 * 3_600_000 + 59 * 60_000)).toBe('4h 59m')
  expect(bar(0.64, 0.19, 20)).toBe('███│█████████░░░░░░░')
  expect(sparkline([0, 1, 8, 4], 4)).toBe(' ▁█▄')
  // Narrower than the days: two days a cell.
  expect(sparkline([1, 1, 0, 0, 4, 4], 3)).toBe('▂ █')
})

function sample(): Usage {
  const days = Array.from({ length: 30 }, (_, i) => (i % 3 === 0 ? 0 : i * 10))

  return {
    isReady: true,
    done: 10,
    of: 10,
    claude: {
      plan: 'Ultra',
      readAt: 0,
      limits: [
        { label: 'week', left: 64, resetsAt: NOW + 32 * 3_600_000, spanMs: 7 * DAY_MS },
        { label: '5h', left: 88, resetsAt: NOW + 3 * 3_600_000, spanMs: 5 * 3_600_000 },
      ],
    },
    codex: {
      plan: 'Plus',
      readAt: NOW - 3 * DAY_MS,
      limits: [
        { label: 'week', left: 94, resetsAt: NOW + 2 * 3_600_000, spanMs: 7 * DAY_MS },
        { label: '5h', left: 89, resetsAt: NOW - DAY_MS, spanMs: 5 * 3_600_000 },
      ],
    },
    value: 3595,
    claudeValue: 3591,
    codexValue: 4,
    unpriced: 0,
    multiples: [
      { text: '18×', of: 'Claude Ultra' },
      { text: '0.2×', of: 'Codex Plus' },
    ],
    days,
    firstDay: Date.parse('2026-12-16T16:00:00Z'),
    offsetMs: PLUS8,
    models: [
      { name: 'Opus 5.5', cost: 1815 },
      { name: 'Fable 5.2', cost: 1759 },
    ],
    projects: [{ name: 'a-project-with-a-rather-long-folder-name', cost: 3567 }],
    now: [{ sessionId: 's1', name: 'a session with a long name', model: 'claude-fable-5-2', written: 13_000, cost: 1.46, since: NOW - 184_000 }],
  }
}

test('the Usage pane: every figure Vorssaint shows, in rows that fit 20 to 60 cells', () => {
  const u = sample()
  const text = usageRows(u, NOW, 44).map(r => r.text).join('\n')
  for (const want of ['Claude Ultra', '64% left · ↻ 1d 8h', '88% left · ↻ 3h 0m', 'Codex Plus', 'read 3d ago', '94% left · ↻ 2h 0m',
    '5h · renewed since this reading', '$3,595 · 30d', '18× Claude Ultra · 0.2× Codex Plus', '3:04', 'Fable 5.2 · 13K written · $1.46',
    'Dec 17', 'Jan 15', 'Opus 5.5', '$1,815', '$3,567']) {
    expect(text).toContain(want)
  }
  for (const w of [20, 24, 30, 44, 60]) {
    for (const r of usageRows(u, NOW, w)) expect(r.text.length <= w).toBe(true)
  }
})

test('the Usage pane while the first pass runs: limits only, and how far it got; never a partial total', () => {
  const u = { ...sample(), isReady: false, done: 25, of: 100 }
  const text = usageRows(u, NOW, 44).map(r => r.text).join('\n')
  expect(text).toContain('reading logs 25%')
  expect(text).toContain('64% left')
  expect(text).not.toContain('API value')
  expect(text).not.toContain('$3,595')
})

test('a response copied into another file (a forked or resumed session) counts once, in the file that had it first', () => {
  const owners = new Map<string, string>()
  const claimFor = (path: string) => (h: string) => {
    const o = owners.get(h)
    if (o !== undefined && o !== path) return false
    owners.set(h, path)

    return true
  }
  const shared = reply({ id: 'shared', at: NOW - 60_000, out: 1000 })
  const a = newScan('claude')
  const b = newScan('claude')
  feed(a, shared + '\n', false, NOW, claimFor('a'))
  feed(b, [shared, shared, reply({ id: 'own', at: NOW - 30_000, out: 10 })].join('\n') + '\n', false, NOW, claimFor('b'))
  expect(sum(a).n).toBe(1)
  expect(sum(b).n).toBe(1)
  expect(sum(b).out).toBe(10)
  expect(a.keys.length).toBe(1)
  expect(b.keys.length).toBe(1)
  expect(keyHash('msg_x:req_y')).toBe(keyHash('msg_x:req_y'))
  expect(keyHash('msg_x:req_y')).not.toBe(keyHash('msg_x:req_z'))
  expect(keyHash('msg_x:req_y').length).toBe(11)
})

test('turns as Vorssaint reads them: a prompt during a turn does not restart it, an interruption closes it, a slash command opens none', () => {
  const t0 = NOW - 600_000
  const scan = newScan('claude')
  const userText = (at: number, text: string) => JSON.stringify({ type: 'user', timestamp: iso(at), message: { role: 'user', content: [{ type: 'text', text }] } })
  feed(scan, [prompt(t0, 'start'), reply({ id: 'a', at: t0 + 1000, out: 5 }), prompt(t0 + 2000, 'and also this')].join('\n') + '\n', false, NOW)
  expect(scan.promptAt).toBe(t0)
  feed(scan, userText(t0 + 3000, '[Request interrupted by user]') + '\n', false, NOW)
  expect(scan.isTurnOpen).toBe(false)
  feed(scan, prompt(t0 + 4000, '<command-name>/model</command-name>') + '\n', false, NOW)
  expect(scan.isTurnOpen).toBe(false)
  feed(scan, userText(t0 + 5000, '<local-command-stdout>Set model</local-command-stdout>') + '\n', false, NOW)
  expect(scan.isTurnOpen).toBe(false)
  feed(scan, prompt(t0 + 6000, 'next') + '\n', false, NOW)
  expect(scan.promptAt).toBe(t0 + 6000)
  expect(scan.isTurnOpen).toBe(true)
})
