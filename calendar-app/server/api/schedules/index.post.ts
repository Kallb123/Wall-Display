import type { Schedule } from '../../../shared/schedules'
import { parseScheduleBody } from '../../schedules/body'
import { createSchedule } from '../../schedules/store'

// Adds a schedule and answers 201 with it, id included. A bad body is a 400
// that names the field, as is a step that names a layout that does not exist,
// a view that needs photos with none set up, or a photo feed that is not set up,
// and a name another schedule has is a 409. With `remote.pin` set the PIN
// middleware has already checked the `x-wallcal-pin` header.
export default defineEventHandler(async (event): Promise<Schedule> => {
  const input = await readValidatedBody(event, parseScheduleBody)
  checkScheduleBody(input)
  const created = answeringScheduleErrors(() => createSchedule(useDb(), input, new Date()))
  useSchedules().changed()
  setResponseStatus(event, 201)
  return created
})
