import { TILES_COMPONENTS } from '../../shared/layouts'
import type { CustomLayout, CustomLayoutInput, TilesComponent } from '../../shared/layouts'

// How layouts and tiles are tied together: each of a layout's Tiles panes may choose
// which tiles it draws (the `tile_ids` pane option), and style one tile apart
// from the rest (`tile_styles`, by tile id). A layout can't choose or style a
// tile there isn't. When a tile is deleted it is taken out of each layout's
// choice and styles, unless it is the only tile a layout chose: that delete is
// refused, as the pane would be left with nothing to draw. Pure, so the tests
// need no database.

type WithOptions = Pick<CustomLayoutInput, 'options'>

/** What each of a layout's Tiles panes chose, for the panes that chose any. */
const choicesOf = (layout: WithOptions): string[][] => TILES_COMPONENTS.flatMap((pane) => {
  const ids = layout.options[pane]?.tile_ids
  return ids ? [ids] : []
})

/** The tiles a layout's Tiles panes style apart from the rest. */
const styledTileIds = (layout: WithOptions): string[] => TILES_COMPONENTS.flatMap(pane => Object.keys(layout.options[pane]?.tile_styles ?? {}))

/** The first tile a layout body chooses or styles that is not among `tileIds`, with the pane and the option that name it, or undefined if there is none. */
export function unknownChosenTile(input: WithOptions, tileIds: readonly string[]): { id: string, pane: TilesComponent, key: 'tile_ids' | 'tile_styles' } | undefined {
  for (const pane of TILES_COMPONENTS) {
    const { tile_ids: chosen = [], tile_styles: styles = {} } = input.options[pane] ?? {}
    for (const [key, ids] of [['tile_ids', chosen], ['tile_styles', Object.keys(styles)]] as const) {
      const id = ids.find(id => !tileIds.includes(id))
      if (id !== undefined) return { id, pane, key }
    }
  }
  return undefined
}

/** The layouts that chose or style the tile, and whether it is the only one a Tiles pane of each chose. */
export function layoutsChoosingTile(layouts: readonly CustomLayout[], tileId: string): { layout: CustomLayout, only: boolean }[] {
  return layouts.flatMap((layout) => {
    const choices = choicesOf(layout).filter(ids => ids.includes(tileId))
    if (choices.length > 0) return [{ layout, only: choices.some(ids => ids.length === 1) }]
    return styledTileIds(layout).includes(tileId) ? [{ layout, only: false }] : []
  })
}

/** The layout as a body, with the tile taken out of its Tiles panes' choices and styles. */
export function layoutWithoutTile(layout: CustomLayout, tileId: string): CustomLayoutInput {
  const options = structuredClone(layout.options)
  for (const pane of TILES_COMPONENTS) {
    const tiles = options[pane]
    if (tiles?.tile_ids) tiles.tile_ids = tiles.tile_ids.filter(id => id !== tileId)
    if (tiles?.tile_styles) {
      const styles = Object.entries(tiles.tile_styles).filter(([id]) => id !== tileId)
      if (styles.length > 0) tiles.tile_styles = Object.fromEntries(styles)
      else delete tiles.tile_styles
    }
  }
  return { name: layout.name, landscape: layout.landscape, portrait: layout.portrait, options, photo_feed: layout.photo_feed, ...(layout.fonts && { fonts: layout.fonts }) }
}

/** For each tile, the names of the layouts with a Tiles pane that chose it. A tile no layout chose has no entry. */
export function layoutsByTile(layouts: readonly CustomLayout[]): Record<string, string[]> {
  const names: Record<string, string[]> = {}
  for (const layout of layouts) {
    for (const id of new Set(choicesOf(layout).flat())) (names[id] ??= []).push(layout.name)
  }
  return names
}
