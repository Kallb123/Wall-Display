import type { PeopleStatus } from '../../../../shared/settings'
import { applyPersonUpdate } from '../../../settings/people'

// Saves (`set`) a person's name, aliases, colour or initial into the config, and
// answers with everyone's. The change is live: events are re-resolved to the new
// names, and the walls reload their events, star chart and special days. 404 for a
// person who is not in the config, and a refused value is a 400 with `SettingsRefusal`
// as `data` (a message per key of `set`), with nothing saved. The PIN middleware
// already guards every PUT under /api.
export default defineEventHandler(async (event): Promise<PeopleStatus> => {
  const id = getRouterParam(event, 'id') ?? ''
  const body = await readBody<unknown>(event)
  saveSettingsChange(raw => applyPersonUpdate(raw, id, body))
  return readPeopleStatus()
})
