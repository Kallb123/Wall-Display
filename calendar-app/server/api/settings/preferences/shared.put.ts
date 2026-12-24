import { layoutIdSchema } from '../../../../shared/display'
import type { PreferencesStatus } from '../../../../shared/settings'
import { unknownNightLayout } from '../../../layouts/checks'
import { PreferencesRefusedError } from '../../../settings/store'

// The same as the display one, for the preferences every display shares: the
// photo interval and the auto presence and brightness policies. A `night_layout`
// must be a pre-made layout or one in the library, which only this route can check.
export default defineEventHandler(async (event): Promise<PreferencesStatus> => {
  const body = await readBody<unknown>(event)
  return answeringPreferenceErrors(() => {
    const nightLayout = preferenceToSet(body, 'night_layout')
    const unknown = typeof nightLayout === 'string' && layoutIdSchema.safeParse(nightLayout).success
      ? unknownNightLayout(nightLayout, useLayouts().summaries().map(layout => layout.id))
      : undefined
    if (unknown !== undefined) throw new PreferencesRefusedError({ night_layout: `is "${unknown}", which is not a layout in the library` })
    return useSettings().updateShared(body)
  })
})
