import type { HomeAssistantFeatureSettings } from '../../../shared/settings'
import { applyTimers } from '../../settings/features'

// Sets up or changes the kitchen timers (`TimersUpdate`), replacing them. They are read again at once.
// Refused with a 400 when Home Assistant is not set up.
export default defineEventHandler(async (event): Promise<HomeAssistantFeatureSettings> => {
  const body = await readBody<unknown>(event)
  saveSettingsChange(raw => applyTimers(raw, body))
  return readHomeAssistantFeatureSettings()
})
