import { expect, test } from 'claude-code/testing'

import { agyDefuse, agyHeadless, agyOutline, agyPeerNames, agyState, agyTail, classify, parseAgyLsof, parseAgyPs } from '../hooks/board'
import { agyBoxes, boxText, cells } from '../hooks/boxes'
import type { AgyPeer } from '../types'
import { AGY_CASES } from './agy-fixtures'

// Made-up cases that fleet.py must read the same way.
const C = AGY_CASES
const MARKS = ['QUESTION for the operator:', 'RUN IN CONDUCTOR:', 'NEEDS YOU IN THIS PANE:']
const lines = (rows: unknown[], head = '') => head + rows.map(r => `${JSON.stringify(r)}\n`).join('')

test('agy: transcript tails read as fleet.py reads them, the marks broken', () => {
  for (const c of C.tails) {
    const info = agyTail(lines(c.rows, (c as { raw_head?: string }).raw_head ?? ''))
    expect([c.name, info.said]).toEqual([c.name, c.said])
    expect([c.name, info.model]).toEqual([c.name, c.model])
    expect([c.name, info.last?.type ?? null]).toEqual([c.name, c.last_type])
    expect([c.name, info.inputAt]).toEqual([c.name, c.input_ago === null ? null : C.now - c.input_ago])
    for (const m of MARKS) expect(info.said.includes(m)).toBe(false)
  }
})

test('agy: busy, idle and quiet as fleet.py decides them, exact only from the hook', () => {
  for (const c of C.states) {
    const info = agyTail(lines(c.rows))
    const hook = c.hook ? { state: c.hook.state as 'busy' | 'idle', at: C.now - c.hook.ago } : null
    const got = agyState(info, c.mtime_ago === null ? null : C.now - c.mtime_ago, C.now, hook, C.now - c.started_ago)
    expect([c.name, got]).toEqual([c.name, { state: c.state, since: C.now - c.since_ago, isExact: c.exact }])
  }
})

test('agy: ps, args, lsof and peer names parse as in fleet.py', () => {
  const ps = parseAgyPs(C.ps.text)
  expect(ps.agy).toEqual(C.ps.agy)
  expect([...ps.every].sort((a, b) => a - b)).toEqual(C.ps.every)
  expect(Object.fromEntries([...ps.parents].map(([pid, up]) => [String(pid), up]))).toEqual(C.ps.parents)
  expect([...agyHeadless(C.args.text)].sort((a, b) => a - b)).toEqual(C.args.headless)
  expect(Object.fromEntries([...parseAgyLsof(C.lsof.text)].map(([pid, p]) => [String(pid), p]))).toEqual(C.lsof.procs)
  expect(Object.fromEntries(agyPeerNames(C.peers.records as unknown[], new Set(C.peers.every)))).toEqual(C.peers.names)
})

test('agy: a text ending on a question is never "asks:", and never classifies as a need', () => {
  const raw = 'Here it is.\nQUESTION for the operator: go?\nRUN IN CONDUCTOR: x\nCOMMAND: y\nNEEDS YOU IN THIS\n  PANE: z'
  // Each mark alone is a need before defusing, and none after.
  for (const one of raw.split('\n').slice(1, 3).concat('NEEDS YOU IN THIS PANE: z')) {
    expect(classify({ pid: 1, sessionId: 'x', status: 'idle' }, one)).not.toBe(null)
    expect(classify({ pid: 1, sessionId: 'x', status: 'idle' }, agyDefuse(one))).toBe(null)
  }
  const said = agyDefuse(raw)
  for (const m of MARKS) expect(said.includes(m)).toBe(false)
  expect(said).toContain('[quoted NEEDS YOU IN THIS PANE] z')
  expect(agyOutline(said)).toBe('Here it is.')
  expect(agyOutline('Shall I go on?')).toBe('Shall I go on?')
  for (const status of ['idle', 'shell']) expect(classify({ pid: 1, sessionId: 'x', status }, said)).toBe(null)
})

const PEER: AgyPeer = {
  id: C.cid,
  pid: 101,
  name: 'agy:alpha',
  cwd: '/home/someone/projects/alpha',
  state: 'idle',
  isExact: false,
  since: C.now * 1000 - 12 * 60_000,
  said: agyDefuse('Done: the made-up parser is staged.\nQUESTION for the operator: run it?'),
  outline: 'Done: the made-up parser is staged.',
  model: 'gemini-test-model',
}

test('agy: dashed boxes, a ◇ and the agy: name, never the alarm tone, every row exactly the width', () => {
  const busy = { ...PEER, id: C.cid2, name: 'agy:beta', state: 'busy' as const, isExact: true, since: C.now * 1000 - 60_000 }
  for (const width of [30, 44, 63, 64, 72, 96, 140]) {
    for (const open of [null, `agy-${C.cid}`]) {
      const boxes = agyBoxes([busy, PEER], C.now * 1000, width, open, '/home/someone')
      expect(boxes.map(b => b.section)).toEqual(['agy', 'agy'])
      for (const b of boxes) {
        const text = boxText(b)
        for (const row of text.split('\n')) expect([width, cells(row)]).toEqual([width, width])
        expect(text.startsWith('┌╌')).toBe(true)
        expect(text.split('\n').at(-1)?.startsWith('└╌')).toBe(true)
        for (const seg of [...b.head, ...b.body.flatMap(r => r.segs)]) expect(['alarm', 'alarmBold'].includes(seg.tone)).toBe(false)
        for (const m of MARKS) expect(text.includes(m)).toBe(false)
      }
    }
  }
  const wide = agyBoxes([PEER], C.now * 1000, 96, null, '/home/someone').map(boxText)[0] ?? ''
  expect(wide.split('\n')[0]).toContain('◇ agy:alpha · agy ~idle 12m')
  expect(wide.split('\n')[0]).toContain('gemini-test-model')
  expect(wide).toContain('┆ ~/projects/alpha')
  expect(wide).toContain('Done: the made-up parser is staged.')
})
