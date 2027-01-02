import { describe, expect, it } from 'vitest'
import { customLayoutInputSchema, layoutShowsCalendar, layoutSummary, MAX_PANE_TILE_IDS, tilesChosenElsewhere } from '../../../shared/layouts'
import type { CustomLayout, CustomLayoutInput, LayoutOptions } from '../../../shared/layouts'
import { MAX_TILES } from '../../../shared/tiles'
import { layoutsByTile, layoutsChoosingTile, layoutWithoutTile, unknownChosenTile } from '../../../server/tiles/layouts'
import { chosenTiles } from '../../../app/utils/tiles'
import { offeredComponents, setPaneCardStyle, setPaneTiles, setPaneTileStyle, setPaneTilesLook, tileSizeNote, togglePaneTile } from '../../../app/utils/layoutEditor'

// A layout's Tiles pane choosing which tiles it draws, and how it draws them:
// the `tile_ids` and style pane options in the schema, the server's ties
// between layouts and tiles, the editor's setters and the wall's filter.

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

describe('the Tiles pane\'s style options', () => {
  it('take a size, and whole percentages for the opacities, of the pane and of each tile', () => {
    expect(problem(body({ tiles: { tile_size: 'xl', background_opacity: 0, foreground_opacity: 85, tile_styles: { bins: { size: 's', background_opacity: 40, foreground_opacity: 100 } } } }))).toBeNull()
    expect(problem(body({ tiles: { tile_size: 'huge' as never } }))).toBe('options.tiles.tile_size: must be xxs, xs, s, m, l, xl or xxl')
    expect(problem(body({ tiles: { background_opacity: 101 } }))).toBe('options.tiles.background_opacity: must be from 0 to 100')
    expect(problem(body({ tiles: { foreground_opacity: 12.5 } }))).toBe('options.tiles.foreground_opacity: must be a whole number')
    expect(problem(body({ tiles: { tile_styles: { bins: { foreground_opacity: -1 } } } }))).toBe('options.tiles.tile_styles.bins.foreground_opacity: must be from 0 to 100')
    expect(problem(body({ tiles: { tile_styles: { bins: { colour: 'red' } as never } } }))).toMatch(/^options\.tiles\.tile_styles\.bins/)
    expect(problem(body({ tiles: { tile_styles: { 'Not an id': {} } } }))).toMatch(/^options\.tiles\.tile_styles/)
  })

  it('may be set on a Tiles pane only', () => {
    expect(problem(body({ week: { tile_size: 'l' } }, 'week'))).toBe('options.week.tile_size: must not be set on a week pane')
    expect(problem(body({ week: { background_opacity: 50 } }, 'week'))).toBe('options.week.background_opacity: must not be set on a week pane')
    expect(problem(body({ week: { tile_styles: {} } }, 'week'))).toBe('options.week.tile_styles: must not be set on a week pane')
  })
})

describe('layouts and tiles on the server', () => {
  const layouts = [saved('kitchen', 'Kitchen', ['outside', 'bins']), saved('hall', 'Hall', ['outside']), saved('all', 'All')]

  it('finds a chosen or styled tile there is not', () => {
    expect(unknownChosenTile(body({ tiles: { tile_ids: ['outside', 'garage'] } }), ['outside', 'bins'])).toEqual({ id: 'garage', pane: 'tiles', key: 'tile_ids' })
    expect(unknownChosenTile(body({ tiles: { tile_styles: { bins: { size: 'l' }, shed: { size: 's' } } } }), ['outside', 'bins'])).toEqual({ id: 'shed', pane: 'tiles', key: 'tile_styles' })
    expect(unknownChosenTile(body(), [])).toBeUndefined()
  })

  it('finds the layouts that chose a tile, and whether it is the only one', () => {
    expect(layoutsChoosingTile(layouts, 'outside').map(({ layout, only }) => [layout.id, only])).toEqual([['kitchen', false], ['hall', true]])
    expect(layoutsChoosingTile(layouts, 'washing')).toEqual([])
    expect(layoutsByTile(layouts)).toEqual({ outside: ['Kitchen', 'Hall'], bins: ['Kitchen'] })
  })

  it('counts a layout that only styles a tile as using it, but never as its only tile', () => {
    const styling = { ...saved('styled', 'Styled'), options: { tiles: { tile_styles: { washing: { size: 'l' as const } } } } }
    expect(layoutsChoosingTile([styling], 'washing').map(({ layout, only }) => [layout.id, only])).toEqual([['styled', false]])
  })

  it('takes a tile out of a layout\'s styles, and drops the styles once none is left', () => {
    const styling = { ...saved('styled', 'Styled'), options: { tiles: { tile_size: 's' as const, tile_styles: { washing: { size: 'l' as const }, bins: { background_opacity: 0 } } } } }
    expect(layoutWithoutTile(styling, 'washing').options).toEqual({ tiles: { tile_size: 's', tile_styles: { bins: { background_opacity: 0 } } } })
    expect(layoutWithoutTile({ ...styling, options: layoutWithoutTile(styling, 'washing').options }, 'bins').options).toEqual({ tiles: { tile_size: 's' } })
  })

  it('takes a tile out of a layout\'s choice, leaving the layout as it was otherwise', () => {
    const next = layoutWithoutTile(layouts[0]!, 'outside')
    expect(next).toEqual({ ...body({ tiles: { tile_ids: ['bins'] } }), name: 'Kitchen' })
    expect(layouts[0]!.options.tiles!.tile_ids).toEqual(['outside', 'bins'])
  })
})

describe('the editor\'s choice of tiles', () => {
  const order = ['outside', 'washing', 'bins']

  it('keeps a choice in the tile list\'s order, and drops it for every tile', () => {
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

describe('the editor\'s look of the tiles', () => {
  it('keeps only what differs from the defaults for the pane', () => {
    let input = setPaneTilesLook(body(), 'tile_size', 'l')
    input = setPaneTilesLook(input, 'background_opacity', 0)
    expect(input.options).toEqual({ tiles: { tile_size: 'l', background_opacity: 0 } })
    input = setPaneTilesLook(input, 'tile_size', 'm')
    input = setPaneTilesLook(input, 'background_opacity', 100)
    expect(input.options).toEqual({})
    expect(setPaneTilesLook(input, 'foreground_opacity', 100)).toBe(input)
  })

  it('keeps a tile\'s own size and opacities, and drops a tile left with none', () => {
    let input = setPaneTileStyle(body(), 'bins', 'size', 'xl')
    input = setPaneTileStyle(input, 'bins', 'background_opacity', 40)
    input = setPaneTileStyle(input, 'door', 'foreground_opacity', 75)
    expect(input.options).toEqual({ tiles: { tile_styles: { bins: { size: 'xl', background_opacity: 40 }, door: { foreground_opacity: 75 } } } })
    input = setPaneTileStyle(input, 'bins', 'size', null)
    input = setPaneTileStyle(input, 'door', 'foreground_opacity', 100)
    expect(input.options).toEqual({ tiles: { tile_styles: { bins: { background_opacity: 40 } } } })
    input = setPaneTileStyle(input, 'bins', 'background_opacity', 100)
    expect(input.options).toEqual({})
  })

  it('changes nothing on a layout with no Tiles pane', () => {
    const week = body({}, 'week')
    expect(setPaneTilesLook(week, 'tile_size', 'l')).toBe(week)
    expect(setPaneTileStyle(week, 'bins', 'size', 'l')).toBe(week)
  })

  it('says how big a size is', () => {
    expect(tileSizeNote('m')).toBe('The middle size.')
    expect(tileSizeNote('xl')).toBe('150% of the middle size.')
  })
})

describe('the wall\'s filter', () => {
  const wall = {
    tiles: ['outside', 'washing', 'bins'].map(id => ({ id, label: id, entity_id: `sensor.${id}`, conditions: [] })),
    readings: { 'sensor.outside': { state: '3', unit: null, attributes: {}, stale: false } },
  }

  it('keeps every tile for no choice, and the chosen ones in their own order for one', () => {
    expect(chosenTiles(wall, null)).toBe(wall)
    expect(chosenTiles(wall, ['bins', 'outside', 'gone']).tiles.map(tile => tile.id)).toEqual(['outside', 'bins'])
    expect(chosenTiles(wall, ['bins']).readings).toBe(wall.readings)
  })
})

describe('several Tiles panes', () => {
  /** A layout with two Tiles panes side by side. */
  const two = (options: LayoutOptions = {}): CustomLayoutInput => {
    const both = { rows: [{ size: 1, panes: [{ component: 'tiles' as const, size: 1 }, { component: 'tiles_2' as const, size: 1 }] }] }
    return { name: 'Two', landscape: both, portrait: both, options, photo_feed: null }
  }
  const stored = (options: LayoutOptions, extra: Partial<CustomLayout> = {}): CustomLayout => ({ ...two(options), photo_feed: null, id: 'two', created_at: STAMP, updated_at: STAMP, ...extra })

  it('each take the tile options, each pane once', () => {
    expect(problem(two({ tiles: { tile_ids: ['bins'] }, tiles_2: { tile_ids: ['song'], tile_size: 'l', card_style: 'glass' } }))).toBeNull()
    expect(problem(two({ tiles_2: { show_title: true } }))).toBe('options.tiles_2.show_title: must not be set on a tiles_2 pane')
    expect(problem(body({ tiles_2: { tile_ids: ['song'] } }))).toBe('options.tiles_2: must not be set when the layout does not show a tiles_2 pane')
    const twice = { rows: [{ size: 1, panes: [{ component: 'tiles_2' as const, size: 1 }, { component: 'tiles_2' as const, size: 1 }] }] }
    expect(problem({ ...two(), landscape: twice, portrait: twice })).toMatch(/must not be used twice/)
    expect(layoutShowsCalendar(layoutSummary(stored({})))).toBe(false)
  })

  it('leave what another pane chose to it, unless they chose their own', () => {
    const layout = two({ tiles_2: { tile_ids: ['song'] } })
    expect(tilesChosenElsewhere(layout, 'tiles')).toEqual(['song'])
    expect(tilesChosenElsewhere(layout, 'tiles_2')).toEqual([])
    const wall = { tiles: ['outside', 'song'].map(id => ({ id, label: id, entity_id: 'sensor.a', conditions: [] })), readings: {} }
    expect(chosenTiles(wall, null, ['song']).tiles.map(tile => tile.id)).toEqual(['outside'])
    expect(chosenTiles(wall, ['song'], ['song']).tiles.map(tile => tile.id)).toEqual(['song'])
  })

  it('are all looked at when a tile is checked, listed or deleted', () => {
    const layout = stored({ tiles: { tile_ids: ['bins', 'song'] }, tiles_2: { tile_ids: ['song'], tile_styles: { shed: { size: 's' } } } }, { fonts: { clock: 'system' as never } })
    expect(unknownChosenTile(layout, ['bins', 'song'])).toEqual({ id: 'shed', pane: 'tiles_2', key: 'tile_styles' })
    expect(layoutsByTile([layout])).toEqual({ bins: ['Two'], song: ['Two'] })
    expect(layoutsChoosingTile([layout], 'song')[0]!.only).toBe(true)
    expect(layoutsChoosingTile([layout], 'bins')[0]!.only).toBe(false)
    const without = layoutWithoutTile(layout, 'shed')
    expect(without.options.tiles_2).toEqual({ tile_ids: ['song'] })
    expect(without.fonts).toEqual(layout.fonts)
  })

  it('are set one by one, and offered one at a time', () => {
    let input = setPaneTiles(two(), ['song'], 'tiles_2')
    input = setPaneTilesLook(input, 'tile_size', 'l', 'tiles_2')
    input = setPaneCardStyle(input, 'card_style', 'glass', 'tiles_2')
    input = setPaneTileStyle(input, 'song', 'size', 'xl', 'tiles_2')
    expect(input.options).toEqual({ tiles_2: { tile_ids: ['song'], tile_size: 'l', card_style: 'glass', tile_styles: { song: { size: 'xl' } } } })
    const offered = (of: CustomLayoutInput) => offeredComponents(of).filter(component => component.startsWith('tiles'))
    expect(offered(body({}, 'week'))).toEqual(['tiles'])
    expect(offered(body())).toEqual(['tiles', 'tiles_2'])
    expect(offered(two())).toEqual(['tiles', 'tiles_2', 'tiles_3'])
  })
})
