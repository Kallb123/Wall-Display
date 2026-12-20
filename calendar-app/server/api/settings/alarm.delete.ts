import type { HomeAssistantFeatureSettings } from '../../../shared/settings'
import { removeFeature } from '../../settings/features'

// Turns the next alarm off. Refused while a display's night view shows it.
export default defineEventHandler((): HomeAssistantFeatureSettings => {
  saveSettingsChange(raw => removeFeature(raw, 'alarm'))
  return readHomeAssistantFeatureSettings()
})
