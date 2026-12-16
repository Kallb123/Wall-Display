import type { HaTriggerSocket } from '../triggers/socket'
import type { TileLibrary } from './library'
import type { TilesService } from './service'

// Holds the tile library, the running tiles service and the WebSocket that
// feeds it, between the tiles plugins and useTileLibrary() / useTiles(). Not auto-imported.
let library: TileLibrary | undefined
let current: TilesService | undefined
let currentSocket: HaTriggerSocket | undefined

export function setTileLibrary(next: TileLibrary | undefined): void {
  library = next
}

export function getTileLibrary(): TileLibrary | undefined {
  return library
}

export function setTiles(service: TilesService | undefined): void {
  current = service
}

export function getTiles(): TilesService | undefined {
  return current
}

export function setTilesSocket(socket: HaTriggerSocket | undefined): void {
  currentSocket = socket
}

export function getTilesSocket(): HaTriggerSocket | undefined {
  return currentSocket
}
