import { describe, expect, it } from 'vitest'
import { dateSlide } from '../../../app/utils/calendarMotion'
import type { DateBox } from '../../../app/utils/calendarMotion'
import { addDays } from '../../../shared/dates'

/** A grid of days from `first`, 100×50 px each with a 10 px gap. */
const grid = (first: string, rows: number, columns: number): DateBox[] => Array.from({ length: rows * columns }, (_, index) => ({
  date: addDays(first, index),
  x: (index % columns) * 110,
  y: Math.floor(index / columns) * 60,
  width: 100,
  height: 50,
}))

const box = (rows: number, columns: number, axis: 'x' | 'y') => ({ width: columns * 110 - 10, height: rows * 60 - 10, gap: 10, axis })
const none = { top: 0, right: 0, bottom: 0, left: 0 }

describe('dateSlide', () => {
  it('stays put while the first date is the same, or there are no dates', () => {
    expect(dateSlide(grid('2026-10-26', 4, 7), grid('2026-10-26', 4, 7), box(4, 7, 'y'))).toBeNull()
    expect(dateSlide([], grid('2026-10-26', 4, 7), box(4, 7, 'y'))).toBeNull()
    expect(dateSlide(grid('2026-10-26', 4, 7), [], box(4, 7, 'y'))).toBeNull()
  })

  it('rolls a grid of weeks by a row, and cuts the leaving dates down to the week that goes', () => {
    expect(dateSlide(grid('2026-10-26', 4, 7), grid('2026-11-02', 4, 7), box(4, 7, 'y')))
      .toEqual({ x: 0, y: -60, clip: { ...none, bottom: 230 - 60 } })
    expect(dateSlide(grid('2026-11-02', 4, 7), grid('2026-10-26', 4, 7), box(4, 7, 'y')))
      .toEqual({ x: 0, y: 60, clip: { ...none, top: 170 } })
  })

  it('rolls a single row by a day, sideways', () => {
    expect(dateSlide(grid('2026-10-26', 1, 5), grid('2026-10-27', 1, 5), box(1, 5, 'x')))
      .toEqual({ x: -110, y: 0, clip: { ...none, right: 540 - 110 } })
    expect(dateSlide(grid('2026-10-27', 1, 5), grid('2026-10-26', 1, 5), box(1, 5, 'x')))
      .toEqual({ x: 110, y: 0, clip: { ...none, left: 430 } })
  })

  it('allows for offsets that are rounded to a px', () => {
    const after = grid('2026-11-02', 4, 7).map((day, index) => ({ ...day, y: day.y + index % 2 }))
    expect(dateSlide(grid('2026-10-26', 4, 7), after, box(4, 7, 'y'))?.y).toBe(-60)
  })

  it('swaps the whole box when no date is in both', () => {
    expect(dateSlide(grid('2026-10-26', 1, 7), grid('2026-11-02', 1, 7), box(1, 7, 'x'))).toEqual({ x: -770, y: 0, clip: none })
    expect(dateSlide(grid('2026-11-02', 1, 7), grid('2026-10-26', 1, 7), box(1, 7, 'x'))).toEqual({ x: 770, y: 0, clip: none })
    expect(dateSlide(grid('2026-10-26', 7, 1), grid('2026-11-02', 7, 1), box(7, 1, 'y'))).toEqual({ x: 0, y: -420, clip: none })
  })

  it('goes by the earliest date, wherever it is drawn', () => {
    // November's 30th is folded into the first cell of its grid, and is the first cell of December's too.
    const november = grid('2026-10-26', 5, 7).map((day, index) => index === 0 ? { ...day, date: '2026-11-30' } : day)
    expect(dateSlide(november, grid('2026-11-30', 5, 7), box(5, 7, 'y'))).toEqual({ x: 0, y: -300, clip: none })
    expect(dateSlide(grid('2026-11-30', 5, 7), november, box(5, 7, 'y'))).toEqual({ x: 0, y: 300, clip: none })
  })

  it('swaps the whole box when the dates do not move as one, as when a day wraps to the row above', () => {
    expect(dateSlide(grid('2026-10-26', 3, 5), grid('2026-10-27', 3, 5), box(3, 5, 'y'))).toEqual({ x: 0, y: -180, clip: none })
    expect(dateSlide(grid('2026-10-26', 3, 5), grid('2026-11-02', 3, 5), box(3, 5, 'y'))).toEqual({ x: 0, y: -180, clip: none })
  })
})
