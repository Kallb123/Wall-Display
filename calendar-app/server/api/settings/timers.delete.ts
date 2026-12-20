import type { HomeAssistantFeatureSettings } from '../../../shared/settings'
import { removeFeature } from '../../settings/features'

// Turns the kitchen timers off.
export default defineEventHandler((): HomeAssistantFeatureSettings => {
  saveSettingsChange(raw => removeFeature(raw, 'timers'))
  return readHomeAssistantFeatureSettings()
})
