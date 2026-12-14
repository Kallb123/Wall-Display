import type { ScheduleInput } from '../../shared/schedules'
import { configuredFeedIds } from '../layouts/feeds'
import { checkScheduleSteps } from '../schedules/checks'
import { getPhotoPools } from '../photoPools/state'

/**
 * Refuses (400) a schedule body whose steps name a layout that is not in the
 * library, a view that needs photos when none are set up, or a photo feed that
 * is not set up (the message lists the ones that are). Read from the settings,
 * so a feed added on the settings page counts at once.
 */
export function checkScheduleBody(input: ScheduleInput): void {
  const { photos, share } = useSettings().config()
  const message = checkScheduleSteps(input, {
    layoutIds: useLayouts().get().map(layout => layout.id),
    photosConfigured: photos !== undefined || share?.enabled === true,
    feeds: configuredFeedIds(photos, getPhotoPools()?.ids() ?? [], share),
  })
  if (message) throw createError({ statusCode: 400, statusMessage: 'Bad Request', message })
}
