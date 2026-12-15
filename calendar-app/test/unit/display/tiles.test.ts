import { describe, expect, it } from 'vitest'
import { House, Trash2 } from 'lucide-vue-next'
import { TILE_ICONS, tileSchema } from '../../../shared/tiles'
import { MIN_TILES_FIT, TILE_ICON_COMPONENTS, largestFit, shownTiles } from '../../../app/utils/tiles'

// What the tiles pane draws (issue 73), and how it shrinks them to fit.

describe('shownTiles', () => {
  const tile = (input: Record<string, unknown>) => tileSchema.parse({ label: 'X', ...input })

  it('keeps the tiles that show, in order, with their icon, tint, scale and value', () => {
    const shown = shownTiles({
      tiles: [
        tile({ id: 'bins', entity_id: 'sensor.bins', icon: 'trash', colour: '#C67139', size: 'xl' }),
        tile({ id: 'off', entity_id: 'sensor.off', conditions: [{ type: 'state', is: ['on'] }] }),
        tile({ id: 'emoji', entity_id: 'sensor.e', icon: '🧺', size: 'xs' }),
      ],
      readings: { 'sensor.bins': { state: 'Thursday', unit: null, attributes: {}, stale: false } },
    }, new Date('2026-12-15T12:00:00Z'), 'Europe/London')

    expect(shown.map(t => t.id)).toEqual(['bins', 'emoji'])
    expect(shown[0]).toMatchObject({ icon: Trash2, colour: '#C67139', scale: 1.5, value: { text: 'Thursday' } })
    expect(shown[1]).toMatchObject({ icon: '🧺', colour: null, scale: 0.65 })
  })

  it('has a component for every named icon', () => {
    expect(Object.keys(TILE_ICON_COMPONENTS)).toEqual([...TILE_ICONS])
    expect(TILE_ICON_COMPONENTS.home).toBe(House)
  })
})

describe('largestFit', () => {
  it('is 1 when the tiles fit as they are, without searching', () => {
    const asked: number[] = []
    expect(largestFit((scale) => { asked.push(scale); return true })).toBe(1)
    expect(asked).toEqual([1])
  })

  it('finds the largest factor that fits, to within the search\'s steps', () => {
    const fit = largestFit(scale => scale <= 0.6)
    expect(fit).toBeLessThanOrEqual(0.6)
    expect(fit).toBeGreaterThan(0.6 - (1 - MIN_TILES_FIT) / 2 ** 8)
  })

  it('stops at the smallest factor when nothing fits', () => {
    expect(largestFit(() => false)).toBe(MIN_TILES_FIT)
    expect(largestFit(() => false, 0.5)).toBe(0.5)
  })
})
