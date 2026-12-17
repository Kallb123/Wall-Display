import { followConfig } from '../config/follow'
import { alarmInputs } from '../config/inputs'
import { createAlarmService } from '../alarm/service'
import { getAlarm, setAlarm } from '../alarm/state'
import { fetchHaAlarm } from '../alarm/fetch'
import { getSocketHub } from '../ws/hub'

// Runs after the photos plugin (the 08 prefix). With an `alarm` block in
// the config it polls that Home Assistant entity in the background, so a slow
// or broken Home Assistant never delays the boot, and sends every change to the
// displays over the WebSocket hub. Without the block it does nothing, and a
// night view that asks for the next alarm shows none.
// It follows the config (issue 207): a new Home Assistant address or token, or
// a new entity or poll interval, starts the service again, and taking the block
// out stops it and tells the walls there is no alarm.
export default defineNitroPlugin((nitroApp) => {
  // A hot reload runs this again in the same process, so stop the old service first.
  getAlarm()?.stop()
  setAlarm(undefined)

  const bus = useEventBus()
  const follower = followConfig({
    name: 'alarm',
    bus,
    config: () => useConfig(),
    inputs: alarmInputs,
    off: 'no alarm block in the config',
    start: ({ homeassistant, alarm }) => {
      const service = createAlarmService({
        load: () => fetchHaAlarm(homeassistant, alarm.entity_id),
        intervalMs: alarm.poll_seconds * 1000,
        onChange: next => bus.emit('alarm.updated', { alarm: next }),
      })
      setAlarm(service)
      const unsubscribe = bus.on('alarm.updated', ({ alarm: next }) => {
        getSocketHub().sendToAll({ type: 'alarm.updated', alarm: next })
      })
      service.start()
      return { service, unsubscribe }
    },
    stop: ({ service, unsubscribe }) => {
      unsubscribe()
      service.stop()
      if (getAlarm() === service) setAlarm(undefined)
    },
    turnedOff: () => getSocketHub().sendToAll({ type: 'alarm.updated', alarm: null }),
  })

  nitroApp.hooks.hook('close', () => follower.stop())
})
