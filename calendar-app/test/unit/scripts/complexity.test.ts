import { describe, expect, it } from 'vitest'
import { compare, MARKER, pairUp, report } from '../../../scripts/complexity-report.mjs'

function fn(name: string, cognitive: number, { cyclomatic = 1, file = 'app/a.ts' } = {}) {
  return { file, line: 1, names: name.split(' › '), cognitive, cyclomatic }
}

describe('compare', () => {
  it.each([
    ['a new function over the cognitive limit', [], [fn('a', 16)], true],
    ['a new function at the limits', [], [fn('a', 15, { cyclomatic: 20 })], false],
    ['a new function over the cyclomatic limit', [], [fn('a', 0, { cyclomatic: 21 })], true],
    ['a function that goes over the limit by a point', [fn('a', 15)], [fn('a', 16)], true],
    ['a function over the limit that grows a little', [fn('a', 40)], [fn('a', 42)], false],
    ['a function over the limit that grows a lot', [fn('a', 40)], [fn('a', 43)], true],
    ['a function over the limit that stays the same', [fn('a', 40)], [fn('a', 40)], false],
    ['a function over the limit that is split in two', [fn('a', 40)], [fn('a', 18), fn('b', 17)], false],
    ['growth spread over functions within the limit', [fn('a', 1), fn('b', 1)], [fn('a', 9), fn('b', 9)], true],
    ['many new small functions', [], Array.from({ length: 20 }, (_, i) => fn(`f${i}`, 5)), false],
    ['a removed function', [fn('a', 40)], [], false],
  ])('%s', (_, before, after, expected) => {
    expect(compare(before, after).isMoreComplex).toBe(expected)
  })
})

describe('pairUp', () => {
  it('keeps callbacks apart when another is added before them', () => {
    const before = [fn('watch() callback', 20)]
    const after = [fn('watch() callback', 2), fn('watch() callback', 20)]
    expect(pairUp(before, after)).toEqual([
      { before: before[0], after: after[1] },
      { before: null, after: after[0] },
    ])
  })

  it('follows a function to another file, or out of the one it was in', () => {
    const before = [fn('a', 20), fn('setup › b', 20)]
    const after = [fn('a', 21, { file: 'app/b.ts' }), fn('b', 21)]
    expect(pairUp(before, after)).toEqual([
      { before: before[0], after: after[0] },
      { before: before[1], after: after[1] },
    ])
  })

  it('does not take unnamed functions in different files for the same one', () => {
    const pairs = pairUp([fn('watch() callback', 1)], [fn('watch() callback', 2, { file: 'app/b.ts' })])
    expect(pairs.every(pair => pair.before === null || pair.after === null)).toBe(true)
  })
})

describe('report', () => {
  it('names the functions that are too complex', () => {
    const text = report(compare([fn('a', 10)], [fn('a', 18)]))
    expect(text).toMatch(new RegExp(`^${MARKER}\n`))
    expect(text).toContain('more complex')
    expect(text).toContain('| `a`<br>`app/a.ts:1` | 10 → 18 ⚠️ | 1 |')
  })

  it('says so when nothing changed', () => {
    expect(report(compare([], []))).toContain('No change')
    expect(report(compare([fn('a', 3)], [fn('a', 3)]))).toContain('No change')
  })

  it('keeps source text from breaking the table', () => {
    expect(report(compare([], [fn('a\n| `b`', 3)]))).toContain('`a \\| \'b\'`')
  })
})
