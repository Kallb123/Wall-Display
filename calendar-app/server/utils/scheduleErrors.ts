import { ScheduleError } from '../schedules/errors'

/** Runs a schedule write and answers a `ScheduleError` it throws as the HTTP error it stands for. Anything else passes through. */
export function answeringScheduleErrors<T>(run: () => T): T {
  try {
    return run()
  } catch (error) {
    if (!(error instanceof ScheduleError)) throw error
    throw createError({ statusCode: error.statusCode, statusMessage: 'Conflict', message: error.message })
  }
}
