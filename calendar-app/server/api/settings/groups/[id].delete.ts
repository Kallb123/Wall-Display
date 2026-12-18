import type { PeopleStatus } from '../../../../shared/settings'
import { applyGroupRemove } from '../../../settings/people'

// Removes a group. Refused (400, in `problems`) while a calendar rule lists it.
export default defineEventHandler((event): PeopleStatus => {
  const id = getRouterParam(event, 'id') ?? ''
  saveSettingsChange(raw => applyGroupRemove(raw, id))
  return readPeopleStatus()
})
