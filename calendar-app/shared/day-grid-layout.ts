import { addDays, dayOfWeek, todayIn } from './dates'
import { entriesOn, eventSpan } from './event-days'
import type { EventSpan } from './event-days'
import { formatTime } from './format'
import { itemPeople } from './month-layout'
import type { ItemPeople } from './month-layout'
import type { DayGrid } from './layouts'
import { SHORT_WEEKDAYS, weekTitle } from './week-layout'
import type { CalendarEvent } from './types/events'

// The day grid's layout (architecture §4.8a): a grid of day tiles, `rows` by
// `columns`, one consecutive day in each, left to right and then top to bottom.
// The view draws this output and adds nothing to it. Pure: no Nuxt or Vue
// imports, no I/O, and no use of the process's local time. Days are
// `YYYY-MM-DD` strings in the display's time zone.
//
// What this is not: it does not fetch events (`dayGridDays` says which days
// are needed), and it does not decide sizes, colours or truncation of text.
// The view tells it how many lines a tile holds (`cellItems`).

/** Lines a tile holds when the caller doesn't say. The last gives way to "+N more" when there are more. */
export const DEFAULT_CELL_ITEMS = 4

const SHORT_MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']

export interface DayGridLayoutInput {
  /** The current moment. Today, and which days and events are past, come from it. */
  now: Date
  /** The display's IANA zone; events are placed on days and given times in it. */
  timeZone: string
  weekStart: 'monday' | 'sunday'
  grid: DayGrid
  /** The day the grid counts from in place of today (the remote's back and forward), or today when left out. The grid's `start` applies to it; today's tile and the past still go by `now`. */
  from?: string
  /** Each event already carries its people. */
  events: CalendarEvent[]
  /** The most lines in a tile, at least 1. `DEFAULT_CELL_ITEMS` when left out. */
  cellItems?: number
  /**
   * The most events a full tile shows above its "+N more" line, from 0 to
   * `cellItems`. The line is shorter than an event, so it can leave room for as
   * many events as a tile without it. `cellItems - 1` when left out.
   */
  overflowItems?: number
}

/** One event in a tile. */
export interface DayGridItem extends ItemPeople {
  event: CalendarEvent
  /** `09:00`, or `Until 11:30` for a timed event that began on an earlier day and ends on this one; `null` for an all-day item. */
  time: string | null
  /** An all-day event, or a timed one that takes the whole day (it began earlier and ends later). */
  allDay: boolean
  /** Ended at or before now. */
  past: boolean
  /** Its line in the tile, from 0. Lines above it can be empty, where a bar in the row runs through them on other days. */
  lane: number
  /** Drawn by one of the layout's `bars` and not in the tile, which only keeps its line free. */
  joined: boolean
}

/** An event of a day or more, or the part of it in one row of tiles: one bar across the days it is on. */
export interface DayGridBar extends ItemPeople {
  event: CalendarEvent
  /** The row of tiles, and the first column, from 0. */
  row: number
  column: number
  /** Columns covered, at least 1. */
  span: number
  /** Its line in every tile it crosses. */
  lane: number
  /** The bar starts on the event's first day, and ends on its last. Otherwise it goes on in another row, off the grid or behind a "+N more". */
  startsHere: boolean
  endsHere: boolean
  /** For a timed event, when it starts and ends (`17:00 to Sun 11:30`), as much of it as is on this bar; `null` for an all-day event, or for a part with neither end. */
  time: string | null
  /** All of the bar's days are before today, or the event ended at or before now. */
  past: boolean
}

export interface DayGridCell {
  /** `YYYY-MM-DD`. */
  date: string
  /** 1 to 31. */
  day: number
  /** `Mon`. */
  weekday: string
  /** `Nov` on the first tile and on the 1st of a month, else `null`. */
  month: string | null
  today: boolean
  /** In a full month: a day of the month before or after, which fills its first or last week. */
  outside: boolean
  /** Before today. */
  past: boolean
  /** The events shown on the day, by `lane`: the bars', then all-day, then timed ones. At most `cellItems`; see `more`. */
  items: DayGridItem[]
  /** The events on the day that are not shown. 0 when everything fits. */
  more: number
  /** All the events on the day, shown or not. */
  count: number
}

export interface DayGridLayout {
  /** `rows * columns` tiles, in order. */
  cells: DayGridCell[]
  /** The bars across the tiles, by row, lane and column. A grid of one column has none: its days are not beside each other. */
  bars: DayGridBar[]
  /** What the grid shows, its year last: `October 2026` for a full month, else its first and last dates as the week's title has them. */
  title: string
  /** `Mon` and so on for each column, when every row has the same ones (seven columns), else `null`. */
  weekdays: string[] | null
}

const LONG_MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December']

const startOfWeek = (date: string, weekStart: 'monday' | 'sunday'): string => addDays(date, -((dayOfWeek(date) - (weekStart === 'monday' ? 1 : 0) + 7) % 7))

/**
 * The rows and columns a grid is drawn with: its own, or for a full month seven
 * columns and the weeks (four to six) that the month of `from` is in.
 */
export function dayGridShape(grid: DayGrid, from: string, weekStart: 'monday' | 'sunday'): DayGrid {
  if (grid.start !== 'month') return grid
  const first = startOfWeek(`${from.slice(0, 7)}-01`, weekStart)
  let rows = 4
  while (addDays(first, rows * 7).slice(0, 7) === from.slice(0, 7)) rows++
  return { rows, columns: 7, start: 'month' }
}

/**
 * The first day of the grid: today, or the first day of the week that today is
 * in (a Monday or a Sunday, by `weekStart`), or of the week that today's month
 * starts in.
 */
export function dayGridFirst(grid: Pick<DayGrid, 'start'>, today: string, weekStart: 'monday' | 'sunday'): string {
  if (grid.start === 'today') return today
  return startOfWeek(grid.start === 'month' ? `${today.slice(0, 7)}-01` : today, weekStart)
}

/**
 * The days a grid shows: `first` is the first tile's date and `last` the last
 * tile's (both included). Add a day to `last` to get the `to` of a fetch range.
 */
export function dayGridDays(grid: DayGrid, today: string, weekStart: 'monday' | 'sunday'): { first: string, last: string } {
  const first = dayGridFirst(grid, today, weekStart)
  const { rows, columns } = dayGridShape(grid, today, weekStart)
  return { first, last: addDays(first, rows * columns - 1) }
}

const DAY_MS = 24 * 60 * 60 * 1000

/** An event that is a bar: it is on more than one day and at least a day long, so a party that ends after midnight stays an event of its evening. */
const isBar = (event: CalendarEvent, span: EventSpan): boolean => span.first < span.last && (event.all_day || span.end - span.start >= DAY_MS)

/** `17:00 to Sun 11:30`, `From 17:00` or `Until Sun 11:30`, by which of the event's ends are on the bar. */
function barTime(event: CalendarEvent, span: EventSpan, timeZone: string, startsHere: boolean, endsHere: boolean): string | null {
  if (event.all_day) return null
  const start = formatTime(new Date(span.start), timeZone)
  const end = `${SHORT_WEEKDAYS[dayOfWeek(todayIn(new Date(span.end), timeZone))]} ${formatTime(new Date(span.end), timeZone)}`
  if (startsHere) return endsHere ? `${start} to ${end}` : `From ${start}`
  return endsHere ? `Until ${end}` : null
}

/**
 * Lays out the grid. In each row of tiles the bars (events of a day or more)
 * take the lowest lines that are free on all their days, by start and then
 * longest first, and each day's other events fill the lines that are left. When
 * a day needs more lines than `cellItems`, it shows the first `overflowItems` of
 * them (by default `cellItems - 1`, so the "+N more" line takes the last line, as
 * in the week by part of day) and `more` counts the rest, and a bar is split
 * round a day that hides it. A day that fits shows everything.
 */
export function dayGridLayout({ now, timeZone, weekStart, grid, from, events, cellItems = DEFAULT_CELL_ITEMS, overflowItems }: DayGridLayoutInput): DayGridLayout {
  const limit = Math.max(1, Math.floor(cellItems))
  const fullLimit = Math.min(limit, Math.max(0, Math.floor(overflowItems ?? limit - 1)))
  const today = todayIn(now, timeZone)
  const nowInstant = now.getTime()
  const start = from ?? today
  const { first, last } = dayGridDays(grid, start, weekStart)
  const { rows, columns } = dayGridShape(grid, start, weekStart)
  const month = grid.start === 'month' ? start.slice(0, 7) : null

  const spans = columns === 1
    ? []
    : events.flatMap((event) => {
        const span = eventSpan(event, timeZone)
        return span && isBar(event, span) ? [{ event, span }] : []
      }).sort((a, b) => a.span.first.localeCompare(b.span.first) || (b.span.end - b.span.start) - (a.span.end - a.span.start) || a.event.id - b.event.id)

  const bars: DayGridBar[] = []
  const cells = Array.from({ length: rows }, (_, row): DayGridCell[] => {
    const dates = Array.from({ length: columns }, (_, column) => addDays(first, row * columns + column))
    // The lines in use on each day.
    const taken = dates.map(() => new Set<number>())
    const lowestFree = (on: readonly number[]): number => {
      let lane = 0
      while (on.some(column => taken[column]!.has(lane))) lane++
      for (const column of on) taken[column]!.add(lane)
      return lane
    }

    const inRow = spans.flatMap(({ event, span }) => {
      const on = dates.flatMap((date, column) => span.first <= date && date <= span.last ? [column] : [])
      return on.length ? [{ event, span, on, lane: lowestFree(on) }] : []
    })
    const barLanes = new Map(inRow.map(bar => [bar.event, bar.lane]))

    const days = dates.map((date, column) => {
      const found = entriesOn(events, date, timeZone)
      const items = [
        ...found.allDay.map(entry => ({ entry, allDay: true })),
        ...found.timed.map(entry => ({ entry, allDay: false })),
      ].map(({ entry, allDay }): DayGridItem => ({
        event: entry.event,
        time: entry.time,
        allDay,
        // An all-day event has no instants of its own in the zone, so it is past only once its day is.
        past: entry.event.all_day ? date < today : entry.end <= nowInstant,
        lane: barLanes.get(entry.event) ?? lowestFree([column]),
        joined: barLanes.has(entry.event),
        ...itemPeople(entry.event),
      })).sort((a, b) => a.lane - b.lane)
      const full = items.some(item => item.lane >= limit)
      return { date, items: full ? items.filter(item => item.lane < fullLimit) : items, full, count: items.length }
    })

    for (const { event, span, on, lane } of inRow) {
      const pieces: number[][] = []
      for (const column of on) {
        if (days[column]!.full && lane >= fullLimit) continue
        const piece = pieces.at(-1)
        if (piece?.at(-1) === column - 1) piece.push(column)
        else pieces.push([column])
      }
      for (const piece of pieces) {
        const startsHere = dates[piece[0]!] === span.first
        const endsHere = dates[piece.at(-1)!] === span.last
        bars.push({
          event,
          row,
          column: piece[0]!,
          span: piece.length,
          lane,
          startsHere,
          endsHere,
          time: barTime(event, span, timeZone, startsHere, endsHere),
          past: dates[piece.at(-1)!]! < today || (!event.all_day && span.end <= nowInstant),
          ...itemPeople(event),
        })
      }
    }

    return days.map(({ date, items, count }, column): DayGridCell => {
      const day = Number(date.slice(8, 10))
      return {
        date,
        day,
        weekday: SHORT_WEEKDAYS[dayOfWeek(date)]!,
        month: (row === 0 && column === 0) || day === 1 ? SHORT_MONTHS[Number(date.slice(5, 7)) - 1]! : null,
        today: date === today,
        outside: month !== null && !date.startsWith(month),
        past: date < today,
        items,
        more: count - items.length,
        count,
      }
    })
  }).flat()

  return {
    cells,
    bars: bars.sort((a, b) => a.row - b.row || a.lane - b.lane || a.column - b.column),
    title: month === null ? weekTitle(first, last) : `${LONG_MONTHS[Number(month.slice(5)) - 1]} ${month.slice(0, 4)}`,
    weekdays: columns === 7 ? cells.slice(0, 7).map(cell => cell.weekday) : null,
  }
}
