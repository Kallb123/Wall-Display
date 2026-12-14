import type { ScheduleRunner } from './runner'

// Holds the running schedule runner between the control plugin and a hot reload, so the old one is stopped first. Not auto-imported.
let current: ScheduleRunner | undefined

export function setScheduleRunner(runner: ScheduleRunner | undefined): void {
  current = runner
}

export function getScheduleRunner(): ScheduleRunner | undefined {
  return current
}
