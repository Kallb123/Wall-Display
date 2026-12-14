import type { Schedule } from '../../../../shared/schedules'
import { duplicateSchedule } from '../../../schedules/store'

// Copies a schedule as "Copy of …" and answers 201 with the copy. 404 if there
// is no such schedule.
export default defineEventHandler((event): Schedule => {
  const id = getRouterParam(event, 'id') ?? ''
  const copy = duplicateSchedule(useDb(), id, new Date())
  if (!copy) throw createError({ statusCode: 404, statusMessage: 'Not Found', message: `Unknown schedule "${id}"` })
  useSchedules().changed()
  setResponseStatus(event, 201)
  return copy
})
