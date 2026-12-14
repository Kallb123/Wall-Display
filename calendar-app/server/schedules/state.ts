import type { SchedulesService } from './service'

// Holds the running schedules service between the schedules plugin and useSchedules(). Not auto-imported.
let current: SchedulesService | undefined

export function setSchedules(service: SchedulesService | undefined): void {
  current = service
}

export function getSchedules(): SchedulesService | undefined {
  return current
}
