import { layoutsChoosingTile, layoutWithoutTile } from '../../tiles/layouts'
import { listLayouts, updateLayout } from '../../layouts/store'
import { deleteTile, getTile } from '../../tiles/store'

// Deletes a tile and answers 204, or 404 if there is no such tile. The other
// tiles keep their order. A layout whose Tiles pane chose or styles it has it
// taken out of its choice and styles; one that chose only this tile is a 409
// naming the layout, as its pane would be left with nothing to draw.
export default defineEventHandler((event): null => {
  const id = getRouterParam(event, 'id') ?? ''
  const db = useDb()
  const tile = getTile(db, id)
  if (!tile) throw createError({ statusCode: 404, statusMessage: 'Not Found', message: `Unknown tile "${id}"` })

  const choosing = layoutsChoosingTile(listLayouts(db), id)
  const only = choosing.filter(use => use.only).map(use => `"${use.layout.name}"`)
  if (only.length > 0) {
    throw createError({ statusCode: 409, statusMessage: 'Conflict', message: `${tile.label} is the only tile layout ${only.join(', ')} ${only.length === 1 ? 'shows' : 'show'}: choose other tiles for its Tiles pane first` })
  }

  const now = new Date()
  for (const { layout } of choosing) updateLayout(db, layout.id, layoutWithoutTile(layout, id), now)
  deleteTile(db, id)
  if (choosing.length > 0) useLayouts().changed()
  useTileLibrary().changed()
  setResponseStatus(event, 204)
  return null
})
