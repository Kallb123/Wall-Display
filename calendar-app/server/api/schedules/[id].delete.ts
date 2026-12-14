import { deleteSchedule } from '../../schedules/store'

// Deletes a schedule and answers 204, or 404 if there is no such schedule. A
// display that runs it is left with none: its saved `schedule` becomes null
// (the settings page asks before deleting one that is in use).
export default defineEventHandler((event): null => {
  const id = getRouterParam(event, 'id') ?? ''
  if (!deleteSchedule(useDb(), id)) throw createError({ statusCode: 404, statusMessage: 'Not Found', message: `Unknown schedule "${id}"` })
  const settings = useSettings()
  for (const display of settings.config().displays) {
    if (display.schedule === id) settings.updateDisplay(display.id, { set: { schedule: null } })
  }
  useSchedules().changed()
  setResponseStatus(event, 204)
  return null
})
