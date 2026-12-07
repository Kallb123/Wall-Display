import { describe, expect, it } from 'vitest'
import {
  CLASSIC_DAY_HEAD_HEIGHT, CLASSIC_DAY_LINE_GAP, CLASSIC_DAY_LINE_HEIGHT, CLASSIC_DAY_MORE_HEIGHT, CLASSIC_DAY_PADDING,
  dayGridCellItems, dayGridOverflowItems, dayTileHeight, dayTileWidth,
} from '../../../app/utils/dayGrid'
import { MIN_DAY_TILE } from '../../../app/utils/layouts'

// The day grid's sizes in Classic (architecture §4.6a): ruled cells with no gap, 34px lines, and no margin in a pane.

describe('Classic tile sizes', () => {
  it('share the stage less the margin, with no gaps', () => {
    expect(dayTileHeight(1440, 2, 'classic')).toBe((1440 - 2 * CLASSIC_DAY_PADDING) / 2)
    expect(dayTileWidth(2560, 7, 'classic')).toBe((2560 - 2 * CLASSIC_DAY_PADDING) / 7)
  })

  it('have no margin in a pane, so a pane of minimum tiles gives minimum tiles', () => {
    expect(dayTileHeight(2 * MIN_DAY_TILE.height, 2, 'classic', true)).toBe(MIN_DAY_TILE.height)
    expect(dayTileWidth(4 * MIN_DAY_TILE.width, 4, 'classic', true)).toBe(MIN_DAY_TILE.width)
  })

  it('leave Soft as it was, pane or not', () => {
    expect(dayTileHeight(1440, 2, 'soft', true)).toBe(dayTileHeight(1440, 2))
    expect(dayTileWidth(2560, 4, 'soft', true)).toBe(dayTileWidth(2560, 4))
  })
})

describe('Classic capacity', () => {
  it('is floor((height - 98 + 5) / 39) lines, at least one', () => {
    expect(CLASSIC_DAY_HEAD_HEIGHT).toBe(98)
    expect(dayGridCellItems(696, 'classic')).toBe(Math.floor((696 - 98 + 5) / 39))
    expect(dayGridCellItems(MIN_DAY_TILE.height, 'classic')).toBe(4)
    expect(dayGridCellItems(10, 'classic')).toBe(1)
  })

  it('holds about twice the lines of Soft in the same tile, and Soft is as it was', () => {
    expect(dayGridCellItems(696, 'classic')).toBeGreaterThanOrEqual(2 * dayGridCellItems(696) - 1)
    expect(dayGridCellItems(696)).toBe(dayGridCellItems(696, 'soft'))
    expect(dayGridOverflowItems(696)).toBe(dayGridOverflowItems(696, 'soft'))
  })

  it('shows as many events above "+N more" as fit with the line under them', () => {
    expect(dayGridOverflowItems(MIN_DAY_TILE.height, 'classic')).toBe(3)
    for (let height = 100; height < 900; height += 7) {
      const lines = dayGridCellItems(height, 'classic')
      const shown = dayGridOverflowItems(height, 'classic')
      expect(shown).toBeLessThanOrEqual(lines)
      expect(shown).toBeGreaterThanOrEqual(lines - 1)
      // The events and the "+N more" line fit under the head.
      if (shown > 0) {
        const used = shown * (CLASSIC_DAY_LINE_HEIGHT + CLASSIC_DAY_LINE_GAP) + CLASSIC_DAY_MORE_HEIGHT
        expect(CLASSIC_DAY_HEAD_HEIGHT + used).toBeLessThanOrEqual(height)
      }
    }
  })
})
