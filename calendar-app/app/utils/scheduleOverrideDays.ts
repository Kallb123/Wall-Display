import { z } from 'zod'
import type { OverrideDays } from '../../shared/schedules'

// The dates the server resolves for each special-day override (PR P.9), as the
// wall keeps them: `{ [scheduleId]: { [overrideId]: ['2026-12-25', ...] } }`.
// Read defensively, because they come off a socket or out of storage: anything
// that is not that shape is the same as having none.

export const scheduleOverrideDaysSchema = z.record(z.string(), z.record(z.string(), z.array(z.string().regex(/^\d{4}-\d{2}-\d{2}$/))))

export type ScheduleOverrideDays = Record<string, Record<string, string[]>>

/** `value` as override days by schedule, or `{}` when it is missing or the wrong shape. */
export function parseScheduleOverrideDays(value: unknown): ScheduleOverrideDays {
  const parsed = scheduleOverrideDaysSchema.safeParse(value)
  return parsed.success ? parsed.data : {}
}

/** The override days of one schedule, or `{}`. */
export function overrideDaysOf(all: ScheduleOverrideDays | undefined, scheduleId: string | null | undefined): OverrideDays {
  return (all && scheduleId ? all[scheduleId] : undefined) ?? {}
}
