import { SOCKET_ROLES } from '../../shared/display'
import type { ServerMessage, SocketRole } from '../../shared/display'

// Keeps track of who is connected over WebSocket, by display and role, and
// sends to them. All socket use goes through here, so the transport (crossws
// today) can change without touching the rest of the app. A peer is just an
// id and a `send`, so a test uses fakes.

export interface HubPeer {
  /** Unique for the connection. */
  id: string
  send: (data: string) => void
  /** Closes the connection. Optional so a test's fake peer needs none. */
  close?: (code?: number, reason?: string) => void
}

export interface SocketHub {
  add: (peer: HubPeer, where: { displayId: string, role: SocketRole, version?: string | null }) => void
  remove: (peer: HubPeer) => void
  /** Sends to every peer of one display, or only those with one of `roles`. */
  sendToDisplay: (displayId: string, message: ServerMessage, roles?: readonly SocketRole[]) => void
  /** Tells every peer of a display that it is gone (`display.removed`), then closes them and drops them, so nothing more is sent to them. */
  closeDisplay: (displayId: string) => void
  /** Sends to every peer of every display. */
  sendToAll: (message: ServerMessage) => void
  /** How many peers are connected. */
  size: () => number
  /** How many peers of one display are connected, by role. Every role is there, with 0 when none. */
  counts: (displayId: string) => Record<SocketRole, number>
  /** The app versions the walls connected for one display are running, without repeats; null for one that didn't say. */
  wallVersions: (displayId: string) => (string | null)[]
}

interface Entry {
  peer: HubPeer
  displayId: string
  role: SocketRole
  version: string | null
}

export function createSocketHub(log: Pick<Console, 'warn'> = console): SocketHub {
  const entries = new Map<string, Entry>()

  /** Sends `message` to the entries that pass `filter`. A peer that can't be written to is dropped; the others still get it. */
  function send(message: ServerMessage, filter: (entry: Entry) => boolean): void {
    // Stringified once, whoever is listening.
    const data = JSON.stringify(message)
    for (const entry of [...entries.values()]) {
      if (!filter(entry)) continue
      try {
        entry.peer.send(data)
      } catch (error) {
        log.warn(`[ws] dropping a ${entry.role} of ${entry.displayId}: sending failed: ${error instanceof Error ? error.message : String(error)}`)
        entries.delete(entry.peer.id)
      }
    }
  }

  return {
    add(peer, { displayId, role, version = null }) {
      entries.set(peer.id, { peer, displayId, role, version })
    },
    remove(peer) {
      entries.delete(peer.id)
    },
    sendToDisplay(displayId, message, roles) {
      send(message, entry => entry.displayId === displayId && (roles === undefined || roles.includes(entry.role)))
    },
    closeDisplay(displayId) {
      send({ type: 'display.removed', display_id: displayId }, entry => entry.displayId === displayId)
      for (const entry of [...entries.values()]) {
        if (entry.displayId !== displayId) continue
        entries.delete(entry.peer.id)
        try {
          // 1000 is a normal close: the page has been told why, and must not reconnect.
          entry.peer.close?.(1000, 'display removed')
        } catch (error) {
          log.warn(`[ws] could not close a ${entry.role} of ${displayId}: ${error instanceof Error ? error.message : String(error)}`)
        }
      }
    },
    sendToAll(message) {
      send(message, () => true)
    },
    size: () => entries.size,
    counts(displayId) {
      const counts = Object.fromEntries(SOCKET_ROLES.map(role => [role, 0])) as Record<SocketRole, number>
      for (const entry of entries.values()) {
        if (entry.displayId === displayId) counts[entry.role]++
      }
      return counts
    },
    wallVersions(displayId) {
      const walls = [...entries.values()].filter(entry => entry.displayId === displayId && entry.role === 'display')
      return [...new Set(walls.map(entry => entry.version))]
    },
  }
}

const shared = createSocketHub()

/** The server's one hub. */
export function getSocketHub(): SocketHub {
  return shared
}
