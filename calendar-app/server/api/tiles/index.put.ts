import { tileOrderSchema } from '../../../shared/tiles'
import type { SavedTile } from '../../../shared/tiles'
import { parseWith } from '../../tiles/body'
import { reorderTiles } from '../../tiles/store'

const parseOrder = parseWith(tileOrderSchema, 'an order')

// Puts the tiles in a new order (`{ ids }`, every tile's id once) and answers
// with them in it. An order that leaves a tile out, names one twice or names
// one there isn't is a 400. The displays draw them in the new order.
export default defineEventHandler(async (event): Promise<SavedTile[]> => {
  const { ids } = await readValidatedBody(event, parseOrder)
  const tiles = answeringTileErrors(() => reorderTiles(useDb(), ids))
  useTileLibrary().changed()
  return tiles
})
