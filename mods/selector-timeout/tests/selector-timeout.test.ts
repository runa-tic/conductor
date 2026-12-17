import { expect, mock, test } from 'claude-code/testing'
import type { On } from 'claude-code'

// A made-up home and session ids; the kit has no file system, so fs.read stands for one.
const HOME = '/tmp/selector-timeout-test'
const NOW = 1_800_000_000_000
const SELF = 'self-0000'
const QUESTIONS = [{ question: 'Deploy now?', header: 'deployer', multiSelect: false,
  options: [{ label: 'Yes', description: 'now' }, { label: 'No', description: 'later' }] }]

type Beneath = { aborted: boolean; answer: (v: string) => void }

// conductorSid: whose id conductor.json holds (undefined: no file). The test's own tool.call
// hook stands for the dialog: it waits for `answer` or for the plugin to abort it.
function engine(on: On, conductorSid: string | undefined, env: Record<string, string> = {}) {
  const clock = mock.clock(on, { now: NOW })
  mock.env(on, { HOME, ...env })
  on('session.id', () => ({ value: SELF }))
  on('fs.read', (_, e) => {
    if (e.path === `${HOME}/.claude/conductor.json` && conductorSid !== undefined) {
      return { value: JSON.stringify({ sessionId: conductorSid, name: 'conductor', pid: 98, beat: NOW / 1000 }) }
    }
    throw new Error('ENOENT')
  })
  const dialog: Beneath = { aborted: false, answer: () => {} }
  on('tool.call', { tool: 'AskUserQuestion' }, (_, e, next) =>
    new Promise(resolve => {
      dialog.answer = (label: string) => resolve({ result: { questions: e.questions, answers: { [QUESTIONS[0]!.question]: label } } } as never)
      next.signal.addEventListener('abort', () => {
        dialog.aborted = true
        resolve({ deny: 'aborted beneath' })
      })
    }),
  )
  return { clock, dialog }
}

test('conductor: unanswered for 15 min, the dialog is aborted and the call returns the timeout text', async ($, on) => {
  const { clock, dialog } = engine(on, SELF)
  const call = $.tool.call({ tool: 'AskUserQuestion', questions: QUESTIONS })
  let settled = false
  void call.then(() => (settled = true))
  await clock.advance(14 * 60_000)
  expect(settled).toBe(false)
  expect(dialog.aborted).toBe(false)
  await clock.advance(61_000)
  const r = await call
  expect(dialog.aborted).toBe(true)
  expect(r.deny ?? '').toContain('selector-timeout: the dialog was open 15 min with no answer')
  expect(r.deny ?? '').toContain('[deployer] Deploy now?')
  expect(r.deny ?? '').toContain('"You:" row')
})

test('conductor: answered at 2 min, the answer passes through and no timer fires later', async ($, on) => {
  const { clock, dialog } = engine(on, SELF)
  const call = $.tool.call({ tool: 'AskUserQuestion', questions: QUESTIONS })
  await clock.advance(120_000)
  dialog.answer('Yes')
  const r = await call
  expect(r.deny).toBe(undefined)
  expect(JSON.stringify(r.result)).toContain('Yes')
  await clock.advance(20 * 60_000)
  expect(dialog.aborted).toBe(false)
})

test('another session: never timed out', async ($, on) => {
  const { clock, dialog } = engine(on, 'someone-else')
  const call = $.tool.call({ tool: 'AskUserQuestion', questions: QUESTIONS })
  await clock.advance(30 * 60_000)
  expect(dialog.aborted).toBe(false)
  dialog.answer('No')
  expect((await call).deny).toBe(undefined)
})

test('no conductor.json: never timed out', async ($, on) => {
  const { clock, dialog } = engine(on, undefined)
  const call = $.tool.call({ tool: 'AskUserQuestion', questions: QUESTIONS })
  await clock.advance(30 * 60_000)
  expect(dialog.aborted).toBe(false)
  dialog.answer('No')
  expect((await call).deny).toBe(undefined)
})

test('SELECTOR_TIMEOUT_TEST=1 times out a session that is not the conductor (on-screen test only)', async ($, on) => {
  const { clock, dialog } = engine(on, undefined, { SELECTOR_TIMEOUT_TEST: '1', SELECTOR_TIMEOUT_S: '30' })
  const call = $.tool.call({ tool: 'AskUserQuestion', questions: QUESTIONS })
  await clock.advance(31_000)
  expect((await call).deny ?? '').toContain('selector-timeout:')
  expect(dialog.aborted).toBe(true)
})

test('SELECTOR_TIMEOUT_S=30 shortens the limit (for the on-screen test)', async ($, on) => {
  const { clock, dialog } = engine(on, SELF, { SELECTOR_TIMEOUT_S: '30' })
  const call = $.tool.call({ tool: 'AskUserQuestion', questions: QUESTIONS })
  await clock.advance(31_000)
  const r = await call
  expect(dialog.aborted).toBe(true)
  expect(r.deny ?? '').toContain('selector-timeout: the dialog was open 30 s with no answer')
})
