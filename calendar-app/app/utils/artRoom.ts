import { eventLabel } from './eventLabel'
import type { LaneSpans } from './monthPanel'
import type { WeekRow } from '../../shared/month-layout'

// Whether a special day's art has room to fill the part of a day's tile that its
// events leave free (architecture §6.2), or stays small beside the date. It is
// the free height that decides, not the number of events. A title that wraps
// needs room too, and the events come first, so a wrapped title is counted at
// about the height it will take. Pure: sizes are stage px.

/** The least free height the art fills. Under this it would be little bigger than the drawing beside the date (44 to 60 px), so that is drawn instead. */
export const MIN_FILL_ART_HEIGHT = 96

/** About how many lines a title takes in `width` px when it may wrap: a character is a little over half its size wide, and a line loses some of its end to the word that did not fit. */
export function wrappedLines(title: string, width: number, fontSize: number, most = 3): number {
  if (width <= 0) return most
  return Math.min(most, Math.max(1, Math.ceil(title.length * fontSize * 0.6 / width)))
}

/** A month grid's lane and the gap under it, a tile's column gap in Soft (Classic has none) and the size of the events' text, as in the weeks' styles. */
const LANE = 34 + 5
const MONTH_TEXT = 20

export interface MonthArtInput {
  week: Pick<WeekRow, 'bars' | 'timed' | 'more'>
  /** The week's lane spans when titles may wrap, else null. */
  spans: LaneSpans | null
  /** The height of the week under its date row, down to where the art ends. */
  height: number
  /** A tile's width. */
  tileWidth: number
  /** Whether a timed row has its time before its title. */
  times: boolean
}

/**
 * The columns (0 to 6) of a month's week whose tile has room for a special day's
 * art under its last event, each with the first lane that is free for it. One
 * with nothing on it always has room, and one with a "+N more" never.
 */
export function columnsWithRoom({ week, spans, height, tileWidth, times }: MonthArtInput): Map<number, number> {
  const used: number[] = Array.from({ length: 7 }, () => 0)
  const use = (column: number, lanes: number) => {
    used[column] = Math.max(used[column]!, lanes)
  }
  /** The lanes an item ends up on: its title's lines, within what it was given. Its width is less its padding, badges and time. */
  const lanesOf = (title: string, width: number, span = 1) => span > 1 ? Math.min(span, wrappedLines(title, width, MONTH_TEXT)) : 1

  week.bars.forEach((bar, index) => {
    const lanes = lanesOf(eventLabel(bar.event), bar.span * tileWidth - 34 - 20 * bar.initials.length, spans?.bars[index])
    for (let column = bar.column; column < bar.column + bar.span; column++) use(column, bar.lane + lanes)
  })
  week.timed.forEach((row, index) => {
    const lanes = lanesOf(eventLabel(row.event), tileWidth - 32 - 20 * row.initials.length - (times ? 60 : 0), spans?.timed[index])
    use(row.column, row.lane + lanes)
  })
  for (const more of week.more) use(more.column, Infinity)

  return new Map(used.flatMap((lanes, column) => lanes === 0 || height - lanes * LANE >= MIN_FILL_ART_HEIGHT ? [[column, lanes] as const] : []))
}
