import type { PeopleStatus } from '../../../../shared/settings'
import { applyGroupUpdate } from '../../../settings/people'

// Replaces a group with the body (`GroupBody`: the whole group, without its id).
export default defineEventHandler(async (event): Promise<PeopleStatus> => {
  const id = getRouterParam(event, 'id') ?? ''
  const body = await readBody<unknown>(event)
  saveSettingsChange(raw => applyGroupUpdate(raw, id, body))
  return readPeopleStatus()
})
