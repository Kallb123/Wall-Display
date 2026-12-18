import type { PeopleStatus } from '../../../shared/settings'
import { applyPersonCreate } from '../../settings/people'

// Adds a person (`PersonCreate`). The walls, the star chart and the special days
// hear of it as soon as it is saved. A refused body is a 400 with `SettingsRefusal` as `data`.
export default defineEventHandler(async (event): Promise<PeopleStatus> => {
  const body = await readBody<unknown>(event)
  saveSettingsChange(raw => applyPersonCreate(raw, body))
  setResponseStatus(event, 201)
  return readPeopleStatus()
})
