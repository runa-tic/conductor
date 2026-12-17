import { expect, test } from 'claude-code/testing'

import { headlessLines, isHeadless, parseAgyPs, relayOf } from '../hooks/board'
import type { AgyPeer, Headless } from '../types'

// Made up. The same rule as fleet.py's is_headless.
const NOW = 1_800_000_000_000

test('headless: only an sdk- entrypoint is headless; any other value or none is a work session', () => {
  const cases: [unknown, boolean][] = [
    ['sdk-cli', true], ['sdk-ts', true], ['sdk-py', true], ['cli', false], ['claude-desktop', false],
    ['', false], [undefined, false], [null, false], [7, false], ['SDK-cli', false], ['xsdk-cli', false],
  ]
  for (const [ep, want] of cases) {
    expect([ep, isHeadless({ pid: 1, sessionId: 's', entrypoint: ep } as never)]).toEqual([ep, want])
  }
})

test('headless: a relay is linked to the agy pane two parents up, and to nothing else', () => {
  const { parents } = parseAgyPs('    1     0 launchd\n  101     1 agy\n  301   101 /x/Python\n  302   301 claude\n  500     1 -zsh\n  303   500 claude\n  304   101 claude\n')
  const agy = [{ pid: 101, name: 'agy:alpha' }] as AgyPeer[]
  expect(relayOf(302, parents, agy)).toBe('agy:alpha')
  // A run under a shell, a child of agy itself (one level), a pid ps never listed.
  expect(relayOf(303, parents, agy)).toBe('')
  expect(relayOf(304, parents, agy)).toBe('')
  expect(relayOf(999, parents, agy)).toBe('')
  // No ps look yet (a machine without agy): no link.
  expect(relayOf(302, new Map(), agy)).toBe('')
})

test('headless: one line per relay, the other runs counted in one, or hidden', () => {
  const h = (name: string, ago: number, relay = ''): Headless => ({ sessionId: name, name, pid: 1, since: NOW - ago, relayOf: relay })
  const heads = [h('run-b', 60_000), h('relay-x', 3 * 3_600_000, 'agy:alpha'), h('run-a', 60_000), h('run-c', 1000), h('run-d', 500)]
  expect(headlessLines(heads, NOW, 80)).toEqual(['bridge: relay-x → agy:alpha, up 3h00m', '4 headless runs: run-a, run-b, run-c +1'])
  expect(headlessLines(heads, NOW, 80, 'hide')).toEqual(['bridge: relay-x → agy:alpha, up 3h00m'])
  expect(headlessLines([h('run-a', 1000)], NOW, 80)).toEqual(['1 headless run: run-a'])
  expect(headlessLines([], NOW, 80)).toEqual([])
  for (const line of headlessLines(heads, NOW, 12)) expect(line.length).toBeLessThanOrEqual(12)
})
