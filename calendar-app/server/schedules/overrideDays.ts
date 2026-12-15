import { addDays, todayIn } from '../../shared/dates'
import { OVERRIDE_DAYS_AHEAD, resolveOverrideDays } from '../../shared/schedules'
import type { Schedule } from '../../shared/schedules'
import { occurrenceIn } from '../../shared/special-days'
import type { SpecialDay } from '../../shared/special-days'

// The dates of the special-day overrides (docs/schedules-plan.md §2.2). The
// evaluator never works out special days itself: the server lists, for each
// override that follows a special day or a scene, the local dates it covers
// from two days ago (an entry that began yesterday may still be running) to
// `OVERRIDE_DAYS_AHEAD` days ahead, and sends them with the schedule. Pure, so
// a test passes the special days and the clock.

/** How many days back the lists start: yesterday's entry may run into today, and the day before is slack for a clock that is behind. */
export const OVERRIDE_DAYS_BEHIND = 2

/** The dates `day` falls on from `from` to `to` (`YYYY-MM-DD`, both included). 29 February is kept on the 28th in a year without one, and a day that has not started yet (`since_year`) has none. */
export function specialDayDatesBetween(day: SpecialDay, from: string, to: string): string[] {
  const dates: string[] = []
  for (let year = Number(from.slice(0, 4)); year <= Number(to.slice(0, 4)); year++) {
    const date = occurrenceIn(day, year)
    if (date !== null && date >= from && date <= to) dates.push(date)
  }
  return dates
}

/** The dates each special-day override of `schedule` covers around `now` in `timeZone`, by override id. Empty when the schedule has none of that kind. */
export function overrideDaysOf(schedule: Pick<Schedule, 'overrides'>, specialDays: readonly SpecialDay[], timeZone: string, now: Date): Record<string, string[]> {
  const today = todayIn(now, timeZone)
  const from = addDays(today, -OVERRIDE_DAYS_BEHIND)
  const to = addDays(today, OVERRIDE_DAYS_AHEAD)
  return resolveOverrideDays(schedule, specialDays, day => specialDayDatesBetween(day, from, to))
}

/**
 * The override days of every schedule in the library, by schedule id, as the
 * socket sends them. `listSpecialDays` is only called when some schedule has an
 * override that follows a special day or a scene.
 */
export function overrideDaysOfLibrary(schedules: readonly Schedule[], listSpecialDays: () => readonly SpecialDay[], timeZone: string, now: Date): Record<string, Record<string, string[]>> {
  const follows = (schedule: Schedule) => schedule.overrides.some(override => override.dates.type === 'special_day')
  const days = schedules.some(follows) ? listSpecialDays() : []
  return Object.fromEntries(schedules.map(schedule => [schedule.id, follows(schedule) ? overrideDaysOf(schedule, days, timeZone, now) : {}]))
}
