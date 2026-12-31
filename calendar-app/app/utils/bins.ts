import { addDays, wallClockIn } from '../../shared/dates'
import { eventSpan } from '../../shared/event-days'
import { contrastRatio } from './contrast'
import type { Rgb } from './contrast'
import { layoutPanes } from './layouts'
import { hexToRgb } from './personColour'
import type { Stage } from './views'
import { layoutComponents, paneOptions } from '../../shared/layouts'
import type { WallLayout } from '../../shared/premade-layouts'
import type { CalendarEvent, EventBin } from '../../shared/types/events'

// Bin days. The server marks the events that are one (`bins`), and the wall
// draws those as bins beside the day's number instead of as events. Pure: no
// Nuxt or Vue imports.

/** `events` without the bin days, for every list of events on the wall. */
export const withoutBins = (events: readonly CalendarEvent[]): CalendarEvent[] => events.filter(event => !event.bins)

/** The bins that go on each date (`YYYY-MM-DD`): the day the event starts on, with a bin named twice there once. */
export function binsByDate(events: readonly CalendarEvent[], timeZone: string): Map<string, EventBin[]> {
  const days = new Map<string, EventBin[]>()
  for (const event of events) {
    const date = event.bins && eventSpan(event, timeZone)?.first
    if (!date) continue
    const day = days.get(date) ?? []
    day.push(...event.bins!.types.filter(bin => !day.some(other => other.name === bin.name)))
    days.set(date, day)
  }
  return days
}

/** A warm mid grey. A little of it in every bin takes the edge off strong colours and keeps black and white ones off the page's own. */
const SOFTENER: Rgb = [0xA6, 0x9C, 0x8E]
const SOFTENING = 0.2
/** What a bin's letter can be: `--color-neutral-900`, or a warm white. */
const LETTERS = ['#2E2B25', '#FFFDF8'] as const

/** How a bin of a colour (`#RRGGBB`) is drawn: its colour softened, to sit with the rest of the calendar, and whichever letter colour reads better on that. */
export function binLook(colour: string): { face: string, letter: string } {
  const face = hexToRgb(colour).map((channel, index) => Math.round(channel * (1 - SOFTENING) + SOFTENER[index]! * SOFTENING)) as [number, number, number]
  const [dark, light] = LETTERS
  const contrast = (letter: string) => contrastRatio(hexToRgb(letter), face)
  return { face: `rgb(${face.join(', ')})`, letter: contrast(dark) >= contrast(light) ? dark : light }
}

/** What the wall says the evening before a bin day. */
export interface BinReminder {
  bins: EventBin[]
  text: string
}

/** `HH:MM` as minutes since midnight. */
const minutesOf = (time: string) => Number(time.slice(0, 2)) * 60 + Number(time.slice(3))

/** The reminder to show now, from the time set for it until midnight, or null for none. */
export function binReminder(events: readonly CalendarEvent[], now: Date, timeZone: string): BinReminder | null {
  const { date, minutes } = wallClockIn(now, timeZone)
  const due = events.filter(event => event.bins?.remind_from && minutes >= minutesOf(event.bins.remind_from))
  const bins = binsByDate(due, timeZone).get(addDays(date, 1))
  if (!bins?.length) return null
  // Three names are too long for the narrower places, and the icons say which.
  const what = bins.length > 2 ? `${bins.length} bins` : bins.map(bin => bin.name).join(' and ')
  return { bins, text: `${what} out tonight` }
}

/** Whether a layout has somewhere for the reminder beside today's date: the month's side panel, the Today panel or an agenda that starts today. Any other gets a pill at the foot of the wall. */
export function layoutShowsReminder(layout: WallLayout, stage: Stage, startsToday: boolean): boolean {
  const panes = layoutPanes(stage.orientation === 'portrait' ? layout.portrait : layout.landscape, stage)
  return panes.some(({ component }) =>
    component === 'today'
    || (component === 'month' && paneOptions(layout, 'month').show_sidebar)
    || (component === 'agenda' && startsToday))
}

/** Where the pill goes: none on a wall that is only the night clock, large on one that is only photos (which it is read across the room from), and otherwise in the margin under the view. */
export function reminderPill(layout: WallLayout | null, stage: Stage, startsToday: boolean): 'large' | 'small' | null {
  if (!layout || layoutShowsReminder(layout, stage, startsToday)) return null
  const components = layoutComponents(layout)
  if (components.every(component => component === 'night')) return null
  return components.every(component => component === 'photo') ? 'large' : 'small'
}
