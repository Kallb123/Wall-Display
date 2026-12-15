import type { HaTriggerSocket } from '../triggers/socket'
import type { TilesService } from './service'

// Holds the running tiles service, and the WebSocket that feeds it, between
// the tiles plugin and useTiles(). Not auto-imported.
let current: TilesService | undefined
let currentSocket: HaTriggerSocket | undefined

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
