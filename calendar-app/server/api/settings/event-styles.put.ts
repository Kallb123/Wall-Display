import type { EventStyleSettings } from '../../../shared/settings'
import { applyEventStyles, eventStyleSettings } from '../../settings/eventStyles'

// Replaces the styles with the body's (`EventStyleSettings`). The walls read their events again at once.
export default defineEventHandler(async (event): Promise<EventStyleSettings> => {
  const body = await readBody<unknown>(event)
  saveSettingsChange(raw => applyEventStyles(raw, body))
  return eventStyleSettings(useConfig())
})
