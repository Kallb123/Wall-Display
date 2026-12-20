import type { HomeAssistantFeatureSettings } from '../../../../shared/settings'
import { applyCameraUpdate } from '../../../settings/features'

// Replaces a camera (`CameraBody`). The address left out keeps the saved one.
export default defineEventHandler(async (event): Promise<HomeAssistantFeatureSettings> => {
  const id = getRouterParam(event, 'id') ?? ''
  const body = await readBody<unknown>(event)
  saveSettingsChange(raw => applyCameraUpdate(raw, id, body))
  return readHomeAssistantFeatureSettings()
})
