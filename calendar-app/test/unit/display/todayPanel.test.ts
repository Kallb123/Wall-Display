import { describe, expect, it } from 'vitest'
import { fitTodayDays, todayIsWide, todayRoom } from '../../../app/utils/todayPanel'

// How many days and rows the Today panel has room for (architecture §4.8c). The
// heights are the month's pieces', in stage px.

describe('todayIsWide', () => {
  it('puts the days beside the date only in a pane much wider than it is tall', () => {
    expect(todayIsWide({ width: 1440, height: 640 })).toBe(true)
    expect(todayIsWide({ width: 740, height: 1440 })).toBe(false)
    expect(todayIsWide({ width: 1000, height: 900 })).toBe(false)
  })
})

describe('todayRoom', () => {
  const base = { style: 'soft', pane: true, greeting: null, card: null } as const

  it('leaves the date its height when stacked, and its column when wide', () => {
    const stacked = todayRoom({ ...base, stage: { width: 800, height: 1440 } })
    expect(stacked.width).toBe(800 - 48 - 96)
    const wide = todayRoom({ ...base, stage: { width: 1440, height: 640 } })
    expect(wide.height).toBe(640 - 48 - 88)
    expect(wide.width).toBeLessThan(1440 / 2 + 100)
  })

  it('gives Classic all of it without a weather card, and takes room for a greeting', () => {
    const stage = { width: 800, height: 1440 }
    expect(todayRoom({ ...base, style: 'classic', stage })).toEqual({ width: 752, height: 1392 })
    expect(todayRoom({ ...base, style: 'classic', stage, greeting: 'Happy Halloween!' }).height).toBeLessThan(1392 - 56)
  })
})

describe('fitTodayDays', () => {
  const stacked = { style: 'soft', wide: false } as const

  it('gives every day its events where there is room, and a row to a day with none', () => {
    expect(fitTodayDays([5, 0, 3, 1], { width: 600, height: 2000 }, stacked)).toEqual([5, 1, 3, 1])
  })

  it('gives up later days before the first ones get short, and what is left over to today first', () => {
    // Two days of three rows are 2 * 190 + 30.
    expect(fitTodayDays([9, 9, 9], { width: 600, height: 410 }, stacked)).toEqual([3, 3])
    expect(fitTodayDays([9, 9, 9], { width: 600, height: 460 }, stacked)).toEqual([4, 3])
    expect(fitTodayDays([4, 9, 9], { width: 600, height: 560 }, stacked)).toEqual([4, 5])
  })

  it('always has today', () => {
    expect(fitTodayDays([4, 4], { width: 600, height: 50 }, stacked)).toHaveLength(1)
    expect(fitTodayDays([4, 4], { width: 100, height: 50 }, { style: 'classic', wide: true })).toEqual([1])
  })

  it('puts as many days side by side as the width holds, each with the whole height', () => {
    expect(fitTodayDays([1, 9, 0, 2], { width: 1300, height: 500 }, { style: 'soft', wide: true })).toEqual([9, 9, 9])
    // Coloured rows are taller.
    expect(fitTodayDays([1], { width: 1300, height: 500 }, { style: 'soft', wide: true, filled: true })).toEqual([8])
  })
})
