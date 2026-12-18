import type { PeopleStatus } from '../../../../shared/settings'
import { applyPersonRemove } from '../../../settings/people'

// Removes a person. Refused (400, in `problems`) while a calendar has them as its
// default person, a group or a calendar rule lists them, and when they are the last.
export default defineEventHandler((event): PeopleStatus => {
  const id = getRouterParam(event, 'id') ?? ''
  saveSettingsChange(raw => applyPersonRemove(raw, id))
  return readPeopleStatus()
})
