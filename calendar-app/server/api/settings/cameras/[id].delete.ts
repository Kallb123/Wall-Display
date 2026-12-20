import type { HomeAssistantFeatureSettings } from '../../../../shared/settings'
import { applyCameraRemove } from '../../../settings/features'

// Removes a camera. Refused while a trigger shows it.
export default defineEventHandler((event): HomeAssistantFeatureSettings => {
  const id = getRouterParam(event, 'id') ?? ''
  saveSettingsChange(raw => applyCameraRemove(raw, id))
  return readHomeAssistantFeatureSettings()
})
