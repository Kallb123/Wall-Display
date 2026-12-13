import { wallTimeOf, zonedWallTimeToUtc } from './zoned-time'

// Time windows on a wall clock (architecture §7.8): "06:30 to 09:00 on
// weekdays", read in a time zone. Pure: no I/O, so the server's schedules and
// the page share it.

export const WEEKDAYS = ['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'] as const
export type Weekday = (typeof WEEKDAYS)[number]

export const DAY_MS = 24 * 60 * 60 * 1000

export interface Day {
  year: number
  month: number
  day: number
}

/** A window of the day that recurs on some weekdays. */
export interface TimeWindow {
  /** "HH:MM". */
  from: string
  /** "HH:MM". A `from` after `to` runs past midnight. */
  to: string
  /** The days the window starts on. */
  days: readonly Weekday[]
}

export interface Occurrence {
  start: Date
  end: Date
}

export function minutesOf(time: string): { hour: number, minute: number } {
  const [hour, minute] = time.split(':').map(Number)
  return { hour: hour!, minute: minute! }
}

/** The calendar day `offset` days from `day`, with the month and year carried. */
export function shiftDay(day: Day, offset: number): Day {
  const moved = new Date(Date.UTC(day.year, day.month - 1, day.day + offset))
  return { year: moved.getUTCFullYear(), month: moved.getUTCMonth() + 1, day: moved.getUTCDate() }
}

export function weekdayOf(day: Day): Weekday {
  // getUTCDay is 0 for Sunday; WEEKDAYS starts on Monday.
  return WEEKDAYS[(new Date(Date.UTC(day.year, day.month - 1, day.day)).getUTCDay() + 6) % 7]!
}

export function dayOf(instant: Date, timeZone: string): Day {
  const { year, month, day } = wallTimeOf(instant, timeZone)
  return { year, month, day }
}

/**
 * The occurrence a window opens on `day` (the day it starts on), or null if the
 * window does not run that day, or the clocks make its end no later than its
 * start (possible only on a day they change). A window with `from` after `to`
 * ends the next day, and `days` always names the day it starts. A wall time
 * the clocks skip moves forward by the gap, and one shown twice is the first.
 */
export function occurrenceOn(window: TimeWindow, timeZone: string, day: Day): Occurrence | null {
  if (!window.days.includes(weekdayOf(day))) return null
  const from = minutesOf(window.from)
  const to = minutesOf(window.to)
  const wraps = from.hour * 60 + from.minute > to.hour * 60 + to.minute
  const endDay = wraps ? shiftDay(day, 1) : day
  const start = zonedWallTimeToUtc({ ...day, hour: from.hour, minute: from.minute }, timeZone)
  const end = zonedWallTimeToUtc({ ...endDay, hour: to.hour, minute: to.minute }, timeZone)
  return end.getTime() > start.getTime() ? { start, end } : null
}

/** The occurrences a window opens on the local days from `first` to `last`, both included. */
export function occurrencesBetweenDays(window: TimeWindow, timeZone: string, first: Day, last: Day): Occurrence[] {
  const found: Occurrence[] = []
  const count = Math.round((Date.UTC(last.year, last.month - 1, last.day) - Date.UTC(first.year, first.month - 1, first.day)) / DAY_MS)
  for (let offset = 0; offset <= count; offset++) {
    const occurrence = occurrenceOn(window, timeZone, shiftDay(first, offset))
    if (occurrence) found.push(occurrence)
  }
  return found
}

/** Whether one of the window's occurrences is open at `instant` (its start included, its end not). */
export function windowInProgress(window: TimeWindow, timeZone: string, instant: Date): boolean {
  const today = dayOf(instant, timeZone)
  // A window that wraps past midnight started yesterday; the zone's offset can move a day either way, so a day more is looked at.
  return occurrencesBetweenDays(window, timeZone, shiftDay(today, -2), shiftDay(today, 1))
    .some(occurrence => occurrence.start.getTime() <= instant.getTime() && instant.getTime() < occurrence.end.getTime())
}
