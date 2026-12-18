import type { CalendarSettingsStatus } from '../../../../shared/settings'
import { applyCalendarRemove } from '../../../settings/calendars'

// Removes a calendar, and its events with it.
export default defineEventHandler((event): CalendarSettingsStatus => {
  const id = getRouterParam(event, 'id') ?? ''
  saveSettingsChange(raw => applyCalendarRemove(raw, id))
  return readCalendarSettings()
})
