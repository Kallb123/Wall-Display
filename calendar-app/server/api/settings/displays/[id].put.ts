import type { DisplaySetupStatus } from '../../../../shared/settings'
import { applyDisplayUpdate } from '../../../settings/displays'

// Replaces a display's name, initial_state and monitor (`DisplayBody`). Its other
// settings are kept. A refused body is a 400 with `SettingsRefusal` as `data`; an unknown id is a 404.
export default defineEventHandler(async (event): Promise<DisplaySetupStatus> => {
  const id = getRouterParam(event, 'id') ?? ''
  const body = await readBody<unknown>(event)
  saveSettingsChange(raw => applyDisplayUpdate(raw, id, body))
  return readDisplaySetupStatus()
})
