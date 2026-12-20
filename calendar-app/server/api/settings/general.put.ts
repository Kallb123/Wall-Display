import type { BehaviourSettings } from '../../../shared/settings'
import { applyGeneral } from '../../settings/behaviour'

// Saves the time zone and the months of events kept (`GeneralUpdate`). The walls, the schedules and the calendars follow at once.
export default defineEventHandler(async (event): Promise<BehaviourSettings> => {
  const body = await readBody<unknown>(event)
  saveSettingsChange(raw => applyGeneral(raw, body))
  return readBehaviourSettings()
})
