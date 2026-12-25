import { describe, expect, it } from 'vitest'
import {
  DAY_CARD_GAP, DAY_CARD_HEIGHT, DAY_GRID_GAP, DAY_GRID_PADDING, DAY_HEAD_GAP, DAY_HEAD_HEIGHT, DAY_MORE_HEIGHT, DAY_TILE_PADDING,
  dayGridCellItems, dayGridOverflowItems, dayTileHeight, compactFor, dayGridTopHeight, DAY_TITLE_HEIGHT, DAY_WEEKDAYS_HEIGHT, dayTileWidth,
} from '../../../app/utils/dayGrid'
import { MIN_DAY_TILE } from '../../../app/utils/layouts'
import { MAX_DAY_GRID_ROWS } from '../../../shared/layouts'

describe('dayTileHeight and dayTileWidth', () => {
  it('share the stage less the padding and the gaps', () => {
    expect(dayTileHeight(1440, 2)).toBe((1440 - 2 * DAY_GRID_PADDING - DAY_GRID_GAP) / 2)
    expect(dayTileWidth(2560, 4)).toBe((2560 - 2 * DAY_GRID_PADDING - 3 * DAY_GRID_GAP) / 4)
    expect(dayTileHeight(1440, 1)).toBe(1440 - 2 * DAY_GRID_PADDING)
  })

  it('are never negative', () => {
    expect(dayTileHeight(10, 6)).toBe(0)
    expect(dayTileWidth(10, 7)).toBe(0)
  })
})

describe('dayGridCellItems', () => {
  /** The height of a tile holding `n` lines exactly. */
  const holding = (n: number) => 2 * DAY_TILE_PADDING + DAY_HEAD_HEIGHT + DAY_HEAD_GAP + n * DAY_CARD_HEIGHT + (n - 1) * DAY_CARD_GAP

  it('counts the cards that fit under the head', () => {
    for (const n of [1, 2, 3, 6]) {
      expect(dayGridCellItems(holding(n))).toBe(n)
      expect(dayGridCellItems(holding(n) - 1)).toBe(Math.max(1, n - 1))
      expect(dayGridCellItems(holding(n) + DAY_CARD_HEIGHT)).toBe(n)
    }
  })

  it('is at least 1, even for a tile with no room', () => {
    expect(dayGridCellItems(0)).toBe(1)
    expect(dayGridCellItems(100)).toBe(1)
  })

  it('fits the cards, or the cards and the shorter "+N more" line, into the tile for every grid on both stages', () => {
    expect(DAY_MORE_HEIGHT).toBeLessThanOrEqual(DAY_CARD_HEIGHT)
    for (const stage of [1440, 2560]) {
      for (let rows = 1; rows <= MAX_DAY_GRID_ROWS; rows++) {
        const tile = dayTileHeight(stage, rows)
        const items = dayGridCellItems(tile)
        const used = 2 * DAY_TILE_PADDING + DAY_HEAD_HEIGHT + DAY_HEAD_GAP + items * DAY_CARD_HEIGHT + (items - 1) * DAY_CARD_GAP
        // Only a tile too short for a single card (paneFit never draws one shorter than MIN_DAY_TILE) may exceed itself, and then it clips.
        if (items > 1) expect(used).toBeLessThanOrEqual(tile)
      }
    }
  })
})

describe('a full month\'s compact tiles', () => {
  it('hold four lines on a landscape wall under the title and the weekdays, in either style', () => {
    const top = dayGridTopHeight({ show_dates_title: true, weekdays_on_top: true }, 7)
    for (const style of ['soft', 'classic'] as const) {
      expect(dayGridCellItems(dayTileHeight(1440 - top, 5, style), style, true)).toBeGreaterThanOrEqual(4)
      expect(dayGridOverflowItems(dayTileHeight(1440 - top, 5, style), style, true)).toBeGreaterThanOrEqual(3)
    }
  })

  it('stack the time under the title only where they are narrow and tall', () => {
    expect(compactFor(340, 240)).toBe(true)
    expect(compactFor(186, 460)).toBe('stacked')
    expect(compactFor(186, 240)).toBe(true)
    expect(dayGridCellItems(460, 'soft', 'stacked')).toBeLessThan(dayGridCellItems(460, 'soft', true))
    expect(dayGridOverflowItems(460, 'soft', 'stacked')).toBeGreaterThanOrEqual(5)
  })

  it('leaves room above for what is switched on, and for the weekdays only over seven columns', () => {
    expect(dayGridTopHeight(undefined, 7)).toBe(0)
    expect(dayGridTopHeight({ show_dates_title: true }, 4)).toBe(DAY_TITLE_HEIGHT)
    expect(dayGridTopHeight({ weekdays_on_top: true }, 7)).toBe(DAY_WEEKDAYS_HEIGHT)
    expect(dayGridTopHeight({ weekdays_on_top: true }, 4)).toBe(0)
  })
})

describe('dayGridOverflowItems', () => {
  /** The height of a tile holding `n` cards and the "+N more" line exactly. */
  const holding = (n: number) => 2 * DAY_TILE_PADDING + DAY_HEAD_HEIGHT + DAY_HEAD_GAP + n * (DAY_CARD_HEIGHT + DAY_CARD_GAP) + DAY_MORE_HEIGHT

  it('counts the cards that fit with the "+N more" line under them', () => {
    for (const n of [1, 2, 5]) {
      expect(dayGridOverflowItems(holding(n))).toBe(n)
      expect(dayGridOverflowItems(holding(n) - 1)).toBe(n - 1)
    }
  })

  it('is never more than the cards a tile holds without the line, nor less than 0', () => {
    for (let height = 0; height <= 2600; height += 7) {
      expect(dayGridOverflowItems(height)).toBeLessThanOrEqual(dayGridCellItems(height))
      expect(dayGridOverflowItems(height)).toBeGreaterThanOrEqual(0)
    }
  })

  it('keeps one card beside the line in the smallest tile drawn', () => {
    expect(dayGridOverflowItems(MIN_DAY_TILE.height)).toBe(1)
  })
})
