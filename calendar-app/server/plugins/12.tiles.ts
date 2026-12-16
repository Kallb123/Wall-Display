import type { ServerMessage } from '../../shared/display'
import { fetchHaTileState } from '../tiles/fetch'
import { createTilesService } from '../tiles/service'
import { getTiles, getTilesSocket, setTiles, setTilesSocket } from '../tiles/state'
import { createHaTriggerSocket } from '../triggers/socket'
import { getSocketHub } from '../ws/hub'

// Runs after the monitor plugin (the 12 prefix). With a `tiles` block in the
// config it reads the tiles' Home Assistant entities in the background, so a
// slow or broken Home Assistant never delays the boot, and sends each display
// its tiles whenever a reading changes (issue 73). Two things feed it, as they
// do the kitchen timers: a poll of every entity, and a WebSocket to Home
// Assistant (its own connection) that subscribes to the entities' state
// changes, attributes included, so a tile changes as soon as Home Assistant
// does. Home Assistant only allows that subscription to an administrator's
// token; with another one the polling still works, just slower. Without the
// block it does nothing.
export default defineNitroPlugin((nitroApp) => {
  // A hot reload runs this again in the same process, so stop the old ones first.
  getTiles()?.stop()
  setTiles(undefined)
  getTilesSocket()?.stop()
  setTilesSocket(undefined)

  const { tiles, homeassistant, displays } = useConfig()
  // The config check makes sure there is a homeassistant block whenever there is a tiles one.
  if (!tiles || !homeassistant) {
    console.info('[tiles] off: no tiles block in the config')
    return
  }

  const service = createTilesService({
    tiles: tiles.items,
    displayIds: displays.map(display => display.id),
    load: entityId => fetchHaTileState(homeassistant, entityId),
    intervalMs: tiles.poll_seconds * 1000,
    staleMs: tiles.stale_seconds * 1000,
    onChange: (displayId, next) => {
      const message: ServerMessage = { type: 'tiles.updated', display_id: displayId, tiles: next }
      getSocketHub().sendToDisplay(displayId, message)
    },
  })
  setTiles(service)

  const entityIds = service.status().entities.map(entity => entity.entity_id)
  const socket = createHaTriggerSocket({
    homeassistant,
    // One subscription for every entity. A state trigger with only `entity_id` fires on attribute changes too.
    subscriptions: [{ id: 'tiles', trigger: { platform: 'state', entity_id: entityIds } }],
    onTrigger: (_id, variables) => {
      const trigger = (variables as { trigger?: { entity_id?: unknown, to_state?: unknown } } | null | undefined)?.trigger
      if (typeof trigger?.entity_id !== 'string') return
      service.push(trigger.entity_id, trigger.to_state ?? null)
    },
    logPrefix: '[tiles]',
    refusedNote: 'tiles are still read every poll_seconds, only not at once (the WebSocket needs an administrator\'s token)',
  })
  setTilesSocket(socket)

  service.start()
  socket.start()

  nitroApp.hooks.hook('close', () => {
    socket.stop()
    service.stop()
    if (getTilesSocket() === socket) setTilesSocket(undefined)
    if (getTiles() === service) setTiles(undefined)
  })
})
