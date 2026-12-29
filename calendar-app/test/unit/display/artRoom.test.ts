import { describe, expect, it } from 'vitest'
import { columnsWithRoom, wrappedLines } from '../../../app/utils/artRoom'
import { dayGridFreeHeight } from '../../../app/utils/dayGrid'

const event = (display_title = 'Swimming') => ({ display_title, icon: null }) as never
const timed = (column: number, lane: number, title?: string) => ({ event: event(title), column, lane, initials: ['M'], people: [], time: '14:00' }) as never
const bar = (column: number, span: number, lane: number) => ({ event: event(), column, span, lane, initials: [], people: [] }) as never

/** A landscape month's week: four lanes and a little more. */
const room = (week: { bars?: never[], timed?: never[], more?: { column: number, lane: number, count: number }[] }, overrides = {}) =>
  columnsWithRoom({ week: { bars: [], timed: [], more: [], ...week }, spans: null, height: 180, tileWidth: 240, times: true, ...overrides })

describe('columnsWithRoom', () => {
  it('has room in every column of an empty week, however short it is', () => {
    expect([...room({}, { height: 20 })]).toEqual([0, 1, 2, 3, 4, 5, 6].map(column => [column, 0]))
  })

  it('goes by the height that is left, not the number of events', () => {
    const three = { timed: [timed(2, 0), timed(2, 1), timed(2, 2)] }
    expect(room({ timed: [timed(2, 0), timed(2, 1)] }).get(2)).toBe(2)
    expect(room(three).has(2)).toBe(false)
    expect(room(three, { height: 400 }).get(2)).toBe(3)
  })

  it('counts a bar in every column it crosses, from the lane it is on', () => {
    const columns = room({ bars: [bar(1, 2, 2)] })
    expect(columns.has(1)).toBe(false)
    expect(columns.has(2)).toBe(false)
    expect(columns.get(3)).toBe(0)
  })

  it('never has room under a "+N more"', () => {
    expect(room({ more: [{ column: 4, lane: 3, count: 2 }] }, { height: 2000 }).has(4)).toBe(false)
  })

  it('keeps the lanes a wrapped title needs, and not the ones a short one leaves', () => {
    const spans = { bars: [], timed: [3] }
    expect(room({ timed: [timed(0, 0, 'Swimming')] }, { spans }).get(0)).toBe(1)
    expect(room({ timed: [timed(0, 0, 'Swimming lesson at the big pool')] }, { spans }).has(0)).toBe(false)
  })
})

describe('wrappedLines', () => {
  it('is at least one line and at most three', () => {
    expect(wrappedLines('', 200, 20)).toBe(1)
    expect(wrappedLines('Swimming', 200, 20)).toBe(1)
    expect(wrappedLines('Swimming lesson at the pool', 200, 20)).toBe(2)
    expect(wrappedLines('x'.repeat(500), 200, 20)).toBe(3)
    expect(wrappedLines('Swimming', 0, 20)).toBe(3)
  })
})

describe('dayGridFreeHeight', () => {
  it('is what the head and the cards leave of a tile', () => {
    expect(dayGridFreeHeight(689, 0)).toBe(545)
    expect(dayGridFreeHeight(689, 2)).toBe(545 - 2 * 82)
    expect(dayGridFreeHeight(300, 1, 'soft', true)).toBe(300 - 20 - 54 - 39)
    expect(dayGridFreeHeight(300, 1, 'classic')).toBe(300 - 98 - 39)
    expect(dayGridFreeHeight(300, 1, 'classic', true)).toBe(300 - 67 - 39)
  })
})
