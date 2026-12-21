import { addDays, todayIn } from '../../shared/dates'
import { entriesOn } from '../../shared/event-days'
import type { DayEntry } from '../../shared/event-days'
import { formatFullDate, formatLongDate, formatWeekday } from '../../shared/format'
import type { CalendarEvent } from '../../shared/types/events'

// What the agenda view shows: today and tomorrow, each as all-day items then
// timed ones, with a "now" marker in today's (or a browsed day and the one
// after it). Days are `YYYY-MM-DD` strings in
// the display's time zone and the arithmetic is on UTC dates, never the
// process's local time, so a day is 23 or 25 hours long on a clock change
// without anything special happening here. Pure: no Nuxt or Vue imports.

/** One row of a day. */
export interface AgendaItem {
  event: CalendarEvent
  /** `09:00`, or `Until 11:30` for an event that began on an earlier day. `null` for an all-day row. */
  time: string | null
  /** Today only: a timed event that has ended. */
  past: boolean
  /** Today only: a timed event that is on now. */
  ongoing: boolean
}

export interface AgendaDay {
  /** `YYYY-MM-DD`. */
  date: string
  /** `Today`, `Tomorrow` or `Yesterday`, else the weekday. */
  label: string
  /** Whether the label is the weekday, as it is for a pinned day that isn't near today. */
  isWeekday: boolean
  /** Whether it is today, the only day with a marker, past and ongoing events, and the current weather. */
  isToday: boolean
  /** `Wednesday 28 October`, or without the weekday (and with the year when it isn't this one) when that is the label. */
  longDate: string
  /** Shown first. Includes a timed event that covers the whole day. */
  allDay: AgendaItem[]
  timed: AgendaItem[]
  /** Today only: the "now" marker goes before this index of `timed` (its length if every event has started). */
  marker: number | null
  /** How many items did not fit and are summarised as "+N more". */
  more: number
}

export interface AgendaOptions {
  /** The most rows a day can hold, counting the "+N more" row but not the marker: one number for both days, or the first's and then the second's. */
  maxRows?: number | readonly [first: number, second: number]
  /** The first of the two days, `YYYY-MM-DD`. Today when left out. */
  from?: string
}

/** What fits in a column at the size the wall draws it. */
export const DEFAULT_MAX_ROWS = 8

/**
 * What fits in the portrait stage's two stacked cards (PR 5.11), found by
 * measuring: with 56 px of padding and a header of about 300 px, today's card
 * (1382 px) holds eight 92 px rows with the "now" marker and a gap between
 * each (a ninth overflows by about 25 px), and tomorrow's (986 px) holds five. test/visual/portrait.spec.ts checks that
 * a full card cuts no row.
 */
export const PORTRAIT_MAX_ROWS = [8, 5] as const

/** An item with what its sorting needs: instants in ms, and the day it starts on. */
interface Entry {
  item: AgendaItem
  start: number
  end: number
  startDate: string
}

/** Every item on `date`, sorted: all-day first, then timed. `now` is only used for today's flags. Which day an event is on is decided in shared/event-days. */
function agendaEntriesOn(events: CalendarEvent[], date: string, isToday: boolean, now: Date, timeZone: string): { allDay: Entry[], timed: Entry[] } {
  const found = entriesOn(events, date, timeZone)
  const nowMs = now.getTime()
  const entry = (day: DayEntry): Entry => ({
    item: {
      event: day.event,
      time: day.time,
      // Only a timed entry has a state: an all-day row is never over or on now.
      past: day.time !== null && isToday && day.end <= nowMs,
      ongoing: day.time !== null && isToday && day.start <= nowMs && nowMs < day.end,
    },
    start: day.start,
    end: day.end,
    startDate: day.startDate,
  })
  return { allDay: found.allDay.map(entry), timed: found.timed.map(entry) }
}

/**
 * Trims a day to `maxRows` rows. Today's past events go first, earliest first
 * and without a mention: they are the least use, and "+N more" is for what is
 * still to come. If that isn't enough, one row becomes "+N more" and the last
 * items go, timed before all-day.
 */
function fit(allDay: Entry[], timed: Entry[], isToday: boolean, maxRows: number): { allDay: Entry[], timed: Entry[], more: number } {
  let keptTimed = timed
  const excess = allDay.length + timed.length - maxRows
  if (excess <= 0) return { allDay, timed, more: 0 }

  if (isToday) {
    const past = timed.filter(entry => entry.item.past).slice(0, excess)
    keptTimed = timed.filter(entry => !past.includes(entry))
    if (excess <= past.length) return { allDay, timed: keptTimed, more: 0 }
  }

  const more = allDay.length + keptTimed.length - (maxRows - 1)
  const cutTimed = Math.min(more, keptTimed.length)
  keptTimed = keptTimed.slice(0, keptTimed.length - cutTimed)
  return { allDay: allDay.slice(0, allDay.length - (more - cutTimed)), timed: keptTimed, more }
}

/** A day's name and date: both in words near today, else the weekday as its name. */
function dayNames(date: string, today: string): Pick<AgendaDay, 'label' | 'isWeekday' | 'longDate'> {
  // Noon UTC is on `date` whatever the zone, so the formatters read the right day.
  const noon = new Date(`${date}T12:00:00Z`)
  const near = date === today ? 'Today' : date === addDays(today, 1) ? 'Tomorrow' : date === addDays(today, -1) ? 'Yesterday' : null
  if (near) return { label: near, isWeekday: false, longDate: formatLongDate(noon, 'UTC') }
  const full = formatFullDate(noon, 'UTC')
  return { label: formatWeekday(noon, 'UTC'), isWeekday: true, longDate: date.slice(0, 4) === today.slice(0, 4) ? full.replace(/ \d{4}$/, '') : full }
}

/** Today and tomorrow in the display's zone (or `from` and the day after it), ready to draw. Always two days, whatever the events. */
export function agendaDays(events: CalendarEvent[], now: Date, timeZone: string, options: AgendaOptions = {}): [AgendaDay, AgendaDay] {
  const limits = options.maxRows ?? DEFAULT_MAX_ROWS
  const [firstRows, secondRows] = (typeof limits === 'number' ? [limits, limits] : limits).map(rows => Math.max(1, Math.floor(rows))) as [number, number]
  const today = todayIn(now, timeZone)

  const build = (date: string, maxRows: number): AgendaDay => {
    const isToday = date === today
    const found = agendaEntriesOn(events, date, isToday, now, timeZone)
    const shown = fit(found.allDay, found.timed, isToday, maxRows)

    // The entries are in start order, so the ones that have begun come first.
    let marker: number | null = null
    if (isToday) {
      const next = shown.timed.findIndex(entry => entry.start > now.getTime())
      marker = next === -1 ? shown.timed.length : next
    }

    return {
      date,
      ...dayNames(date, today),
      isToday,
      allDay: shown.allDay.map(entry => entry.item),
      timed: shown.timed.map(entry => entry.item),
      marker,
      more: shown.more,
    }
  }

  const from = options.from ?? today
  return [build(from, firstRows), build(addDays(from, 1), secondRows)]
}
