import { displaySettings, photoSourcesOf } from '../settings/displaySettings'
import { changedPersonIds } from '../settings/people'
import { getSettings, setSettings } from '../settings/state'
import { createSettingsStore } from '../settings/store'
import { getSocketHub } from '../ws/hub'

// Runs after the config plugin (01.config sorts first) and before everything
// else that reads the config. The preferences the settings page saves are
// parts of the config (issue 207), and `useSettings().config()` is the config
// in force, the same as `useConfig()`. When a save changes a display's settings, the new ones go
// to that display's sockets, wall and remote alike, so the page re-themes
// without a reload. When a save changes the people (added, removed, or their
// name, aliases, colour or initial changed), this is the one place that says so
// on the bus as `people.updated`, and every wall reloads its events. The services
// that care (control, photos, policies) hear the same bus events and read the
// config again themselves.
export default defineNitroPlugin((nitroApp) => {
  // A hot reload runs this again in the same process, so drop the old store first.
  setSettings(undefined)

  const bus = useEventBus()
  const store = createSettingsStore({ config: useConfigStore(), bus })
  setSettings(store)

  // Compared with the people as they were at the last save, as the bus only says which sections changed.
  let people = store.config().people
  let displays = store.config().displays
  const offConfig = bus.on('config.updated', ({ sections }) => {
    if (sections.includes('displays')) {
      const before = displays
      displays = store.config().displays
      // A rename is not a preference key, so the store does not announce it: the walls get the new name here.
      const renamed = displays.filter((display) => {
        const earlier = before.find(candidate => candidate.id === display.id)
        return earlier !== undefined && earlier.name !== display.name
      }).map(display => display.id)
      if (renamed.length > 0) bus.emit('settings.updated', { displayIds: renamed, shared: false })
      // A display that is gone: its walls and remotes are told, and let go.
      for (const gone of before.filter(earlier => !displays.some(display => display.id === earlier.id))) getSocketHub().closeDisplay(gone.id)
    }
    // The time zone and the cameras are part of every display's settings, so every wall and remote gets them again.
    if (sections.includes('timezone') || sections.includes('cameras')) {
      bus.emit('settings.updated', { displayIds: store.config().displays.map(display => display.id), shared: false })
    }
    if (!sections.includes('people')) return
    const before = people
    people = store.config().people
    const personIds = changedPersonIds(before, people)
    if (personIds.length > 0) bus.emit('people.updated', { personIds })
  })

  // A person's new colour or initial is drawn on their events, so every wall loads its events again.
  const offPeople = bus.on('people.updated', () => {
    bus.emit('events.updated', { calendarIds: store.config().calendars.map(calendar => calendar.id) })
  })

  const unsubscribe = bus.on('settings.updated', ({ displayIds }) => {
    const config = store.config()
    const photoSources = photoSourcesOf(usePhotos()?.configured() ?? [])
    for (const displayId of displayIds) {
      getSocketHub().sendToDisplay(displayId, { type: 'settings.updated', display_id: displayId, settings: displaySettings(config, displayId, photoSources) })
    }
  })

  nitroApp.hooks.hook('close', () => {
    unsubscribe()
    offPeople()
    offConfig()
    if (getSettings() === store) setSettings(undefined)
  })
})
