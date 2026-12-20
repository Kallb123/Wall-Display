import type { HomeAssistantFeatureSettings } from '../../../../shared/settings'
import { applyTriggerUpdate } from '../../../settings/features'

// Replaces a trigger (`TriggerBody`). It listens for the new one at once.
export default defineEventHandler(async (event): Promise<HomeAssistantFeatureSettings> => {
  const id = getRouterParam(event, 'id') ?? ''
  const body = await readBody<unknown>(event)
  saveSettingsChange(raw => applyTriggerUpdate(raw, id, body))
  return readHomeAssistantFeatureSettings()
})
