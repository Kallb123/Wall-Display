import { createDisplayControl } from '../control/service'
import { getDisplayControl, setDisplayControl } from '../control/state'
import { createScheduleRunner } from '../control/runner'
import { getScheduleRunner, setScheduleRunner } from '../control/runner-state'
import { photoSourcesOf } from '../settings/displaySettings'
import { listScenes } from '../special-days/scenes'
import { getShared } from '../sharing/store'
import { getSocketHub } from '../ws/hub'

// Runs after the sync plugin (the 03 prefix). It starts the display control,
// which holds each display's state and runs its timers, then the schedule
// runner that plays each display's library schedule, and connects the event bus
// to the WebSocket hub: a state change goes to that display's sockets, changed
// calendar events go to every socket. A change to the custom layouts goes to the control. It also follows the settings page: when
// a display's month return timeout or week start is saved, the control takes it up at once, and a display added or removed is followed live.
export default defineNitroPlugin((nitroApp) => {
  // A hot reload runs this again in the same process, so stop the old control first.
  getScheduleRunner()?.stop()
  setScheduleRunner(undefined)
  getDisplayControl()?.stop()
  setDisplayControl(undefined)

  // The effective config: the YAML with the preferences saved on the settings page on top.
  const settings = useSettings()
  const config = settings.config()
  const bus = useEventBus()
  const hub = getSocketHub()

  const control = createDisplayControl({
    db: useDb(),
    displays: config.displays,
    // Read at every command, so a time zone saved on the System tab applies at once.
    timeZone: () => settings.config().timezone,
    bus,
    // The layouts plugin (02) has started already.
    layouts: useLayouts().summaries(),
    cameras: config.cameras,
    // The photo service starts after this plugin, so it is looked up when the command arrives.
    photosConfigured: () => photoSourcesOf(usePhotos()?.configured() ?? []).length > 0,
    // The photo service starts after this plugin, so the interval is read when a command arrives.
    photoIntervalSeconds: () => settings.config().photos?.interval_seconds ?? 60,
    shareHoldMinutes: () => settings.config().share.hold_minutes,
    // A `show_shared` naming a photo that isn't stored is refused.
    sharedPhotoExists: id => getShared(useDb(), id) !== undefined,
    // A shared video's turn in a share lasts as long as the video does.
    sharedDurationMs: (id) => {
      const row = getShared(useDb(), id)
      return row?.kind === 'video' ? row.durationMs : null
    },
    // The schedules plugin (02) has started already. The choice of schedule is the display's preference.
    scheduleExists: id => useSchedules().get().some(schedule => schedule.id === id),
    chooseSchedule: (displayId, scheduleId) => settings.updateDisplay(displayId, { set: { schedule: scheduleId } }),
    // The runner starts just after the control, and works out where the next step starts.
    nextStepAnchor: displayId => getScheduleRunner()?.nextStepAnchor(displayId) ?? null,
    // The weather, alarm and timers services start after this plugin, so they are looked up when the command arrives.
    refresh: () => Promise.all([useSyncScheduler().refreshAll(), useWeather()?.refresh(), useAlarm()?.refresh(), useTimers()?.refresh()]),
  })
  setDisplayControl(control)

  // Schedules work without MQTT: they only need the control. The choice of schedule and the library are read at every tick.
  const runner = createScheduleRunner({
    displays: () => settings.config().displays.map(display => ({ id: display.id, schedule: display.schedule })),
    schedules: () => useSchedules().get(),
    layoutIds: () => useLayouts().get().map(layout => layout.id),
    sceneIds: () => listScenes(useDb()).map(scene => scene.id),
    // The dates a special-day override covers are read from the special days at each tick.
    overrideDays: schedule => useOverrideDays(schedule),
    timeZone: () => settings.config().timezone,
    control,
  })
  setScheduleRunner(runner)
  // A state change can need a tick: a share or a pause that ended, a schedule chosen. Deferred, so it never runs inside another command, and a tick that changes nothing ends the chain.
  const pending = new Set<string>()
  const tickSoon = (displayId: string) => {
    if (pending.has(displayId)) return
    pending.add(displayId)
    setTimeout(() => {
      pending.delete(displayId)
      runner.tick(displayId)
    }, 0)
  }

  const unsubscribe = [
    bus.on('settings.updated', ({ displayIds }) => {
      for (const displayId of displayIds) {
        const display = settings.config().displays.find(candidate => candidate.id === displayId)
        // A display just added may be announced before the control has it; `setDisplays` settles it.
        if (!display || !control.hasDisplay(displayId)) continue
        try {
          control.updateDisplay(displayId, { month_return_minutes: display.month_return_minutes, week_start: display.week_start, resume_after_minutes: display.resume_after_minutes })
          // The display may run another schedule now.
          tickSoon(displayId)
        } catch (error) {
          console.error(`[control] ${displayId}: could not apply the saved settings: ${error instanceof Error ? error.message : String(error)}`)
        }
      }
    }),
    // A display added, removed or edited on the settings page: the control follows the config, and a new one gets its first tick.
    bus.on('config.updated', ({ sections }) => {
      // A camera added, removed or renamed on the Home Assistant tab: `set_camera` takes the new list.
      if (sections.includes('cameras')) control.setCameras(settings.config().cameras)
      // A new time zone can start or end a schedule's entry.
      if (sections.includes('timezone')) runner.tickAll()
      if (!sections.includes('displays')) return
      try {
        for (const displayId of control.setDisplays(settings.config().displays)) tickSoon(displayId)
      } catch (error) {
        console.error(`[control] could not apply the changed displays: ${error instanceof Error ? error.message : String(error)}`)
      }
    }),
    // A deleted layout takes the wall off it at once, and an edited one changes what a month or week pick keeps.
    bus.on('layouts.updated', () => {
      control.setLayouts(useLayouts().summaries())
      runner.tickAll()
    }),
    // An edited schedule takes effect at once.
    bus.on('schedules.updated', () => runner.tickAll()),
    // A special day that moved, or the day changing, can start or end an override.
    bus.on('special_days.updated', () => runner.tickAll()),
    bus.on('special_days.changed', () => runner.tickAll()),
    bus.on('state.updated', ({ displayId, state }) => {
      hub.sendToDisplay(displayId, { type: 'state.updated', display_id: displayId, state })
      tickSoon(displayId)
    }),
    bus.on('events.updated', ({ calendarIds }) => {
      hub.sendToAll({ type: 'events.updated', calendar_ids: calendarIds })
    }),
    // Only the display itself shows photos; a remote has nothing to skip.
    bus.on('photo.next', ({ displayId }) => {
      hub.sendToDisplay(displayId, { type: 'photo.next', display_id: displayId }, ['display'])
    }),
    // The wall reloads; a remote of the same display stays where it is.
    bus.on('display.reload', ({ displayId }) => {
      hub.sendToDisplay(displayId, { type: 'display.reload', display_id: displayId }, ['display'])
    }),
  ]

  // Nitro runs close hooks in the order they were registered, so the database
  // plugin has already closed the database by now. Stopping only clears timers,
  // which never touch it.
  nitroApp.hooks.hook('close', () => {
    for (const off of unsubscribe) off()
    runner.stop()
    if (getScheduleRunner() === runner) setScheduleRunner(undefined)
    control.stop()
    if (getDisplayControl() === control) setDisplayControl(undefined)
  })
})
