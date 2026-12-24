import { shownByChoice } from '../../shared/premade-layouts'
import type { Schedule } from '../../shared/schedules'

/** The names of the library schedules (PR P.2) with a playlist step, in the week or in an override (P.9), that shows layout `id`, each once. */
export function librarySchedulesUsingLayout(schedules: readonly Schedule[], id: string): string[] {
  return schedules
    .filter(schedule => [...schedule.entries, ...schedule.overrides.flatMap(override => override.entries)].some(entry => entry.action.type === 'playlist' && entry.action.steps.some(step => step.view === 'custom' && step.layout === id)))
    .map(schedule => schedule.name)
}

/** The user's layout that `night_layout` (what auto brightness shows in a dark room) names, when it is not one of `layoutIds`. Undefined when it is, for a pre-made layout and for none. */
export function unknownNightLayout(nightLayout: string | null | undefined, layoutIds: readonly string[]): string | undefined {
  if (nightLayout === null || nightLayout === undefined) return undefined
  const { layout } = shownByChoice(nightLayout)
  return layout === null || layoutIds.includes(layout) ? undefined : layout
}
