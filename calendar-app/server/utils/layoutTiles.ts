import type { CustomLayoutInput } from '../../shared/layouts'
import { unknownChosenTile } from '../tiles/layouts'

/** Refuses (400) a layout body with a Tiles pane that chooses or styles a tile there isn't. */
export function checkLayoutTiles(input: CustomLayoutInput): void {
  const unknown = unknownChosenTile(input, useTileLibrary().get().map(tile => tile.id))
  if (unknown !== undefined) {
    throw createError({ statusCode: 400, statusMessage: 'Bad Request', message: `options.${unknown.pane}.${unknown.key}: unknown tile "${unknown.id}" (make it on Settings > Layouts, under Your tiles)` })
  }
}
