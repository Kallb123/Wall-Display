import { followConfig } from '../config/follow'
import { monitorInputs } from '../config/inputs'
import { callMediaPlayer, fetchMonitorState } from '../monitor/ha'
import { createMonitorService } from '../monitor/service'
import { getMonitor, getMonitorSocket, setMonitor, setMonitorSocket } from '../monitor/state'
import { createHaTriggerSocket } from '../triggers/socket'

// Runs after the timers plugin (the 11 prefix). For each display with a
// `monitor` block it drives the monitor through its Home Assistant media
// player, in the background, so a slow or broken Home Assistant never delays the
// boot. Three things reach it from the app: `wall.show` (the remote, a trigger,
// the button or a camera going up) switches the monitor to the wall, a change of
// a display's `screen` turns the monitor on or off with `monitor.power`, and
// what the monitor shows is read back into `monitor_input`: by polling, and
// from a WebSocket to Home Assistant (its own connection, apart from the
// triggers' and the timers') that subscribes to the entities that track their
// input. Home Assistant only allows that subscription to an administrator's
// token; with another one the polling still works, just slower. With no
// `monitor` block it does nothing, and the MQTT bridge does the switching.
// It follows the config (issue 207): a new Home Assistant address or token, or
// a change to any display's `monitor` block, starts it again.
export default defineNitroPlugin((nitroApp) => {
  // A hot reload runs this again in the same process, so stop the old ones first.
  getMonitor()?.stop()
  setMonitor(undefined)
  getMonitorSocket()?.stop()
  setMonitorSocket(undefined)

  const control = useDisplayControl()
  const bus = useEventBus()

  const follower = followConfig({
    name: 'monitor',
    bus,
    config: () => useConfig(),
    inputs: monitorInputs,
    off: 'no display has a monitor block in the config',
    start: ({ homeassistant, displays: monitored }) => {
      const service = createMonitorService({
        displays: monitored,
        load: entityId => fetchMonitorState(homeassistant, entityId),
        call: (name, entityId, data) => callMediaPlayer(homeassistant, name, entityId, data),
        onInput: (displayId, input, app) => {
          control.applyCommand(displayId, { type: 'monitor_input', input, app })
        },
      })
      setMonitor(service)

      const tracking = monitored.filter(display => display.track_input)
      let socket: ReturnType<typeof createHaTriggerSocket> | undefined
      if (tracking.length > 0) {
        socket = createHaTriggerSocket({
          homeassistant,
          // One subscription for every entity. A state trigger with only `entity_id` fires on attribute changes too, which is where the source is.
          subscriptions: [{ id: 'monitor', trigger: { platform: 'state', entity_id: [...new Set(tracking.map(display => display.entity_id))] } }],
          onTrigger: (_id, variables) => {
            const trigger = (variables as { trigger?: { entity_id?: unknown, to_state?: unknown } } | null | undefined)?.trigger
            if (typeof trigger?.entity_id !== 'string') return
            service.push(trigger.entity_id, trigger.to_state ?? null)
          },
          logPrefix: '[monitor]',
          refusedNote: 'the monitor\'s input is still read every 30 seconds, only not at once (the WebSocket needs an administrator\'s token)',
        })
        setMonitorSocket(socket)
      }

      // The screen each monitored display had when last seen, so only a change does anything. Seeded now: nothing happens at boot, or when the config changes.
      const screens = new Map(monitored.map(display => [display.id, control.getState(display.id).screen]))
      const unsubscribe = [
        bus.on('wall.show', ({ displayId }) => {
          if (service.has(displayId)) void service.showWall(displayId)
        }),
        bus.on('state.updated', ({ displayId, state }) => {
          if (!service.has(displayId) || screens.get(displayId) === state.screen) return
          screens.set(displayId, state.screen)
          void service.setScreen(displayId, state.screen === 'on')
        }),
      ]

      service.start()
      socket?.start()
      return { service, socket, unsubscribe }
    },
    stop: ({ service, socket, unsubscribe }) => {
      for (const off of unsubscribe) off()
      socket?.stop()
      service.stop()
      if (socket && getMonitorSocket() === socket) setMonitorSocket(undefined)
      if (getMonitor() === service) setMonitor(undefined)
    },
  })

  nitroApp.hooks.hook('close', () => follower.stop())
})
