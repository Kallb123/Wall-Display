import type { HomeAssistantFeatureSettings } from '../../../shared/settings'
import { applyCameraCreate } from '../../settings/features'

// Adds a camera (`CameraCreate`). The walls can show it at once. Its address is never in an answer.
export default defineEventHandler(async (event): Promise<HomeAssistantFeatureSettings> => {
  const body = await readBody<unknown>(event)
  saveSettingsChange(raw => applyCameraCreate(raw, body))
  setResponseStatus(event, 201)
  return readHomeAssistantFeatureSettings()
})
