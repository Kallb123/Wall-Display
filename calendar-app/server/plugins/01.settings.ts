import { displaySettings, photoSourcesOf } from '../settings/displaySettings'
import { getSettings, setSettings } from '../settings/state'
import { createSettingsStore } from '../settings/store'
import { getSocketHub } from '../ws/hub'

// Runs after the config plugin (01.config sorts first) and before everything
// else that reads the config. The preferences the settings page saves are
// parts of the config (issue 207), and `useSettings().config()` is the config
// in force, the same as `useConfig()`. When a save changes a display's settings, the new ones go
// to that display's sockets, wall and remote alike, so the page re-themes
// without a reload. A person's colour or initial (also saved here) makes every
// wall reload its events. The services that care (control, photos, policies) hear
// the same bus event and read the config again themselves.
export default defineNitroPlugin((nitroApp) => {
  // A hot reload runs this again in the same process, so drop the old store first.
  setSettings(undefined)

  const bus = useEventBus()
  const store = createSettingsStore({ config: useConfigStore(), bus })
  setSettings(store)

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
    if (getSettings() === store) setSettings(undefined)
  })
})
