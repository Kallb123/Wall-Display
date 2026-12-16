import type { SavedTile } from '../../shared/tiles'

// Keeps the tiles made on the settings page in memory, so the tiles reader and
// the routes can ask "what tiles are there?" without touching the database,
// and tells the rest of the app when they change. What it reads is injected, so
// this file holds no database code. The same shape as the layouts service.

export interface TileLibraryOptions {
  /** Reads every stored tile, in order. May throw: the last good list is kept. */
  load: () => SavedTile[]
  /** Called with the whole new list whenever it differs from the last one. */
  onChange: (tiles: SavedTile[]) => void
  /** For tests. Default: the console. */
  log?: Pick<Console, 'warn' | 'error'>
}

export interface TileLibrary {
  /** Loads the tiles for the first time, without calling `onChange`: subscribers read `get()` when they start. */
  start: () => void
  /** The tiles, in order. Empty before `start()`. */
  get: () => SavedTile[]
  /** Reloads after a write, and calls `onChange` if the list changed. Never throws. */
  changed: () => void
}

export function createTileLibrary(options: TileLibraryOptions): TileLibrary {
  const { load, onChange, log = console } = options
  let latest: SavedTile[] = []
  let sent = JSON.stringify(latest)

  function reload(notify: boolean): void {
    try {
      latest = load()
    } catch (error) {
      log.warn(`[tiles] reading them failed: ${error instanceof Error ? error.message : String(error)}; the last good list is kept`)
      return
    }
    const json = JSON.stringify(latest)
    if (json === sent) return
    sent = json
    if (!notify) return
    try {
      onChange(latest)
    } catch (error) {
      log.error(`[tiles] telling the app about the change failed: ${error instanceof Error ? error.message : String(error)}`)
    }
  }

  return {
    start: () => reload(false),
    get: () => latest,
    changed: () => reload(true),
  }
}
