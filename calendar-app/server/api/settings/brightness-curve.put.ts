import type { BehaviourSettings } from '../../../shared/settings'
import { applyBrightnessCurve } from '../../settings/behaviour'

// Saves the brightness curve (`BrightnessCurveUpdate`). Auto brightness uses it from the next light reading.
export default defineEventHandler(async (event): Promise<BehaviourSettings> => {
  const body = await readBody<unknown>(event)
  saveSettingsChange(raw => applyBrightnessCurve(raw, body))
  return readBehaviourSettings()
})
