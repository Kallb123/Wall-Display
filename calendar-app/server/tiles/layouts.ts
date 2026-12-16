import type { CustomLayout, CustomLayoutInput } from '../../shared/layouts'

// How layouts and tiles are tied together: a layout's Tiles pane may choose
// which tiles it draws (the `tile_ids` pane option), and style one tile apart
// from the rest (`tile_styles`, by tile id). A layout can't choose or style a
// tile there isn't. When a tile is deleted it is taken out of each layout's
// choice and styles, unless it is the only tile a layout chose: that delete is
// refused, as the pane would be left with nothing to draw. Pure, so the tests
// need no database.

/** The tiles a layout's Tiles pane chose, or null for every tile (or for a layout with no Tiles pane). */
export const chosenTileIds = (layout: Pick<CustomLayoutInput, 'options'>): string[] | null => layout.options.tiles?.tile_ids ?? null

/** The tiles a layout's Tiles pane styles apart from the rest. */
const styledTileIds = (layout: Pick<CustomLayoutInput, 'options'>): string[] => Object.keys(layout.options.tiles?.tile_styles ?? {})

/** The first tile a layout body chooses or styles that is not among `tileIds`, with the option that names it, or undefined if there is none. */
export function unknownChosenTile(input: Pick<CustomLayoutInput, 'options'>, tileIds: readonly string[]): { id: string, key: 'tile_ids' | 'tile_styles' } | undefined {
  const chosen = chosenTileIds(input)?.find(id => !tileIds.includes(id))
  if (chosen !== undefined) return { id: chosen, key: 'tile_ids' }
  const styled = styledTileIds(input).find(id => !tileIds.includes(id))
  return styled === undefined ? undefined : { id: styled, key: 'tile_styles' }
}

/** The layouts that chose or style the tile, and whether it is the only one each chose. */
export function layoutsChoosingTile(layouts: readonly CustomLayout[], tileId: string): { layout: CustomLayout, only: boolean }[] {
  return layouts.flatMap((layout) => {
    const ids = chosenTileIds(layout)
    if (ids?.includes(tileId)) return [{ layout, only: ids.length === 1 }]
    return styledTileIds(layout).includes(tileId) ? [{ layout, only: false }] : []
  })
}

/** The layout as a body, with the tile taken out of its Tiles pane's choice and styles. */
export function layoutWithoutTile(layout: CustomLayout, tileId: string): CustomLayoutInput {
  const options = structuredClone(layout.options)
  const tiles = options.tiles
  if (tiles?.tile_ids) tiles.tile_ids = tiles.tile_ids.filter(id => id !== tileId)
  if (tiles?.tile_styles) {
    const styles = Object.entries(tiles.tile_styles).filter(([id]) => id !== tileId)
    if (styles.length > 0) tiles.tile_styles = Object.fromEntries(styles)
    else delete tiles.tile_styles
  }
  return { name: layout.name, landscape: layout.landscape, portrait: layout.portrait, options, photo_feed: layout.photo_feed }
}

/** For each tile, the names of the layouts whose Tiles pane chose it. A tile no layout chose has no entry. */
export function layoutsByTile(layouts: readonly CustomLayout[]): Record<string, string[]> {
  const names: Record<string, string[]> = {}
  for (const layout of layouts) {
    for (const id of chosenTileIds(layout) ?? []) (names[id] ??= []).push(layout.name)
  }
  return names
}
