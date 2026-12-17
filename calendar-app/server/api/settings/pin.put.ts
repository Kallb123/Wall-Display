import type { ConnectionSettings } from '../../../shared/settings'
import { applyPin, PIN_FIELDS } from '../../settings/connections'

// Sets, changes or turns off (`{ "pin": null }`) the PIN. `server/middleware/pin.ts`
// has already asked for the current PIN, if there is one, as it does for every
// write; the PIN is read per request, so the next one needs the new one.
export default defineEventHandler(async (event): Promise<ConnectionSettings> => {
  const body = await readBody<unknown>(event)
  return saveConnection('remote', PIN_FIELDS, raw => applyPin(raw, body))
})
