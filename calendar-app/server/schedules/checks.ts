import { showsPhotos } from '../../shared/display'
import type { ScheduleInput } from '../../shared/schedules'

/** What the steps of a schedule are checked against: the library and the photo setup, read when the schedule is saved. */
export interface ScheduleStepContext {
  /** The ids of the custom layouts in the library. */
  layoutIds: readonly string[]
  /** Whether there is a `photos` block, or sharing, to draw photos from. */
  photosConfigured: boolean
  /** The photo feed ids that are set up, as `configuredFeedIds` lists them. */
  feeds: readonly string[]
}

/**
 * The first problem with what the steps of a schedule point at, as a message
 * that names the field, or null if all is well. The shape of the schedule is
 * the schema's business; this is only what lives elsewhere (the layout library
 * and the photo setup), as `server/layouts/feeds.ts` is for a layout.
 */
export function checkScheduleSteps(input: ScheduleInput, context: ScheduleStepContext): string | null {
  for (const [i, entry] of input.entries.entries()) {
    if (entry.action.type !== 'playlist') continue
    for (const [j, step] of entry.action.steps.entries()) {
      const at = `entries.${i}.action.steps.${j}`
      if (step.view === 'custom' && step.layout !== undefined && !context.layoutIds.includes(step.layout)) {
        return `${at}.layout "${step.layout}" is not a layout`
      }
      if (showsPhotos(step.view) && !context.photosConfigured) {
        return `${at}.view ${step.view} needs a photo source, and none is set up`
      }
      if (step.photo_feed !== undefined && !context.feeds.includes(step.photo_feed)) {
        return `${at}.photo_feed "${step.photo_feed}" is not a photo feed that is set up (${context.feeds.length > 0 ? `use ${context.feeds.join(', ')}` : 'there is no photos block in the config'}), or leave it out for the layout's or the display's own choice`
      }
    }
  }
  return null
}
