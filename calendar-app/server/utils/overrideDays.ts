import type { OverrideDays, Schedule } from '../../shared/schedules'
import { overrideDaysOf, overrideDaysOfLibrary } from '../schedules/overrideDays'
import type { SceneLook } from '../../shared/display'
import { sceneLooksOfLibrary } from '../schedules/sceneLooks'
import { specialDayPeople } from '../special-days/people'
import { listScenes } from '../special-days/scenes'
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

/** What `schedules.updated` carries as `scene_looks` (PR P.10): every scene a step of the library shows, as the preview route resolves it. */
export function useLibrarySceneLooks(): Record<string, SceneLook> {
  return sceneLooksOfLibrary(useSchedules().get(), () => ({ days: listSpecialDays(useDb()), scenes: listScenes(useDb()), people: specialDayPeople(useSettings().config()) }), useConfig().timezone, new Date())
}
