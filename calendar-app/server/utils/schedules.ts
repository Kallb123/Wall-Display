import { getSchedules } from '../schedules/state'
import type { SchedulesService } from '../schedules/service'

/**
 * The schedules (PR P.2): `get()` for the current list, and `changed()` after
 * a write, which reloads it and emits `schedules.updated` on the bus. Started
 * at boot by `server/plugins/02.schedules.ts`.
 * Server code only. Call it inside a handler or a later plugin, not at import time.
 */
export function useSchedules(): SchedulesService {
  const service = getSchedules()
  if (!service) {
    throw new Error('useSchedules() was called before the schedules service started. The 02.schedules plugin starts it at boot; call useSchedules() inside a handler or a later plugin, not at import time.')
  }
  return service
}
