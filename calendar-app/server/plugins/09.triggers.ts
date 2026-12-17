import { followConfig } from '../config/follow'
import { triggersInputs } from '../config/inputs'
import { createTriggerRunner, subscriptionsFor } from '../triggers/service'
import { createHaTriggerSocket } from '../triggers/socket'
import { getTriggerSocket, setTriggerSocket } from '../triggers/state'

// Runs after the alarm plugin (the 09 prefix), once the display control is up.
// With `triggers` in the config it keeps a WebSocket open to Home Assistant and
// subscribes to each one, and when one fires (a doorbell ringing, say) it
// applies that trigger's actions, such as showing a camera, to its displays.
// It never waits for Home Assistant, so one that is down doesn't delay the boot,
// and without triggers it does nothing.
// It follows the config (issue 207): a new Home Assistant address or token, a
// changed trigger, or a display added or removed opens the connection again,
// and taking the last trigger out closes it.
export default defineNitroPlugin((nitroApp) => {
  // A hot reload runs this again in the same process, so close the old connection first.
  getTriggerSocket()?.stop()
  setTriggerSocket(undefined)

  const follower = followConfig({
    name: 'triggers',
    bus: useEventBus(),
    config: () => useConfig(),
    inputs: triggersInputs,
    off: 'no triggers in the config',
    start: ({ homeassistant, triggers, displays }) => {
      const runner = createTriggerRunner({ triggers, displays, control: useDisplayControl() })
      const socket = createHaTriggerSocket({
        homeassistant,
        subscriptions: subscriptionsFor(triggers),
        onTrigger: id => runner.fire(id),
      })
      setTriggerSocket(socket)
      socket.start()
      return socket
    },
    stop: (socket) => {
      socket.stop()
      if (getTriggerSocket() === socket) setTriggerSocket(undefined)
    },
  })

  nitroApp.hooks.hook('close', () => follower.stop())
})
