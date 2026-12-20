import type { BehaviourSettings } from '../../../shared/settings'
import { applyButton } from '../../settings/behaviour'

// Saves what each press of the button does (`ButtonUpdate`). The MQTT bridge picks it up at once.
export default defineEventHandler(async (event): Promise<BehaviourSettings> => {
  const body = await readBody<unknown>(event)
  saveSettingsChange(raw => applyButton(raw, body))
  return readBehaviourSettings()
})
