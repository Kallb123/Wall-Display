import { showsPhotos } from '../../shared/display'
import type { OverrideDates, Schedule, ScheduleEntry, ScheduleInput, ScheduleStep } from '../../shared/schedules'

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

/** What is wrong with the day or scene an override follows, or null. */
function followedProblem(dates: OverrideDates, { specialDayIds, sceneIds }: ScheduleStepContext): string | null {
  if (dates.type !== 'special_day') return null
  if (dates.special_day !== undefined && !specialDayIds.includes(dates.special_day)) return `special_day "${dates.special_day}" is not a special day`
  if (dates.scene !== undefined && !sceneIds.includes(dates.scene)) return `scene "${dates.scene}" is not a special day scene`
  return null
}

/** What is wrong with what a step shows, or null. */
function viewProblem(step: ScheduleStep, { layoutIds, sceneIds, photosConfigured }: ScheduleStepContext): string | null {
  switch (step.view) {
    case 'custom':
      return step.layout === undefined || layoutIds.includes(step.layout) ? null : `layout "${step.layout}" is not a layout`
    case 'scene':
      return step.scene === undefined || sceneIds.includes(step.scene) ? null : `scene "${step.scene}" is not a special day scene`
    default:
      return photosConfigured || !showsPhotos(step.view) ? null : `view ${step.view} needs a photo source, and none is set up`
  }
}

/** What is wrong with the photo feed a step names, or null. */
function feedProblem(feed: string | undefined, feeds: readonly string[]): string | null {
  if (feed === undefined || feeds.includes(feed)) return null
  const known = feeds.length > 0 ? `use ${feeds.join(', ')}` : 'there is no photos block in the config'
  return `photo_feed "${feed}" is not a photo feed that is set up (${known}), or leave it out for the layout's or the display's own choice`
}

/** The first problem with the steps of a list of entries, which is at `at`, or null. */
function entriesProblem(entries: readonly Pick<ScheduleEntry, 'action'>[], at: string, context: ScheduleStepContext): string | null {
  for (const [i, { action }] of entries.entries()) {
    if (action.type !== 'playlist') continue
    for (const [j, step] of action.steps.entries()) {
      const problem = viewProblem(step, context) ?? feedProblem(step.photo_feed, context.feeds)
      if (problem) return `${at}.${i}.action.steps.${j}.${problem}`
    }
  }
  return null
}

/**
 * The first problem with what the steps of a schedule point at, as a message
 * that names the field, or null if all is well. The shape of the schedule is
 * the schema's business; this is only what lives elsewhere (the layout library
 * and the photo setup), as `server/layouts/feeds.ts` is for a layout.
 */
export function checkScheduleSteps(input: ScheduleInput, context: ScheduleStepContext): string | null {
  // A special-day override names a day or a scene that exists, before its steps are looked at.
  for (const [i, { dates }] of input.overrides.entries()) {
    const problem = followedProblem(dates, context)
    if (problem) return `overrides.${i}.dates.${problem}`
  }
  const inWeek = entriesProblem(input.entries, 'entries', context)
  if (inWeek) return inWeek
  for (const [i, { entries }] of input.overrides.entries()) {
    const problem = entriesProblem(entries, `overrides.${i}.entries`, context)
    if (problem) return problem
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
