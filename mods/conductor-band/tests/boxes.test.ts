import { expect, test } from 'claude-code/testing'

import { boxText, cells, cleanLine, columns, cutEnd, cutMiddle, fleetBoxes, fold, readTail, taskFor } from '../hooks/boxes'
import type { Act, Fleet, Need, Peer, Task } from '../types'

// Made-up sessions only.
const NOW = 1_800_000_000_000
const HOME = '/home/someone'

const rec = (r: object) => JSON.stringify(r)
const asst = (content: object[], model = 'claude-opus-5-5') => rec({ type: 'assistant', message: { role: 'assistant', model, content } })
const user = (content: unknown, extra?: object) => rec({ type: 'user', message: { role: 'user', content }, ...(extra ? { toolUseResult: extra } : {}) })
const result = (id: string, text: string, isError = false) => ({ type: 'tool_result', tool_use_id: id, content: text, is_error: isError })

const ESC = String.fromCharCode(27)
const EMOJI = String.fromCodePoint(0x1f680)
const ZWJ = String.fromCodePoint(0x200d)
const FAMILY = [0x1f468, 0x1f469, 0x1f467].map(cp => String.fromCodePoint(cp)).join(ZWJ)

test('cells: emoji and CJK take two, Cyrillic and box lines one; escapes, tabs and joiners are cleaned', () => {
  expect(cells('abc')).toBe(3)
  expect(cells(`go ${EMOJI}`)).toBe(5)
  expect(cells('日本')).toBe(4)
  expect(cells('Привет')).toBe(6)
  expect(cells('┌─┬┐⏺⎿…')).toBe(7)
  expect(cleanLine(`${ESC}[31mred${ESC}[0m\tand\r\nmore`)).toBe('red and more')
  expect(cells(cleanLine(`family ${FAMILY}`))).toBe(9)
  // Cuts count cells, never split a wide glyph past the width.
  for (let w = 3; w < 12; w++) {
    expect(cells(cutEnd(`日本語のテキスト ${EMOJI}${EMOJI}`, w))).toBeLessThanOrEqual(w)
    expect(cells(cutMiddle('~/Desktop/projects/日本/libs/parser/lineSplitter.ts', w))).toBeLessThanOrEqual(w)
  }
})

test('a long path is cut in the middle and keeps its file name; other text at the end', () => {
  const path = '~/Desktop/projects/made-up-codebase/libs/parser/src/token/lineSplitter.ts'
  const cut = cutMiddle(path, 40)
  expect(cells(cut)).toBe(40)
  expect(cut.startsWith('~/Desktop/')).toBe(true)
  expect(cut.endsWith('token/lineSplitter.ts')).toBe(true)
  expect(cut).toContain('…')
  expect(cutEnd('one two three four', 10)).toBe('one two t…')
  expect(fold('one two three four five six', 9, 2)).toEqual(['one two', 'three…'])
})

test('readTail: the model, the call in progress, and each tool’s result line as the terminal words it', () => {
  const tail = [
    user('please look'),
    asst([{ type: 'text', text: 'Reading it now.' }]),
    asst([{ type: 'tool_use', id: 't1', name: 'Read', input: { file_path: `${HOME}/work/app/src/main.ts` } }]),
    user([result('t1', '     1\tconst a = 1')], { type: 'text', file: { numLines: 120 } }),
  ].join('\n')
  const read = readTail(tail, HOME)
  expect(read.model).toBe('Opus 5.5')
  expect(read.said).toBe('Reading it now.')
  expect(read.act).toEqual({ kind: 'tool', verb: 'Read', arg: '~/work/app/src/main.ts', isPath: true, result: 'Read 120 lines', isError: false })

  const bash = readTail(
    [
      asst([{ type: 'tool_use', id: 'b', name: 'Bash', input: { command: 'npm test\n--watch' } }], 'claude-fable-5-2'),
      user([result('b', 'x')], { stdout: '\n  12 passing\n  0 failing', stderr: '', interrupted: false }),
    ].join('\n'),
    HOME,
  )
  expect(bash.model).toBe('Fable 5.2')
  expect(bash.act?.arg).toBe('npm test')
  expect(bash.act?.result).toBe('12 passing')

  const edit = readTail(
    [
      asst([{ type: 'tool_use', id: 'e', name: 'Edit', input: { file_path: '/srv/app/a.ts' } }]),
      user([result('e', 'ok')], { structuredPatch: [{ lines: [' x', '-old', '+new', '+newer'] }] }),
    ].join('\n'),
    HOME,
  )
  expect(edit.act?.verb).toBe('Update')
  expect(edit.act?.result).toBe('Added 2 lines, removed 1 line')

  const failed = readTail([asst([{ type: 'tool_use', id: 'f', name: 'Grep', input: { pattern: 'todo' } }]), user([result('f', 'Error: no such path\nmore', true)])].join('\n'), HOME)
  expect(failed.act).toMatchObject({ verb: 'Search', arg: 'pattern: "todo"', result: 'Error: no such path', isError: true })

  // Waiting on approval: the call has no result yet.
  const pending = readTail(asst([{ type: 'tool_use', id: 'p', name: 'mcp__notes__search', input: { query: 'deploy steps' } }]), HOME)
  expect(pending.act).toMatchObject({ verb: 'notes - search', arg: 'deploy steps', result: '' })

  // Newest record a text; a prompt typed after the last response: no act yet.
  expect(readTail(asst([{ type: 'text', text: 'All done.\nDetails below.' }]), HOME).act).toMatchObject({ kind: 'text', arg: 'All done.' })
  expect(readTail([asst([{ type: 'text', text: 'Done.' }]), user('now the next thing')].join('\n'), HOME).act).toBeNull()
  // A synthetic response names no model; an earlier real one does.
  expect(readTail([asst([{ type: 'text', text: 'a' }]), asst([{ type: 'text', text: 'b' }], '<synthetic>')].join('\n'), HOME).model).toBe('Opus 5.5')
})

test('the task: the open-task row whose session is the name, "+N" for more; else the folder, marked', () => {
  const tasks: Task[] = [
    { text: 'Ship the parser', session: 'parser', since: 0, note: '' },
    { text: 'Then its docs', session: 'parser', since: 0, note: '' },
    { text: 'Queued thing', session: '', since: 0, note: '' },
  ]
  expect(taskFor('parser', '/w/parser', tasks)).toEqual({ text: 'Ship the parser (+1)', isKnown: true })
  expect(taskFor('other', '/w/some-repo', tasks)).toEqual({ text: 'no task row · some-repo', isKnown: false })
  expect(taskFor('', '', tasks).isKnown).toBe(false)
})

// ---- The boxes ----

const peer = (id: string, name: string, since: number, said: string, act: Act | null, model = 'Opus 5.5'): Peer => ({
  sessionId: id,
  name,
  cwd: `/w/${name}`,
  since,
  said,
  outline: said.split('\n')[0] ?? '',
  model,
  act,
})

const tool = (verb: string, arg: string, result: string, isPath = true): Act => ({ kind: 'tool', verb, arg, isPath, result, isError: false })

function fixture() {
  const needs: Need[] = [
    {
      sessionId: 'n1', name: 'mail-drafts', kind: 'asks', since: NOW - 60_000, model: 'Opus 5.5', cwd: '/w/mail', act: null,
      detail: 'QUESTION for the operator: send A or B?',
      text: 'QUESTION for the operator: send A or B?\n1. A, shorter (recommended)\n2. B, longer\n3. neither',
    },
    {
      sessionId: 'n2', name: 'deployer', kind: 'prompt', since: NOW - 5000, model: 'Fable 5.2', cwd: '/w/deploy',
      detail: 'blocked on a prompt in its pane: permission: Bash',
      text: 'blocked on a prompt in its pane: permission: Bash',
      act: tool('Bash', 'rsync -a ./dist/ server:/srv/app/', '', false),
    },
  ]
  const fleet: Fleet = {
    total: 10,
    busy: [
      peer('b1', 'tokenizer', NOW - 300_000, 'Reading the splitter.', tool('Read', '~/Desktop/projects/made-up-codebase/libs/parser/src/token/lineSplitter.ts', 'Read 412 lines')),
      peer('b2', 'scraper', NOW - 40_000, 'Running it.', tool('Bash', 'python scrape.py --all --since 2026-12-01 --out data/rows.jsonl', '1,204 rows written', false)),
      peer('b3', 'writer', NOW - 9000, `Писать ${EMOJI} 日本`, { kind: 'text', verb: '', arg: `Drafting the summary for the team ${EMOJI} 日本語`, isPath: false, result: '', isError: false }),
    ],
    idle: [
      peer('i1', 'audit', NOW - 7_200_000, 'Audit done: 14 findings, 3 serious.', null, 'Opus 5.5'),
      peer('i2', 'notes', NOW - 600_000, 'Saved the note.', null, ''),
      peer('i3', 'briefing', NOW - 3_600_000, 'The briefing now saves in one step.', null),
      peer('i4', 'agent-review', NOW - 1_800_000, 'Review sent back with two blockers and five nits.', null),
      peer('i5', 'scratch', NOW - 120_000, '', null),
    ],
  }
  const tasks: Task[] = [
    { text: 'Move the tests into the lib', session: 'tokenizer', since: 0, note: '' },
    { text: 'Answer the pending mail drafts', session: 'mail-drafts', since: 0, note: '' },
    { text: 'Audit the conductor', session: 'audit', since: 0, note: '' },
  ]

  return { needs, fleet, tasks }
}

const WIDTHS = [30, 44, 63, 64, 72, 96, 120]

test('every row of every box is exactly the pane’s width, at every width, the open one too', () => {
  const { needs, fleet, tasks } = fixture()
  for (const width of WIDTHS) {
    for (const open of [null, 'n1', 'b1', 'i1']) {
      for (const b of fleetBoxes(needs, fleet, tasks, NOW, width, open)) {
        for (const line of boxText(b).split('\n')) expect([width, cells(line), line]).toEqual([width, width, line])
      }
    }
  }
})

test('two columns from 64 cells: the column edge runs straight from ┬ to ┴; under 64 one column', () => {
  const { needs, fleet, tasks } = fixture()
  for (const width of [64, 72, 96, 120]) {
    const c = columns(width)
    expect(c.isTwo).toBe(true)
    const at = c.left + 3
    for (const b of fleetBoxes(needs, fleet, tasks, NOW, width, null)) {
      const lines = boxText(b).split('\n')
      const chars = lines.map(l => [...l])
      expect(chars.at(-1)?.[at]).toBe('┴')
      for (const row of chars.slice(1, -1)) expect(row[at]).toBe('│')
      // The top edge's ┬ shows unless a label covers it (never a plain ─ there).
      const top = chars[0]?.[at] ?? ''
      expect(top === '┬' || !/[─┬]/.test(top)).toBe(true)
    }
  }
  for (const width of [30, 44, 63]) {
    expect(columns(width).isTwo).toBe(false)
    for (const b of fleetBoxes(needs, fleet, tasks, NOW, width, null)) expect(boxText(b)).not.toContain('┬')
  }
})

test('heights: needs up to 5 rows, busy 4, idle 3 in two columns; one more for the task row in one column', () => {
  const { needs, fleet, tasks } = fixture()
  const heights = (width: number) => fleetBoxes(needs, fleet, tasks, NOW, width, null).map(b => [b.section, boxText(b).split('\n').length])
  for (const [section, h] of heights(96)) expect(h).toBeLessThanOrEqual(section === 'needs' ? 5 : section === 'busy' ? 4 : 3)
  for (const [section, h] of heights(44)) expect(h).toBe(section === 'idle' ? 4 : 5)
  // Ten sessions stay within about a screen: 2 needs, 3 busy, 5 idle.
  const total = (width: number) => heights(width).reduce((n, [, h]) => n + Number(h), 0)
  expect(total(96)).toBeLessThanOrEqual(37)
  expect(total(44)).toBeLessThanOrEqual(45)
})

test('what each box shows: name, tag and model on the top edge; task left; the call and its result right', () => {
  const { needs, fleet, tasks } = fixture()
  const boxes = fleetBoxes(needs, fleet, tasks, NOW, 96, null)
  const text = (id: string) => boxText(boxes.find(b => b.sessionId === id)!)
  const top = (id: string) => text(id).split('\n')[0] ?? ''
  expect(top('b1')).toMatch(/^┌─ ◐ tokenizer · 5m ─+┬─+ Opus 5\.5 ─┐$/)
  expect(top('n2')).toContain('● deployer · prompt')
  expect(top('n2')).toContain(' Fable 5.2 ─┐')
  expect(top('i2')).not.toContain('Opus')
  // The path cut in the middle, the file name kept; the result under it.
  expect(text('b1')).toContain('⏺ Read(~/Desktop/')
  expect(text('b1')).toContain('lineSplitter.ts)')
  expect(text('b1')).toContain('⎿ Read 412 lines')
  expect(text('b1')).toContain('Move the tests into')
  // Blocked on a prompt: the command that waits for approval.
  expect(text('n2')).toContain('⏺ Bash(rsync -a ./dist/ server:/srv/app/)')
  expect(text('n2')).toContain('⎿ waiting for you in its pane')
  // A question: its first lines, cut with … when more follows.
  expect(text('n1')).toContain('QUESTION for the operator: send A or B?')
  expect(text('n1')).not.toContain('neither')
  // No task row: the folder, marked.
  expect(text('i2')).toContain('no task row · notes')
  expect(text('i5')).toContain('(no text yet)')
  // Wide glyphs inside keep the right edge in place.
  expect(text('b3').split('\n').every(l => cells(l) === 96)).toBe(true)
})

test('narrow: the model goes before the tag, the tag before the name; the name is cut last', () => {
  const { needs, fleet, tasks } = fixture()
  const top = (width: number) => boxText(fleetBoxes(needs, fleet, tasks, NOW, width, null).find(b => b.sessionId === 'b1')!).split('\n')[0] ?? ''
  expect(top(44)).toContain('tokenizer · 5m')
  expect(top(44)).toContain('Opus 5.5')
  expect(top(24)).toContain('tokenizer')
  expect(top(24)).not.toContain('Opus')
  expect(cells(top(16))).toBe(16)
})

test('a cut line ends in one "…", never two, whether the cut fell in a word or between words', () => {
  const { needs, fleet, tasks } = fixture()
  for (const width of WIDTHS) {
    for (const b of fleetBoxes(needs, fleet, tasks, NOW, width, null)) expect(boxText(b)).not.toContain('……')
  }
  expect(fold('You: the CSV Migration research and more', 22, 2)).toEqual(['You: the CSV Migration', 'research and more'])
  // A full last row gives its last cell to the "…".
  expect(fold('aaaa bbbb cccc dddd eeee', 9, 2)).toEqual(['aaaa bbbb', 'cccc ddd…'])
})

test('a RUN IN CONDUCTOR block keeps its COMMAND line; a pane ask shows its first lines', () => {
  const { fleet, tasks } = fixture()
  const ask = (kind: 'approve' | 'pane', text: string): Need => ({
    sessionId: kind, name: `${kind}-one`, kind, since: NOW, model: 'Opus 5.5', cwd: '/w/x', act: null, detail: text.split('\n')[0] ?? '', text,
  })
  const run = ask('approve', 'RUN IN CONDUCTOR: swap the staged parser into the live folder\nCHECK (read-only): diff -rq staged live\nCOMMAND: zsh _stage/parser/swap.sh --go')
  const pane = ask('pane', 'NEEDS YOU IN THIS PANE: log in to the dashboard\nthen say done here\nor say skip\nnothing else')
  for (const width of [44, 72, 96]) {
    const all = fleetBoxes([run, pane], { ...fleet, busy: [], idle: [] }, tasks, NOW, width, null)
    const text = (id: string) => boxText(all.find(b => b.sessionId === id)!)
    expect(text('approve')).toContain('RUN IN CONDUCTOR: swap the')
    expect(text('approve')).toContain('COMMAND: zsh _stage/parser/swap.sh')
    expect(text('approve')).not.toContain('CHECK')
    expect(text('pane')).toContain('NEEDS YOU IN THIS PANE:')
    expect(text('pane')).not.toContain('nothing else')
  }
})

test('an open box holds the whole text, folded inside the frame, up to 40 rows', () => {
  const { needs, fleet, tasks } = fixture()
  const open = boxText(fleetBoxes(needs, fleet, tasks, NOW, 72, 'n1').find(b => b.sessionId === 'n1')!)
  expect(open).toContain('neither')
  const long = { ...fleet, idle: [peer('i9', 'long', NOW, Array.from({ length: 200 }, (_, i) => `Line ${i} of the long text.`).join('\n'), null)] }
  const rows = boxText(fleetBoxes([], long, [], NOW, 72, 'i9')[0]!).split('\n')
  expect(rows.length).toBeLessThanOrEqual(42)
  expect(rows.every(l => cells(l) === 72)).toBe(true)
})
