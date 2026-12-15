import { showsPhotos } from '../../shared/display'
import type { Schedule, ScheduleInput } from '../../shared/schedules'

/** What the steps of a schedule are checked against: the library and the photo setup, read when the schedule is saved. */
export interface ScheduleStepContext {
  /** The ids of the custom layouts in the library. */
  layoutIds: readonly string[]
  /** Whether there is a `photos` block, or sharing, to draw photos from. */
  photosConfigured: boolean
  /** The photo feed ids that are set up, as `configuredFeedIds` lists them. */
  feeds: readonly string[]
  /** The ids of the special days (PR P.9): what an override that follows one may name. */
  specialDayIds: readonly string[]
  /** The ids of the special day scenes: what an override that follows a scene, or a scene step (PR P.10), may name. */
  sceneIds: readonly string[]
}

/**
 * The first problem with what the steps of a schedule point at, as a message
 * that names the field, or null if all is well. The shape of the schedule is
 * the schema's business; this is only what lives elsewhere (the layout library
 * and the photo setup), as `server/layouts/feeds.ts` is for a layout.
 */
export function checkScheduleSteps(input: ScheduleInput, context: ScheduleStepContext): string | null {
  const lists = [
    ...input.entries.map((entry, i) => ({ at: `entries.${i}`, entry })),
    ...input.overrides.flatMap((override, i) => override.entries.map((entry, j) => ({ at: `overrides.${i}.entries.${j}`, entry }))),
  ]
  // A special-day override names a day or a scene that exists, before its steps are looked at.
  for (const [i, override] of input.overrides.entries()) {
    const { dates } = override
    if (dates.type !== 'special_day') continue
    if (dates.special_day !== undefined && !context.specialDayIds.includes(dates.special_day)) return `overrides.${i}.dates.special_day "${dates.special_day}" is not a special day`
    if (dates.scene !== undefined && !context.sceneIds.includes(dates.scene)) return `overrides.${i}.dates.scene "${dates.scene}" is not a special day scene`
  }
  for (const { at: entryAt, entry } of lists) {
    if (entry.action.type !== 'playlist') continue
    for (const [j, step] of entry.action.steps.entries()) {
      const at = `${entryAt}.action.steps.${j}`
      if (step.view === 'custom' && step.layout !== undefined && !context.layoutIds.includes(step.layout)) {
        return `${at}.layout "${step.layout}" is not a layout`
      }
      if (step.view === 'scene' && step.scene !== undefined && !context.sceneIds.includes(step.scene)) {
        return `${at}.scene "${step.scene}" is not a special day scene`
      }
      if (step.view !== 'scene' && showsPhotos(step.view) && !context.photosConfigured) {
        return `${at}.view ${step.view} needs a photo source, and none is set up`
      }
      if (step.photo_feed !== undefined && !context.feeds.includes(step.photo_feed)) {
        return `${at}.photo_feed "${step.photo_feed}" is not a photo feed that is set up (${context.feeds.length > 0 ? `use ${context.feeds.join(', ')}` : 'there is no photos block in the config'}), or leave it out for the layout's or the display's own choice`
      }
    }
  }
  return null
}

/** The overrides that follow special day `id` by name, as `schedule "Holidays" override "Christmas Day"`, for the message that refuses a delete. */
export function overridesFollowingSpecialDay(schedules: readonly Schedule[], id: string): string[] {
  return overridesFollowing(schedules, dates => dates.special_day === id)
}

/** The overrides that follow scene `id`, named the same way. */
export function overridesFollowingScene(schedules: readonly Schedule[], id: string): string[] {
  return overridesFollowing(schedules, dates => dates.scene === id)
}

function overridesFollowing(schedules: readonly Schedule[], follows: (dates: { special_day?: string | undefined, scene?: string | undefined }) => boolean): string[] {
  return schedules.flatMap(schedule => schedule.overrides
    .filter(override => override.dates.type === 'special_day' && follows(override.dates))
    .map(override => `schedule "${schedule.name}" override "${override.name}"`))
}

/** The names of the schedules with a step, in the week or in an override, that shows scene `id`, each once, for the message that refuses a delete. */
export function schedulesShowingScene(schedules: readonly Schedule[], id: string): string[] {
  return schedules
    .filter(schedule => [...schedule.entries, ...schedule.overrides.flatMap(override => override.entries)].some(entry => entry.action.type === 'playlist' && entry.action.steps.some(step => step.view === 'scene' && step.scene === id)))
    .map(schedule => schedule.name)
}
