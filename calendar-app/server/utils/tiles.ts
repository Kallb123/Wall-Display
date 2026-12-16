import { getTileLibrary, getTiles } from '../tiles/state'
import type { TileLibrary } from '../tiles/library'
import type { TilesService } from '../tiles/service'

/**
 * The tiles made on the settings page (issue 73): `get()` for the current
 * list, and `changed()` after a write, which reloads it and emits
 * `tiles.library.updated` on the bus. Started at boot by
 * `server/plugins/02.tile-library.ts`. Server code only. Call it inside a
 * handler or a later plugin, not at import time.
 */
export function useTileLibrary(): TileLibrary {
  const library = getTileLibrary()
  if (!library) {
    throw new Error('useTileLibrary() was called before the tile library started. The 02.tile-library plugin starts it at boot; call useTileLibrary() inside a handler or a later plugin, not at import time.')
  }
  return library
}

/**
 * The service that reads the tiles' Home Assistant entities, or undefined when
 * the config has no `homeassistant` block. Started at boot by
 * `server/plugins/12.tiles.ts`. Server code only. Call it inside a handler,
 * not at import time.
 */
export function useTiles(): TilesService | undefined {
  return getTiles()
}
