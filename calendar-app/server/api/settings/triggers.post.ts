import type { HomeAssistantFeatureSettings } from '../../../shared/settings'
import { applyTriggerCreate } from '../../settings/features'

// Adds a trigger (`TriggerBody` with its id). It listens from the moment it is saved. Refused when Home Assistant is not set up.
export default defineEventHandler(async (event): Promise<HomeAssistantFeatureSettings> => {
  const body = await readBody<unknown>(event)
  saveSettingsChange(raw => applyTriggerCreate(raw, body))
  setResponseStatus(event, 201)
  return readHomeAssistantFeatureSettings()
})
