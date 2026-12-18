import type { CalendarSettingsStatus } from '../../../shared/settings'
import { applyCalendarCreate } from '../../settings/calendars'

// Adds a calendar (`CalendarCreate`). It syncs at once, with no restart. The ICS
// address is saved as a secret and is never in an answer.
export default defineEventHandler(async (event): Promise<CalendarSettingsStatus> => {
  const body = await readBody<unknown>(event)
  saveSettingsChange(raw => applyCalendarCreate(raw, body))
  setResponseStatus(event, 201)
  return readCalendarSettings()
})
