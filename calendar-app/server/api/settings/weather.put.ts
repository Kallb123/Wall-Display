import type { HomeAssistantFeatureSettings } from '../../../shared/settings'
import { applyWeather } from '../../settings/features'

// Sets up or changes the weather (`PolledEntityUpdate`). The wall reads the new entity at once.
// Refused with a 400 when Home Assistant is not set up.
export default defineEventHandler(async (event): Promise<HomeAssistantFeatureSettings> => {
  const body = await readBody<unknown>(event)
  saveSettingsChange(raw => applyWeather(raw, body))
  return readHomeAssistantFeatureSettings()
})
