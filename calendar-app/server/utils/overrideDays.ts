import type { OverrideDays, Schedule } from '../../shared/schedules'
import { overrideDaysOf, overrideDaysOfLibrary } from '../schedules/overrideDays'
import { listSpecialDays } from '../special-days/store'

/**
 * The dates the special-day overrides of `schedule` cover from now (PR P.9),
 * for the runner and the screen timetable. Server code only.
 */
export function useOverrideDays(schedule: Schedule): OverrideDays {
  if (!schedule.overrides.some(override => override.dates.type === 'special_day')) return {}
  return overrideDaysOf(schedule, listSpecialDays(useDb()), useConfig().timezone, new Date())
}

/** The same for every schedule in the library, by schedule id: what `schedules.updated` carries as `override_days`. */
export function useLibraryOverrideDays(): Record<string, Record<string, string[]>> {
  return overrideDaysOfLibrary(useSchedules().get(), () => listSpecialDays(useDb()), useConfig().timezone, new Date())
}
