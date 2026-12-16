import type { CustomLayout, CustomLayoutInput } from '../../shared/layouts'

// How layouts and tiles are tied together: a layout's Tiles pane may choose
// which tiles it draws (the `tile_ids` pane option). A layout can't choose a
// tile there isn't, and a tile a layout chooses is taken out of its choice when
// the tile is deleted, unless it is the only one the layout chose: that delete
// is refused, as the pane would be left with nothing to draw. Pure, so the
// tests need no database.

/** The tiles a layout's Tiles pane chose, or null for every tile (or for a layout with no Tiles pane). */
export const chosenTileIds = (layout: Pick<CustomLayoutInput, 'options'>): string[] | null => layout.options.tiles?.tile_ids ?? null

/** The first tile a layout body chooses that is not among `tileIds`, or undefined if there is none. */
export function unknownChosenTile(input: Pick<CustomLayoutInput, 'options'>, tileIds: readonly string[]): string | undefined {
  return chosenTileIds(input)?.find(id => !tileIds.includes(id))
}

/** The layouts that chose the tile, by name, and whether it is the only one each chose. */
export function layoutsChoosingTile(layouts: readonly CustomLayout[], tileId: string): { layout: CustomLayout, only: boolean }[] {
  return layouts.flatMap((layout) => {
    const ids = chosenTileIds(layout)
    return ids?.includes(tileId) ? [{ layout, only: ids.length === 1 }] : []
  })
}

/** The layout as a body, with the tile taken out of its Tiles pane's choice. */
export function layoutWithoutTile(layout: CustomLayout, tileId: string): CustomLayoutInput {
  const options = structuredClone(layout.options)
  const tiles = options.tiles
  if (tiles?.tile_ids) tiles.tile_ids = tiles.tile_ids.filter(id => id !== tileId)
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
