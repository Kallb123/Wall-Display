import { deleteTile } from '../../tiles/store'

// Deletes a tile and answers 204, or 404 if there is no such tile. The other
// tiles keep their order. No layout names a tile (a `tiles` pane draws every
// tile of its display), so nothing else needs to change.
export default defineEventHandler((event): null => {
  const id = getRouterParam(event, 'id') ?? ''
  if (!deleteTile(useDb(), id)) throw createError({ statusCode: 404, statusMessage: 'Not Found', message: `Unknown tile "${id}"` })
  useTileLibrary().changed()
  setResponseStatus(event, 204)
  return null
})
