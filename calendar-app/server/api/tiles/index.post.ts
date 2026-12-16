import type { SavedTile } from '../../../shared/tiles'
import { parseTileBody } from '../../tiles/body'
import { createTile } from '../../tiles/store'

// Adds a tile, last, and answers 201 with it, id included. A bad body is a 400
// that names the field, as is a display the config does not have, and one tile
// too many is a 409. With `remote.pin` set the PIN middleware has already
// checked the `x-wallcal-pin` header. Every display it shows on draws it.
export default defineEventHandler(async (event): Promise<SavedTile> => {
  const body = await readValidatedBody(event, parseTileBody)
  checkTileDisplays(body)
  const created = answeringTileErrors(() => createTile(useDb(), body, new Date()))
  useTileLibrary().changed()
  setResponseStatus(event, 201)
  return created
})
