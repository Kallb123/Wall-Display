import type { CalendarSettingsStatus } from '../../../../shared/settings'
import { applyCalendarUpdate } from '../../../settings/calendars'

// Replaces a calendar with the body (`CalendarBody`: the whole calendar, without
// its id). An ICS `url` left out keeps the saved address. The stored events are
// re-resolved to the new people and rules, and a new source syncs at once.
export default defineEventHandler(async (event): Promise<CalendarSettingsStatus> => {
  const id = getRouterParam(event, 'id') ?? ''
  const body = await readBody<unknown>(event)
  saveSettingsChange(raw => applyCalendarUpdate(raw, id, body))
  return readCalendarSettings()
})
