import type { Schedule } from '../../../shared/schedules'
import { listSchedules } from '../../schedules/store'

// Every schedule, by name, for the editors and the remote. Reading is open,
// like the rest of the reads.
export default defineEventHandler((): Schedule[] => {
  return listSchedules(useDb())
})
