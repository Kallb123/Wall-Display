import type { ScheduleInput } from '../../shared/schedules'
import { configuredFeedIds } from '../layouts/feeds'
import { checkScheduleSteps } from '../schedules/checks'
import { getPhotoPools } from '../photoPools/state'
import { listScenes } from '../special-days/scenes'
import { listSpecialDays } from '../special-days/store'

/**
 * Refuses (400) a schedule body whose steps name a layout that is not in the
 * library, a view that needs photos when none are set up, or a photo feed that
 * is not set up (the message lists the ones that are), a scene step whose scene does not exist, or a special-day override that follows a special day or scene that does not exist. Read from the settings,
 * so a feed added on the settings page counts at once.
 */
export function checkScheduleBody(input: ScheduleInput): void {
  const { photos, share } = useSettings().config()
  const followsScene = input.overrides.some(override => override.dates.type === 'special_day')
  const showsScene = [...input.entries, ...input.overrides.flatMap(override => override.entries)].some(entry => entry.action.type === 'playlist' && entry.action.steps.some(step => step.view === 'scene'))
  const message = checkScheduleSteps(input, {
    layoutIds: useLayouts().get().map(layout => layout.id),
    photosConfigured: photos !== undefined || share?.enabled === true,
    feeds: configuredFeedIds(photos, getPhotoPools()?.ids() ?? [], share),
    // Only a special-day override needs the days, and an override or a scene step the scenes.
    specialDayIds: input.overrides.some(override => override.dates.type === 'special_day') ? listSpecialDays(useDb()).map(day => day.id) : [],
    sceneIds: followsScene || showsScene ? listScenes(useDb()).map(scene => scene.id) : [],
  })
  if (message) throw createError({ statusCode: 400, statusMessage: 'Bad Request', message })
}
