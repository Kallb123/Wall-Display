import type { PeopleStatus } from '../../../shared/settings'
import { applyGroupCreate } from '../../settings/people'

// Adds a group (`GroupCreate`). An event for the group is for each member.
export default defineEventHandler(async (event): Promise<PeopleStatus> => {
  const body = await readBody<unknown>(event)
  saveSettingsChange(raw => applyGroupCreate(raw, body))
  setResponseStatus(event, 201)
  return readPeopleStatus()
})
