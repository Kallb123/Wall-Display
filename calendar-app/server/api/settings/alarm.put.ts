import type { HomeAssistantFeatureSettings } from '../../../shared/settings'
import { applyAlarm } from '../../settings/features'

// Sets up or changes the next alarm (`PolledEntityUpdate`), which the night view can show. It is read again at once.
// Refused with a 400 when Home Assistant is not set up.
export default defineEventHandler(async (event): Promise<HomeAssistantFeatureSettings> => {
  const body = await readBody<unknown>(event)
  saveSettingsChange(raw => applyAlarm(raw, body))
  return readHomeAssistantFeatureSettings()
})
