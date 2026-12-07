import { describe, expect, it } from 'vitest'
import { classicHeadBarEnds, classicHeadBarShape, classicPartsCapacity, classicPartsCellItems, classicPartsHeadItems, classicPartsRowHeight } from '../../../app/utils/weekPartsClassic'
import type { ClassicPartsBox } from '../../../app/utils/weekPartsClassic'

// How many lines a Classic week-by-part-of-day cell and head hold in a box
// (PR 5.7b, architecture §4.6a). The stage holds Soft's four lines and two bars
// (eight lines in portrait); the design minimum, 1700×1000, holds two lines and one bar.

const box = (height: number, extra: Partial<ClassicPartsBox> = {}): ClassicPartsBox => ({ height, portrait: false, showTitle: true, greeting: false, ...extra })

describe('classicPartsRowHeight', () => {
  it('is about 170px on the 2560×1440 stage and 108px at 1700×1000', () => {
    expect(classicPartsRowHeight(box(1440))).toBeCloseTo(170.7, 0)
    expect(classicPartsRowHeight(box(1000))).toBeCloseTo(107.9, 0)
  })

  it('gains the title\'s room when the title is hidden, and loses a greeting\'s line when there is one', () => {
    expect(classicPartsRowHeight(box(1440, { showTitle: false }))).toBeGreaterThan(classicPartsRowHeight(box(1440)))
    expect(classicPartsRowHeight(box(1440, { greeting: true }))).toBeLessThan(classicPartsRowHeight(box(1440)))
  })
})

describe('classicPartsCapacity', () => {
  it('holds four lines and two bars on the landscape stage, as Soft does', () => {
    expect(classicPartsCapacity(box(1440))).toEqual({ cellItems: 4, headItems: 2 })
  })

  it('still holds four lines with a takeover\'s greeting under the title', () => {
    expect(classicPartsCapacity(box(1440, { greeting: true }))).toEqual({ cellItems: 4, headItems: 2 })
  })

  it('holds eight lines and two bars on the portrait stage, as Soft does', () => {
    expect(classicPartsCapacity(box(2560, { portrait: true }))).toEqual({ cellItems: 8, headItems: 2 })
  })

  it('holds two lines and one bar at the design minimum, 1700×1000 (mock 6n)', () => {
    expect(classicPartsCapacity(box(1000))).toEqual({ cellItems: 2, headItems: 1 })
  })

  it('never holds fewer than one line and one bar, nor more than the stage\'s counts', () => {
    expect(classicPartsCapacity(box(300))).toEqual({ cellItems: 1, headItems: 1 })
    expect(classicPartsCellItems(2000, false)).toBe(4)
    expect(classicPartsCellItems(2000, true)).toBe(8)
    expect(classicPartsHeadItems(2000)).toBe(2)
  })

  it('counts a line as 34px after a cell\'s 24px of margin and rule', () => {
    expect(classicPartsCellItems(24 + 34 * 3, true)).toBe(3)
    expect(classicPartsCellItems(24 + 34 * 3 - 1, true)).toBe(2)
  })
})

describe('head bars', () => {
  it('are round where an event starts or ends that day and square where it carries on', () => {
    const span = { first: '2026-10-26', last: '2026-10-28' }
    expect(classicHeadBarEnds(span, '2026-10-26')).toEqual({ roundStart: true, roundEnd: false })
    expect(classicHeadBarEnds(span, '2026-10-27')).toEqual({ roundStart: false, roundEnd: false })
    expect(classicHeadBarEnds(span, '2026-10-28')).toEqual({ roundStart: false, roundEnd: true })
  })

  it('have 8px square ends, and round ends inset from the head\'s edge', () => {
    expect(classicHeadBarShape({ roundStart: true, roundEnd: false })).toEqual({ borderRadius: '999px 8px 8px 999px', margin: '0 0 0 8px' })
    expect(classicHeadBarShape({ roundStart: false, roundEnd: true })).toEqual({ borderRadius: '8px 999px 999px 8px', margin: '0 8px 0 0' })
  })
})
