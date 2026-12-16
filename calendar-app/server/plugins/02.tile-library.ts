import { createTileLibrary } from '../tiles/library'
import { setTileLibrary } from '../tiles/state'
import { listTiles } from '../tiles/store'

// Runs right after the database opens (the 02 prefix), so the tiles plugin,
// which starts later, can read the tiles as it starts. After every write the
// routes call `changed()`, and each change goes through the bus to the tiles
// reader, which sends each display its new tiles.
export default defineNitroPlugin((nitroApp) => {
  setTileLibrary(undefined)

  const bus = useEventBus()
  const library = createTileLibrary({
    load: () => listTiles(useDb()),
    onChange: tiles => bus.emit('tiles.library.updated', { tiles }),
  })
  setTileLibrary(library)
  library.start()
  const count = library.get().length
  console.info(`[tiles] ${count} ${count === 1 ? 'tile' : 'tiles'}`)

  nitroApp.hooks.hook('close', () => {
    setTileLibrary(undefined)
  })
})
