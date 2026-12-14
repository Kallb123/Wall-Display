import { importConfigSchedules } from '../schedules/import'
import { createSchedulesService } from '../schedules/service'
import { setSchedules } from '../schedules/state'
import { listSchedules } from '../schedules/store'
import { getSocketHub } from '../ws/hub'

// Runs right after the database opens (the 02 prefix), so the control service
// and MQTT, which start after it, can read the schedules as they start. After
// every write the routes call `changed()`, and each change goes to the
// displays and remotes over the WebSocket hub and, through the bus, to the
// rest of the server.
export default defineNitroPlugin((nitroApp) => {
  setSchedules(undefined)

  const bus = useEventBus()
  const service = createSchedulesService({
    load: () => listSchedules(useDb()),
    onChange: schedules => bus.emit('schedules.updated', { schedules }),
  })
  setSchedules(service)

  const unsubscribe = bus.on('schedules.updated', ({ schedules }) => {
    getSocketHub().sendToAll({ type: 'schedules.updated', schedules })
  })
  // A display's `schedules:` from config.yaml are copied into the library once, before the service first reads it.
  importConfigSchedules({
    db: useDb(),
    displays: useSettings().yamlConfig().displays,
    choose: (displayId, scheduleId) => useSettings().updateDisplay(displayId, { set: { schedule: scheduleId } }),
    now: new Date(),
  })
  service.start()
  console.info(`[schedules] ${service.get().length} ${service.get().length === 1 ? 'schedule' : 'schedules'}`)

  nitroApp.hooks.hook('close', () => {
    unsubscribe()
    setSchedules(undefined)
  })
})
