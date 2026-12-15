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

  // The wall also gets the dates the special-day overrides cover (PR P.9) and the look of each scene a step shows (P.10). They are worked out again, and sent, whenever the special days change
  // and at midnight (the special days service resolves again then, so its `special_days.updated` is the midnight timer).
  const sendOverrideDays = () => {
    getSocketHub().sendToAll({ type: 'schedules.updated', schedules: service.get(), override_days: useLibraryOverrideDays(), scene_looks: useLibrarySceneLooks() })
  }
  const unsubscribe = [
    bus.on('schedules.updated', sendOverrideDays),
    bus.on('special_days.updated', sendOverrideDays),
    bus.on('special_days.changed', sendOverrideDays),
  ]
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
    for (const off of unsubscribe) off()
    setSchedules(undefined)
  })
})
