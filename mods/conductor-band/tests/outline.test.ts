import { expect, test } from 'claude-code/testing'

import { outline, sentences, stripMarkdown, wrap } from '../hooks/board'

test('first sentence: abbreviations, version numbers and code spans do not end it', () => {
  expect(outline('Shipped 2.1.3 to the VPS, e.g. the gate fix and i.e. nothing else. Then I checked logs.')).toBe(
    'Shipped 2.1.3 to the VPS, e.g. the gate fix and i.e. nothing else.',
  )
  expect(outline('Fixed `fleet.py --json. Really?` parsing in board.ts. Tests pass.')).toBe(
    'Fixed fleet.py --json. Really? parsing in board.ts.',
  )
  expect(outline('Done! The band is live.')).toBe('Done!')
  expect(sentences('One.\nTwo on a new line.')).toEqual(['One.', 'Two on a new line.'])
  expect(sentences('No stop here\nso it runs on.')).toEqual(['No stop here\nso it runs on.'])
  expect(sentences('Intro para\n\nSecond para.')).toEqual(['Intro para', 'Second para.'])
})

test('headings are skipped, a list ends a sentence, and a lead-in with a colon takes what follows', () => {
  expect(outline('## Summary\n\nThe deploy went through. Details below.')).toBe('The deploy went through.')
  expect(outline("Here's where it stands:\n- tests pass\n- deploy staged")).toBe("Here's where it stands: tests pass")
  expect(outline('')).toBe('')
  expect(outline('```\ncode only. Really.\n```')).toBe('')
})

test('markdown is stripped: code, bold, emphasis, wiki links, links, images, list marks', () => {
  expect(stripMarkdown('**Merged** the `fix` into [[Deploy steps|the runbook]] and [[State Register]].')).toBe(
    'Merged the fix into the runbook and State Register.',
  )
  expect(stripMarkdown('See [the docs](https://example.com/x) and ![chart](a.png), _now_ and *here*.')).toBe(
    'See the docs and chart, now and here.',
  )
  expect(stripMarkdown('- item one\n> quoted\n# Title')).toBe('item one quoted Title')
  // A snake_case name keeps its underscores.
  expect(stripMarkdown('Renamed my_var_name.')).toBe('Renamed my_var_name.')
})

test('a text ending on a question reads "asks: <question>" instead of its first sentence', () => {
  expect(outline('Rebuilt the index. Everything passes.\n\nShould I push it to main?')).toBe(
    'asks: Should I push it to main?',
  )
  expect(outline('Rebuilt the index. Want me to **deploy** it?')).toBe('asks: Want me to deploy it?')
  // A question earlier on, ending on a statement: the first sentence wins.
  expect(outline('Was it the cache? No, the config. Fixed it.')).toBe('Was it the cache?')
})

test('wrap trims to the width, at most n lines, ending in "…" when cut', () => {
  expect(wrap('one two three four five six', 9, 2)).toEqual(['one two', 'three…'])
  expect(wrap('short', 20, 2)).toEqual(['short'])
  expect(wrap('abcdefghijklmnop', 8, 1)).toEqual(['abcdefg…'])
  expect(wrap('', 20, 2)).toEqual([])
  for (const line of wrap('a fairly long sentence about where the session left off today', 20, 2)) {
    expect(line.length).toBeLessThan(21)
  }
})
