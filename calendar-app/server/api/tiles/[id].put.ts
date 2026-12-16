import type { SavedTile } from '../../../shared/tiles'
import { parseTileBody } from '../../tiles/body'
import { getTile, updateTile } from '../../tiles/store'

// Replaces everything the editor sets on a tile, and answers with it. The id
// and its place stay as they were. 404 if there is no such tile; a bad body is
// a 400 that names the field, as is a display the config does not have.
export default defineEventHandler(async (event): Promise<SavedTile> => {
  const id = getRouterParam(event, 'id') ?? ''
  const db = useDb()
  const unknown = () => createError({ statusCode: 404, statusMessage: 'Not Found', message: `Unknown tile "${id}"` })
  if (!getTile(db, id)) throw unknown()

  const body = await readValidatedBody(event, parseTileBody)
  checkTileDisplays(body)
  const updated = updateTile(db, id, body, new Date())
  if (!updated) throw unknown()
  useTileLibrary().changed()
  return updated
})
