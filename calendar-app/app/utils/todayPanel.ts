import { CLASSIC_REMINDER_HEIGHT, classicCardHeight } from './monthClassic'
import type { WeatherCard } from './monthClassic'
import { greetingSize } from './specialDays'
import type { Style } from '../../shared/styles'

// The Today panel's sums (architecture §4.8c): which way it is laid out in its
// pane, and how many days and rows of events it has room for. The panel is made
// of the month's own pieces, so the heights here are what those draw, in stage
// px. Pure: no Nuxt or Vue imports.

/** The space between the panel and the edge of its pane, and of a full stage. */
export const TODAY_PADDING = { pane: 24, stage: 48 } as const

/** Soft's panel has padding of its own inside its rounded edge. */
export const SOFT_PANEL_PADDING = { x: 48, y: 44 } as const

/** The gap between the greeting, today's date or weather, and the days. */
export const TODAY_GAP = { soft: 36, classic: 28 } as const

/** A wide pane has today's date (Soft) or the weather card (Classic) in a column of this width at the left, and a day in each of the columns beside it, at least `TODAY_DAY_WIDTH` wide. */
export const TODAY_SIDE = { soft: 480, classic: 640 } as const
export const TODAY_DAY_WIDTH = 360
export const TODAY_COLUMN_GAP = 48

/** Soft's date and weekday, with the weather under it (`MonthNow`). */
const NOW_HEIGHT = 157

/** A day in the list: its heading, each row with the gap above it, and the gap between two days. */
const DAY = {
  soft: { head: 40, row: 50, gap: 30 },
  classic: { head: 47, row: 48.4, gap: 24 },
} as const

/** With whole events coloured, Soft's rows are pills a little taller than the bare ones. */
const FILLED_EXTRA = 4

/** The rows a day has before a later day is given up for them, counting its "+N more". */
const LEAST_ROWS = 3

/** Whether the pane is wide enough for its height to put the days beside the date rather than under it. */
export const todayIsWide = ({ width, height }: { width: number, height: number }): boolean => width > height * 1.5

/** How tall a takeover's greeting is, by about half its size a character, and the gap under it. */
export function todayGreetingHeight(greeting: string | null, width: number, style: Style): number {
  if (!greeting) return 0
  const size = greetingSize(greeting)
  return Math.max(1, Math.ceil(greeting.length * size * 0.55 / width)) * size * 1.05 + TODAY_GAP[style]
}

export interface TodayRoomInput {
  stage: { width: number, height: number }
  style: Style
  pane: boolean
  greeting: string | null
  /** Classic's weather card, or null for none. */
  card: WeatherCard | null
  /** Whether Classic's line for this evening's bin reminder is under the card. Soft's is beside the date, which has the room. */
  reminder?: boolean
}

/** Classic's weather card and the bin reminder under it, either of which can be missing. */
function classicSideHeight(card: WeatherCard | null, reminder: boolean): number {
  const height = classicCardHeight(card)
  if (!reminder) return height
  return height + (height > 0 ? TODAY_GAP.classic : 0) + CLASSIC_REMINDER_HEIGHT
}

/** The box the days have, once the greeting, and the date or the weather card, have theirs. */
export function todayRoom({ stage, style, pane, greeting, card, reminder = false }: TodayRoomInput): { width: number, height: number } {
  const padding = pane ? TODAY_PADDING.pane : TODAY_PADDING.stage
  const width = stage.width - 2 * padding - (style === 'soft' ? 2 * SOFT_PANEL_PADDING.x : 0)
  const height = stage.height - 2 * padding - (style === 'soft' ? 2 * SOFT_PANEL_PADDING.y : 0) - todayGreetingHeight(greeting, width, style)
  const side = style === 'soft' ? NOW_HEIGHT : classicSideHeight(card, reminder)
  if (side === 0) return { width, height }
  return todayIsWide(stage)
    ? { width: width - TODAY_SIDE[style] - TODAY_COLUMN_GAP, height }
    : { width, height: height - side - TODAY_GAP[style] }
}

/**
 * How many rows each day may have, for as many of the days as fit, today first;
 * `wanted` is how many events each has. Side by side, a day has the whole
 * height, and there are as many as the width holds. Stacked, days are given up
 * from the end until every one left can have its events, or `LEAST_ROWS` rows
 * of them, and then what is over goes to the days that want more, a row each in
 * turn from today. Today is always there.
 */
export function fitTodayDays(wanted: readonly number[], room: { width: number, height: number }, { style, wide, filled = false }: { style: Style, wide: boolean, filled?: boolean }): number[] {
  const { head, gap } = DAY[style]
  const row = DAY[style].row + (style === 'soft' && filled ? FILLED_EXTRA : 0)
  // A day with nothing on says so on a row.
  const wants = wanted.map(count => Math.max(1, count))

  if (wide) {
    const columns = Math.max(1, Math.floor((room.width + TODAY_COLUMN_GAP) / (TODAY_DAY_WIDTH + TODAY_COLUMN_GAP)))
    const rows = Math.max(1, Math.floor((room.height - head) / row))
    return wants.slice(0, columns).map(() => rows)
  }

  const height = (days: readonly number[]) => days.reduce((sum, rows) => sum + head + rows * row, 0) + (days.length - 1) * gap
  let days = wants.map(want => Math.min(want, LEAST_ROWS))
  while (days.length > 1 && height(days) > room.height) days = days.slice(0, -1)
  for (let given = true; given;) {
    given = false
    for (const [index, rows] of days.entries()) {
      if (rows >= wants[index]!) continue
      const more = days.with(index, rows + 1)
      if (height(more) > room.height) continue
      days = more
      given = true
    }
  }
  return days
}
