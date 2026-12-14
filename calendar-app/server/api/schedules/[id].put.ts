import type { Schedule } from '../../../shared/schedules'
import { parseScheduleBody } from '../../schedules/body'
import { getSchedule, updateSchedule } from '../../schedules/store'

// Replaces everything the editor sets on a schedule, and answers with it. The
// id stays as it was. 404 if there is no such schedule, a bad body is a 400
// that names the field, as is a step that points at something that is not set
// up, and a name another schedule has is a 409.
export default defineEventHandler(async (event): Promise<Schedule> => {
  const id = getRouterParam(event, 'id') ?? ''
  const db = useDb()
  const unknown = () => createError({ statusCode: 404, statusMessage: 'Not Found', message: `Unknown schedule "${id}"` })
  if (!getSchedule(db, id)) throw unknown()

  const input = await readValidatedBody(event, parseScheduleBody)
  checkScheduleBody(input)
  const updated = answeringScheduleErrors(() => updateSchedule(db, id, input, new Date()))
  if (!updated) throw unknown()
  useSchedules().changed()
  return updated
})
