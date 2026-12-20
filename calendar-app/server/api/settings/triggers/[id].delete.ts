import type { HomeAssistantFeatureSettings } from '../../../../shared/settings'
import { applyTriggerRemove } from '../../../settings/features'

// Removes a trigger.
export default defineEventHandler((event): HomeAssistantFeatureSettings => {
  const id = getRouterParam(event, 'id') ?? ''
  saveSettingsChange(raw => applyTriggerRemove(raw, id))
  return readHomeAssistantFeatureSettings()
})
