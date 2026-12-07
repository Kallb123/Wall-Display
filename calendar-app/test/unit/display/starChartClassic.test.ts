import { describe, expect, it } from 'vitest'
import { MIN_STAR_TILE } from '../../../app/utils/layouts'
import {
  CLASSIC_STAR_BASE_HEIGHT, CLASSIC_STAR_PADDING, STAR_BASE_HEIGHT, STAR_TITLE_HEIGHT,
  starHeaderHeight, starProgressArea, starTileHeight, starTileWidth, starWeekFits,
} from '../../../app/utils/starChart'

// The star chart's sizes in Classic (architecture §4.6a): ruled sections with no gap, a taller title, and no margin in a pane.

describe('Classic section sizes', () => {
  it('share the stage less the margin and the title, with no gaps', () => {
    expect(starTileHeight(1440, 1, 112, 'classic')).toBe(1440 - 2 * CLASSIC_STAR_PADDING - 112)
    expect(starTileWidth(2560, 3, 'classic')).toBe((2560 - 2 * CLASSIC_STAR_PADDING) / 3)
  })

  it('have no margin in a pane, so minimum cards give minimum sections', () => {
    expect(starTileWidth(3 * MIN_STAR_TILE.width, 3, 'classic', true)).toBe(MIN_STAR_TILE.width)
    expect(starTileHeight(MIN_STAR_TILE.height, 1, 0, 'classic', true)).toBe(MIN_STAR_TILE.height)
  })

  it('leave Soft as it was, pane or not', () => {
    expect(starTileHeight(1440, 2, 84, 'soft', true)).toBe(starTileHeight(1440, 2, 84))
    expect(starTileWidth(2560, 3, 'soft', true)).toBe(starTileWidth(2560, 3))
  })
})

describe('Classic title', () => {
  it('is 112px in landscape and 100px in portrait, with 64px more for a greeting', () => {
    expect(starHeaderHeight(true, 'classic', 'landscape')).toBe(112)
    expect(starHeaderHeight(true, 'classic', 'portrait')).toBe(100)
    expect(starHeaderHeight(true, 'classic', 'landscape', true)).toBe(176)
    expect(starHeaderHeight(true, 'classic', 'portrait', true)).toBe(164)
  })

  it('is nothing when hidden, and Soft keeps its 84px with no greeting', () => {
    expect(starHeaderHeight(false, 'classic', 'landscape', true)).toBe(0)
    expect(starHeaderHeight(true)).toBe(STAR_TITLE_HEIGHT)
    expect(starHeaderHeight(true, 'soft', 'portrait', true)).toBe(STAR_TITLE_HEIGHT)
  })
})

describe('Classic week strip and progress area', () => {
  it('needs 190px for head and progress and 302px with the week strip', () => {
    expect(CLASSIC_STAR_BASE_HEIGHT).toBe(190)
    expect(starWeekFits(301, 'classic')).toBe(false)
    expect(starWeekFits(302, 'classic')).toBe(true)
  })

  it('keeps Soft\'s 192 and 304', () => {
    expect(STAR_BASE_HEIGHT).toBe(192)
    expect(starWeekFits(303)).toBe(false)
    expect(starWeekFits(304, 'soft')).toBe(true)
  })

  it('gives a minimum section room for the icons of a goal of ten', () => {
    const area = starProgressArea(MIN_STAR_TILE.width, MIN_STAR_TILE.height, false, 'classic')
    expect(area.width).toBe(MIN_STAR_TILE.width - 40)
    expect(area.height).toBe(MIN_STAR_TILE.height - 2 - 40 - 84 - 16)
    expect(area.height).toBeGreaterThanOrEqual(48)
  })

  it('is Soft\'s area for Soft', () => {
    expect(starProgressArea(600, 400, true)).toEqual(starProgressArea(600, 400, true, 'soft'))
  })
})
