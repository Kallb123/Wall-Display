import { createSyncScheduler } from '../sources/scheduler'
import { calendarChanges } from '../sources/changes'
import { getSyncScheduler, setSyncScheduler } from '../sources/state'
import { clearCalendarSource, syncCalendarRows } from '../sources/store'
import { canSyncCalendar, syncCalendar } from '../sources/sync'

// Runs after the config and database plugins (the 02 prefix). First, still
// synchronously, it brings the stored calendars in line with the config:
// events are re-resolved if the people or rules changed, and calendars that
// were removed from the config are deleted. Then it starts the scheduler, which
// polls each calendar in the background, so a slow feed never delays boot.
// Each sync reads the config in force then (issue 207), so a new Home Assistant
// address or token is used from the next sync, and when `homeassistant`
// changes the calendars with a Home Assistant source are synced at once.
// The same is done again whenever the people, groups, calendars or time zone
// are saved: calendars added, removed or given a new source or interval are
// followed with no restart.
export default defineNitroPlugin((nitroApp) => {
  // A hot reload runs this again in the same process, so stop the old scheduler first.
  getSyncScheduler()?.stop()
  setSyncScheduler(undefined)

  const config = useConfig()

  /** Brings the stored calendars in line with the config in force. Returns the calendars whose events may have changed. */
  function alignRows(): string[] {
    const now = useConfig()
    const { reresolved, removed } = syncCalendarRows(useDb(), now.calendars, now.people, now.groups, now.timezone)
    for (const { calendarId, checked, changed } of reresolved) {
      console.info(`[sync] ${calendarId}: people or rules changed, so ${changed} of ${checked} stored events were re-resolved`)
    }
    if (removed.length > 0) console.info(`[sync] removed ${removed.join(', ')}: no longer in the config, so their events were deleted`)
    return [...reresolved.map(item => item.calendarId), ...removed]
  }

  try {
    alignRows()
  } catch (error) {
    console.error(`[sync] could not bring the stored calendars in line with the config: ${error instanceof Error ? error.message : String(error)}`)
    throw error
  }

  const scheduler = createSyncScheduler({
    calendars: config.calendars,
    canSync: canSyncCalendar,
    // The database is looked up per sync, so a poll after the close hook has cleared it fails (and is ignored) instead of using a closed handle.
    // The config is read per sync, so a Home Assistant address or token saved on the Home Assistant tab is used by the next one.
    sync: async (calendar) => {
      // A calendar that was removed while it waited for its turn is not synced: that would make its row and events again.
      if (!useConfig().calendars.some(item => item.id === calendar.id)) throw new Error('the calendar is no longer in the config')
      const used = useConfig()
      const outcome = await syncCalendar({ db: useDb(), calendar, config: used })
      // The people, rules or time zone may have been saved while it ran, and it resolved the events by the old ones.
      if (useConfig() !== used) {
        const fixed = alignRows()
        if (fixed.length > 0) useEventBus().emit('events.updated', { calendarIds: fixed })
      }
      return outcome
    },
    onChange: calendarIds => useEventBus().emit('events.updated', { calendarIds }),
    onSuccess: calendarId => useEventBus().emit('sync.succeeded', { calendarId }),
  })
  setSyncScheduler(scheduler)
  scheduler.start()

  let known = config.calendars
  const unsubscribe = useEventBus().on('config.updated', ({ sections }) => {
    // A hot reload leaves this subscription behind with its scheduler: drop it.
    if (getSyncScheduler() !== scheduler) {
      unsubscribe()
      return
    }

    if (['people', 'groups', 'calendars', 'timezone'].some(section => (sections as string[]).includes(section))) {
      const now = useConfig()
      const changes = calendarChanges(known, now.calendars)
      known = now.calendars
      try {
        // A new source starts with nothing of the old one: its events, and the ETag it was fetched with.
        for (const id of changes.sourceChanged) clearCalendarSource(useDb(), id)
        const aligned = alignRows()
        scheduler.update(now.calendars)
        const affected = [...new Set([...aligned, ...changes.sourceChanged, ...changes.lookChanged, ...changes.added, ...changes.removed])]
        if (affected.length > 0) useEventBus().emit('events.updated', { calendarIds: affected })
      } catch (error) {
        console.error(`[sync] could not follow the config change: ${error instanceof Error ? error.message : String(error)}`)
      }
      // The events are stored by calendar-day in the time zone, so read them again for the new one.
      if (sections.includes('timezone')) void scheduler.refreshAll()
    }

    // The styles and the bins are worked out as events are read, so nothing stored changes, but every wall must read its events again.
    if (sections.includes('event_styles') || sections.includes('bins')) {
      useEventBus().emit('events.updated', { calendarIds: useConfig().calendars.map(calendar => calendar.id) })
    }

    // More or fewer months of events kept: sync every calendar now for the new window.
    if (sections.includes('sync') && !sections.includes('timezone')) {
      console.info('[sync] the months of events kept changed: syncing every calendar now')
      void scheduler.refreshAll()
    }

    // A new Home Assistant address or token: sync the calendars that read from it now, not at their next poll.
    if (sections.includes('homeassistant')) {
      console.info('[sync] the Home Assistant config changed: syncing its calendars now')
      void scheduler.refreshWhere(calendar => calendar.source.type === 'homeassistant')
    }
  })

  // Nitro runs close hooks in the order they were registered, so the database
  // plugin has already closed the database by now. A sync still in flight may
  // fail on it; the stopped scheduler ignores that without logging or retrying.
  nitroApp.hooks.hook('close', () => {
    unsubscribe()
    scheduler.stop()
    if (getSyncScheduler() === scheduler) setSyncScheduler(undefined)
  })
})
