import { describe, expect, it } from 'vitest'
import { House, Trash2 } from 'lucide-vue-next'
import { DEFAULT_PANE_OPTIONS } from '../../../shared/layouts'
import { TILE_ICONS, tileSchema } from '../../../shared/tiles'
import { MIN_TILES_FIT, PLAIN_TILE_LOOK, TILE_ICON_COMPONENTS, largestFit, shownTiles, tileLookOf } from '../../../app/utils/tiles'

// What the tiles pane draws (issue 73), and how it shrinks them to fit.

describe('shownTiles', () => {
  const tile = (input: Record<string, unknown>) => tileSchema.parse({ label: 'X', ...input })

  it('keeps the tiles that show, in order, with their icon, tint and value', () => {
    const shown = shownTiles({
      tiles: [
        tile({ id: 'bins', entity_id: 'sensor.bins', icon: 'trash', colour: '#C67139' }),
        tile({ id: 'off', entity_id: 'sensor.off', conditions: [{ type: 'state', is: ['on'] }] }),
        tile({ id: 'emoji', entity_id: 'sensor.e', icon: '🧺' }),
      ],
      readings: { 'sensor.bins': { state: 'Thursday', unit: null, attributes: {}, stale: false } },
    }, new Date('2026-12-15T12:00:00Z'), 'Europe/London')

    expect(shown.map(t => t.id)).toEqual(['bins', 'emoji'])
    expect(shown[0]).toMatchObject({ icon: Trash2, colour: '#C67139', value: { text: 'Thursday' } })
    expect(shown[1]).toMatchObject({ icon: '🧺', colour: null })
  })

  it('has a component for every named icon', () => {
    expect(Object.keys(TILE_ICON_COMPONENTS)).toEqual([...TILE_ICONS])
    expect(TILE_ICON_COMPONENTS.home).toBe(House)
  })
})

describe('tileLookOf', () => {
  it('draws every tile plain when the layout sets nothing', () => {
    expect(tileLookOf(DEFAULT_PANE_OPTIONS, 'bins')).toEqual(PLAIN_TILE_LOOK)
  })

  it('draws a tile at the pane\'s size, or its own, with its own opacities', () => {
    const options = {
      ...DEFAULT_PANE_OPTIONS,
      tile_size: 's' as const,
      background_opacity: 0,
      foreground_opacity: 50,
      tile_styles: { bins: { size: 'xl' as const, background_opacity: 40 }, door: { foreground_opacity: 75 } },
    }
    expect(tileLookOf(options, 'bins')).toEqual({ scale: 1.5, background: 0.4, foreground: 1, card: 'theme' })
    expect(tileLookOf(options, 'door')).toEqual({ scale: 0.8, background: 1, foreground: 0.75, card: 'theme' })
    // The pane's own background and foreground are drawn by the pane, not each card.
    expect(tileLookOf(options, 'other')).toEqual({ scale: 0.8, background: 1, foreground: 1, card: 'theme' })
  })

  it('draws every card of the pane on glass when the layout says so', () => {
    const options = { ...DEFAULT_PANE_OPTIONS, card_style: 'glass' as const, tile_styles: { bins: { size: 'xl' as const } } }
    expect(tileLookOf(options, 'bins').card).toBe('glass')
    expect(tileLookOf(options, 'other').card).toBe('glass')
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
