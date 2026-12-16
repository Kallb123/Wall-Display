import { describe, expect, it } from 'vitest'
import { customLayoutInputSchema, MAX_PANE_TILE_IDS } from '../../../shared/layouts'
import type { CustomLayout, CustomLayoutInput, LayoutOptions } from '../../../shared/layouts'
import { MAX_TILES } from '../../../shared/tiles'
import { layoutsByTile, layoutsChoosingTile, layoutWithoutTile, unknownChosenTile } from '../../../server/tiles/layouts'
import { chosenTiles } from '../../../app/utils/tiles'
import { setPaneTiles, togglePaneTile } from '../../../app/utils/layoutEditor'

// A layout's Tiles pane choosing which tiles it draws: the `tile_ids` pane
// option in the schema, the server's ties between layouts and tiles, the
// editor's setters and the wall's filter.

const STAMP = '2026-12-01T10:00:00.000Z'
const arrangement = (component: 'tiles' | 'week') => ({ rows: [{ size: 1, panes: [{ component, size: 1 }] }] })
const body = (options: LayoutOptions = {}, component: 'tiles' | 'week' = 'tiles'): CustomLayoutInput =>
  ({ name: 'Kitchen', landscape: arrangement(component), portrait: arrangement(component), options, photo_feed: null })
const saved = (id: string, name: string, tileIds?: string[]): CustomLayout =>
  ({ ...body(tileIds ? { tiles: { tile_ids: tileIds } } : {}), id, name, created_at: STAMP, updated_at: STAMP })

const problem = (input: unknown) => {
  const parsed = customLayoutInputSchema.safeParse(input)
  return parsed.success ? null : `${parsed.error.issues[0]!.path.join('.')}: ${parsed.error.issues[0]!.message}`
}

describe('the tile_ids pane option', () => {
  it('may be set on a Tiles pane only, to tiles there are once each', () => {
    expect(problem(body({ tiles: { tile_ids: ['outside', 'bins'] } }))).toBeNull()
    expect(problem(body({ week: { tile_ids: ['outside'] } }, 'week'))).toBe('options.week.tile_ids: must not be set on a week pane')
    expect(problem(body({ tiles: { tile_ids: [] } }))).toBe('options.tiles.tile_ids: must choose at least one tile (or be left out for every tile)')
    expect(problem(body({ tiles: { tile_ids: ['a', 'a'] } }))).toBe('options.tiles.tile_ids: must not choose a tile twice')
    expect(problem(body({ tiles: { tile_ids: ['Not an id'] } }))).toBe('options.tiles.tile_ids.0: must be tile ids')
  })

  it('can choose as many tiles as there can be', () => {
    expect(MAX_PANE_TILE_IDS).toBe(MAX_TILES)
  })
})

describe('layouts and tiles on the server', () => {
  const layouts = [saved('kitchen', 'Kitchen', ['outside', 'bins']), saved('hall', 'Hall', ['outside']), saved('all', 'All')]

  it('finds a chosen tile there is not', () => {
    expect(unknownChosenTile(body({ tiles: { tile_ids: ['outside', 'garage'] } }), ['outside', 'bins'])).toBe('garage')
    expect(unknownChosenTile(body(), [])).toBeUndefined()
  })

  it('finds the layouts that chose a tile, and whether it is the only one', () => {
    expect(layoutsChoosingTile(layouts, 'outside').map(({ layout, only }) => [layout.id, only])).toEqual([['kitchen', false], ['hall', true]])
    expect(layoutsChoosingTile(layouts, 'washing')).toEqual([])
    expect(layoutsByTile(layouts)).toEqual({ outside: ['Kitchen', 'Hall'], bins: ['Kitchen'] })
  })

  it('takes a tile out of a layout\'s choice, leaving the layout as it was otherwise', () => {
    const next = layoutWithoutTile(layouts[0]!, 'outside')
    expect(next).toEqual({ ...body({ tiles: { tile_ids: ['bins'] } }), name: 'Kitchen' })
    expect(layouts[0]!.options.tiles!.tile_ids).toEqual(['outside', 'bins'])
  })
})

describe('the editor\'s choice of tiles', () => {
  const order = ['outside', 'washing', 'bins']

  it('keeps a choice in the Tiles tab\'s order, and drops it for every tile', () => {
    let input = setPaneTiles(body(), [])
    expect(input.options).toEqual({ tiles: { tile_ids: [] } })
    input = togglePaneTile(input, 'bins', order)
    input = togglePaneTile(input, 'outside', order)
    expect(input.options).toEqual({ tiles: { tile_ids: ['outside', 'bins'] } })
    input = togglePaneTile(input, 'bins', order)
    expect(input.options).toEqual({ tiles: { tile_ids: ['outside'] } })
    expect(setPaneTiles(input, null).options).toEqual({})
  })

  it('changes nothing on a layout with no Tiles pane, or when the choice is the same', () => {
    const week = body({}, 'week')
    expect(setPaneTiles(week, ['outside'])).toBe(week)
    const chosen = body({ tiles: { tile_ids: ['outside'] } })
    expect(setPaneTiles(chosen, ['outside'])).toBe(chosen)
  })
})

describe('the wall\'s filter', () => {
  const wall = {
    tiles: ['outside', 'washing', 'bins'].map(id => ({ id, label: id, entity_id: `sensor.${id}`, size: 'm' as const, conditions: [] })),
    readings: { 'sensor.outside': { state: '3', unit: null, attributes: {}, stale: false } },
  }

  it('keeps every tile for no choice, and the chosen ones in their own order for one', () => {
    expect(chosenTiles(wall, null)).toBe(wall)
    expect(chosenTiles(wall, ['bins', 'outside', 'gone']).tiles.map(tile => tile.id)).toEqual(['outside', 'bins'])
    expect(chosenTiles(wall, ['bins']).readings).toBe(wall.readings)
  })
})
