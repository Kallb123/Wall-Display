import type { ServerMessage } from '../../shared/display'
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
export default defineNitroPlugin((nitroApp) => {
  // A hot reload runs this again in the same process, so stop the old ones first.
  getTiles()?.stop()
  setTiles(undefined)
  getTilesSocket()?.stop()
  setTilesSocket(undefined)

  const { homeassistant, displays } = useConfig()
  if (!homeassistant) {
    console.info('[tiles] not read: no homeassistant block in the config')
    return
  }

  const service = createTilesService({
    tiles: useTileLibrary().get(),
    displayIds: displays.map(display => display.id),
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
        homeassistant: homeassistant!,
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

  nitroApp.hooks.hook('close', () => {
    unsubscribe()
    socket?.stop()
    service.stop()
    if (getTilesSocket() === socket) setTilesSocket(undefined)
    if (getTiles() === service) setTiles(undefined)
  })
})
