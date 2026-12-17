import type { ConnectionSettings } from '../../../shared/settings'
import { applyHomeAssistant, HOME_ASSISTANT_FIELDS } from '../../settings/connections'

// Sets up Home Assistant, or changes it (`HomeAssistantUpdate`). The services
// that use it reconnect as soon as the config is saved. A token left out keeps
// the saved one. The answer is the connections as saved, with no secret in it.
export default defineEventHandler(async (event): Promise<ConnectionSettings> => {
  const body = await readBody<unknown>(event)
  return saveConnection('homeassistant', HOME_ASSISTANT_FIELDS, raw => applyHomeAssistant(raw, body))
})
