import type { Schedule } from '../../shared/schedules'
import type { AppConfig } from '../config/schema'

/** A schedule rule that names a layout, for the message that refuses a delete. */
export interface ScheduleUse {
  display: string
  schedule: string
}

/**
 * The schedules in the config with a rule that shows layout `id` (PR 5.17),
 * each once. The layout lives in SQLite and the schedule in config.yaml, so
 * this is one of the two places the two meet; `librarySchedulesUsingLayout` is the other.
 */
export function schedulesUsingLayout(displays: AppConfig['displays'], id: string): ScheduleUse[] {
  const uses: ScheduleUse[] = []
  for (const display of displays) {
    for (const schedule of display.schedules) {
      if (schedule.rules.some(rule => rule.layout === id)) uses.push({ display: display.id, schedule: schedule.id })
    }
  }
  return uses
}

/** The names of the library schedules (PR P.2) with a playlist step, in the week or in an override (P.9), that shows layout `id`, each once. */
export function librarySchedulesUsingLayout(schedules: readonly Schedule[], id: string): string[] {
  return schedules
    .filter(schedule => [...schedule.entries, ...schedule.overrides.flatMap(override => override.entries)].some(entry => entry.action.type === 'playlist' && entry.action.steps.some(step => step.view === 'custom' && step.layout === id)))
    .map(schedule => schedule.name)
}
