// Time zone maths for the sources, done with `Intl` alone so the answer never
// depends on the time zone of the process (a container is usually UTC, a
// laptop is not). Pure: no I/O. The zone maths lives in shared/zoned-time.ts.

import { wallTimeOf, zonedWallTimeToUtc } from '../../shared/zoned-time'
import type { SyncWindow } from './types'

export { isKnownTimeZone, wallTimeOf, zonedWallTimeToUtc } from '../../shared/zoned-time'
export type { WallTime } from '../../shared/zoned-time'

/**
 * The window of whole months a sync keeps events for, in `timeZone`: from
 * local midnight on the 1st of the month `monthsBack` before the current one,
 * up to (not including) local midnight on the 1st of the month after the one
 * `monthsAhead` ahead.
 */
export function syncWindow(now: Date, timeZone: string, monthsBack: number, monthsAhead: number): SyncWindow {
  const { year, month } = wallTimeOf(now, timeZone)
  const current = year * 12 + (month - 1)
  const firstOfMonth = (monthIndex: number) =>
    zonedWallTimeToUtc({ year: Math.floor(monthIndex / 12), month: (monthIndex % 12) + 1, day: 1 }, timeZone)
  return {
    start: firstOfMonth(current - monthsBack),
    end: firstOfMonth(current + monthsAhead + 1),
  }
}
