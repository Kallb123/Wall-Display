import type { ServerMessage } from '../../shared/display'
import { NO_TILES } from '../../shared/tiles'
import { followConfig } from '../config/follow'
import { tilesInputs } from '../config/inputs'
import { fetchHaTileState } from '../tiles/fetch'
import { createTilesService } from '../tiles/service'
import { getTiles, getTilesSocket, setTiles, setTilesSocket } from '../tiles/state'
import { createHaTriggerSocket } from '../triggers/socket'
import type { HaTriggerSocket } from '../triggers/socket'
import { getSocketHub } from '../ws/hub'

/** How often each entity is polled. The WebSocket brings changes sooner when Home Assistant allows it. */
export const TILES_POLL_MS = 60_000
/** How long a reading may go without being refreshed before the wall marks it as old. */
export const TILES_STALE_MS = 15 * 60_000

// Runs after the monitor plugin (the 12 prefix). With a `homeassistant` block
// in the config it reads the entities of the tiles made on the settings page
// in the background, so a slow or broken Home Assistant never delays the boot,
// and sends each display its tiles whenever a tile or a reading changes
// (issue 73). Two things feed it, as they do the kitchen timers: a poll of
// every entity, and a WebSocket to Home Assistant (its own connection) that
// subscribes to the entities' state changes, attributes included, so a tile
// changes as soon as Home Assistant does. Home Assistant only allows that
// subscription to an administrator's token; with another one the polling still
// works, just slower. When the tiles change, the service takes the new list and
// the WebSocket is opened again if the entities it listens to changed.
// Without a `homeassistant` block the tiles are kept but not read.
// It follows the config (issue 207): a new Home Assistant address or token, or
// a display added or removed, starts it again, and taking the block out stops
// it and sends each wall an empty list of tiles.
export default defineNitroPlugin((nitroApp) => {
  // A hot reload runs this again in the same process, so stop the old ones first.
  getTiles()?.stop()
  setTiles(undefined)
  getTilesSocket()?.stop()
  setTilesSocket(undefined)

  const follower = followConfig({
    name: 'tiles',
    bus: useEventBus(),
    config: () => useConfig(),
    inputs: tilesInputs,
    off: 'no homeassistant block in the config',
    start: ({ homeassistant, displays }) => {
      const service = createTilesService({
        tiles: useTileLibrary().get(),
        displayIds: displays,
        load: entityId => fetchHaTileState(homeassistant, entityId),
        intervalMs: TILES_POLL_MS,
        staleMs: TILES_STALE_MS,
        onChange: (displayId, next) => {
          const message: ServerMessage = { type: 'tiles.updated', display_id: displayId, tiles: next }
          getSocketHub().sendToDisplay(displayId, message)
        },
      })
      setTiles(service)

      let socket: HaTriggerSocket | undefined
      let listening = ''
      /** Opens a WebSocket for the entities the tiles read now, closing the old one, unless they are the ones it already listens to. None for no entities. */
      function listen(): void {
        const entityIds = service.entities()
        const key = JSON.stringify([...entityIds].sort())
        if (key === listening) return
        listening = key
        socket?.stop()
        socket = undefined
        if (entityIds.length > 0) {
          socket = createHaTriggerSocket({
            homeassistant,
            // One subscription for every entity. A state trigger with only `entity_id` fires on attribute changes too.
            subscriptions: [{ id: 'tiles', trigger: { platform: 'state', entity_id: entityIds } }],
            onTrigger: (_id, variables) => {
              const trigger = (variables as { trigger?: { entity_id?: unknown, to_state?: unknown } } | null | undefined)?.trigger
              if (typeof trigger?.entity_id !== 'string') return
              service.push(trigger.entity_id, trigger.to_state ?? null)
            },
            logPrefix: '[tiles]',
            refusedNote: 'tiles are still read every minute, only not at once (the WebSocket needs an administrator\'s token)',
          })
          socket.start()
        }
        setTilesSocket(socket)
      }

      const unsubscribe = useEventBus().on('tiles.library.updated', ({ tiles }) => {
        service.update(tiles)
        listen()
      })

      service.start()
      listen()
      return {
        stop: () => {
          unsubscribe()
          socket?.stop()
          service.stop()
          if (getTilesSocket() === socket) setTilesSocket(undefined)
          if (getTiles() === service) setTiles(undefined)
        },
      }
    },
    stop: ({ stop }) => stop(),
    // Each wall drops the tiles it was showing.
    turnedOff: (config) => {
      for (const display of config.displays) {
        const message: ServerMessage = { type: 'tiles.updated', display_id: display.id, tiles: NO_TILES }
        getSocketHub().sendToDisplay(display.id, message)
      }
    },
  })

  nitroApp.hooks.hook('close', () => follower.stop())
})
