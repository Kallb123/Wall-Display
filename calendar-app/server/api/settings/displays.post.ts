import type { DisplaySetupStatus } from '../../../shared/settings'
import { applyDisplayCreate } from '../../settings/displays'

// Adds a display (`DisplayCreate`) at the end. The walls and the services follow
// as soon as it is saved. A refused body is a 400 with `SettingsRefusal` as `data`.
export default defineEventHandler(async (event): Promise<DisplaySetupStatus> => {
  const body = await readBody<unknown>(event)
  saveSettingsChange(raw => applyDisplayCreate(raw, body))
  setResponseStatus(event, 201)
  return readDisplaySetupStatus()
})
