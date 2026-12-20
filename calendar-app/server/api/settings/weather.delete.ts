import type { HomeAssistantFeatureSettings } from '../../../shared/settings'
import { removeFeature } from '../../settings/features'

// Turns the weather off: the wall shows none.
export default defineEventHandler((): HomeAssistantFeatureSettings => {
  saveSettingsChange(raw => removeFeature(raw, 'weather'))
  return readHomeAssistantFeatureSettings()
})
