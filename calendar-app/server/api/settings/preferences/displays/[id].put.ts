import type { PreferencesStatus } from '../../../../../shared/settings'
import { PreferencesRefusedError } from '../../../../settings/store'

// Saves (`set`) some of one display's preferences into the config, and answers
// with all of them. The change is live: the
// display's sockets are sent its new settings and the services read them again.
// 404 for a display that is not in the config, and a refused value is a 400 with
// a message per key as `data.fields`, with nothing saved. A `schedule` must name
// a schedule in the library (or be null), which only this route can check, as
// the library is in the database. The PIN middleware already guards every PUT
// under /api.
export default defineEventHandler(async (event): Promise<PreferencesStatus> => {
  const id = getRouterParam(event, 'id') ?? ''
  const body = await readBody<unknown>(event)
  return answeringPreferenceErrors(() => {
    const schedule = preferenceToSet(body, 'schedule')
    if (typeof schedule === 'string' && !useSchedules().get().some(candidate => candidate.id === schedule)) {
      throw new PreferencesRefusedError({ schedule: `is "${schedule}", which is not a schedule in the library` })
    }
    return useSettings().updateDisplay(id, body)
  })
})
