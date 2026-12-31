import type { Component } from 'vue'
import { eventFill, isFilled } from './eventFill'
import { monthLaneRow } from './monthSoft'
import type { CellWeather, Decorations } from './monthSoft'
import { fitPanelDay } from './monthPanel'
import type { FittedPanelDay } from './monthPanel'
import { greetingSize } from './specialDays'
import { formatHighLowWords, formatWindWords, weatherIcon } from './weather'
import type { DayCell, PanelDay } from '../../shared/month-layout'
import { forecastOn, currentWeather, formatTemperature, weatherLabel, weatherOn, windOf } from '../../shared/weather'
import type { WeatherSnapshot } from '../../shared/weather'

// The sums behind the Classic month view (MonthClassicView and the pieces in
// components/views/month-classic, mocks 1a to 1b, 5a to 5e and 6l, architecture
// §4.6a): the sizes the view is laid out with, how many days of the side list fit
// the column, what the weather card says, and the inline style of a cell and of a
// timed row in the grid. Pure: no Nuxt or Vue state, so they can be tested
// without mounting anything. The sizes are stage px, as in
// docs/design/source/MonthClassic.dc.html.

/** The landscape side column's width and the gap between it and the grid. */
export const CLASSIC_SIDE_COLUMN = 680
export const CLASSIC_VIEW_GAP = 64
/** The view's padding: landscape has 56 px above and below and 64 at the sides; portrait 48 at the sides and top and 40 below. */
export const CLASSIC_PADDING = { landscape: { x: 64, y: 56 }, portrait: { x: 48, top: 48, bottom: 40 } } as const

/** The grid's cells are `margin: 0 4px`, so a cell's art and weather have this less than the column. */
export const CLASSIC_CELL_MARGIN = 4

/** Below this cell width (px) the forecast beside a date is the icon alone, and below `CLASSIC_MIN_TILE_WIDTH` there is no room for it at all. */
export const CLASSIC_COMPACT_TILE_WIDTH = 150
export const CLASSIC_MIN_TILE_WIDTH = 100

/** How wide a day's column in the grid is (px) on a stage `stageWidth` wide: the grid is the stage less its padding, and less the side column when that sits at its right (landscape with the sidebar). The days have no gap between them. */
export function classicTileWidthOn(stageWidth: number, portrait: boolean, showSidebar: boolean): number {
  const padding = portrait ? CLASSIC_PADDING.portrait.x * 2 : CLASSIC_PADDING.landscape.x * 2
  const side = !portrait && showSidebar ? CLASSIC_SIDE_COLUMN + CLASSIC_VIEW_GAP : 0
  return (stageWidth - padding - side) / 7
}

/**
 * A day's background in the grid: today's tint, else a special day's tint
 * (26% of its palette accent, or its linked person's colour, mixed into the
 * page), else none. The tint is the same shape for both and today wins where
 * they meet (architecture §4.6a).
 */
export function classicCellBackground(cell: Pick<DayCell, 'today' | 'date'>, decorated: Decorations): string {
  if (cell.today) return 'var(--today-cell)'
  const special = decorated.get(cell.date)
  if (!special) return 'transparent'
  // A person's colour is mixed in OKLab, as the Soft tiles are, because OKLCH takes the short way round the hue
  // circle and turns a blue (Theo's) green on its way to the warm page. The palettes' accents stay as they were.
  const space = special.linked ? 'oklab' : 'oklch'
  return `color-mix(in ${space}, ${special.accent} var(--classic-tint), var(--bg))`
}

/** The colour a day's dots are ringed in where they overlap: what the cell is on, which is the page unless the cell has a tint. */
export function classicGround(cell: Pick<DayCell, 'today' | 'date'>, decorated: Decorations): string {
  const background = classicCellBackground(cell, decorated)
  return background === 'transparent' ? 'var(--bg)' : background
}

/**
 * A timed row in the grid: its place, and with "colour whole events"
 * (`fillEvents`), or a colour from an event style, a flat strip in the person's (or the style's) fill with an 8px radius (the
 * all-day bars have pill ends, so the two read apart). Otherwise it is bare on
 * the ground and its dots are ringed in `ground`. The row's height is the lane
 * in both, so a cell holds as many events with the fill on as off.
 */
export function classicTimedStyle(row: { people: readonly { colour: string }[], event?: { style_colour?: string }, column: number, lane: number }, ground: string, fillEvents: boolean, lanes = 1) {
  const place = { gridColumn: row.column + 1, gridRow: monthLaneRow(row.lane, lanes), ...(lanes > 1 ? { '--lines': lanes } : {}) }
  if (!isFilled(row.event ?? {}, fillEvents)) return { ...place, '--ring': ground }
  const { background, ring } = eventFill(row.people, row.event?.style_colour)
  return { ...place, background, '--ring': ring }
}

/** `Wed 28 Oct`, the date beside a day's name in the list. From the date itself, so no zone is involved. */
export function classicDayDate(date: string): string {
  const parts = new Intl.DateTimeFormat('en-GB', { timeZone: 'UTC', weekday: 'short', day: 'numeric', month: 'short' }).formatToParts(new Date(`${date}T00:00:00Z`))
  const part = (type: string) => parts.find(entry => entry.type === type)?.value ?? ''
  return `${part('weekday')} ${part('day')} ${part('month')}`
}

/** `Thu`, a date's weekday in three letters, for the card's forecast row. */
export function classicShortWeekday(date: string): string {
  return new Intl.DateTimeFormat('en-GB', { timeZone: 'UTC', weekday: 'short' }).format(new Date(`${date}T00:00:00Z`))
}

/** One day of the weather card's forecast row: `Thu`, an icon, `13°` and, quieter, `/ 7°`. */
export interface CardForecastDay {
  date: string
  weekday: string
  icon: Component | null
  high: string | null
  low: string | null
}

/** What the 1a weather card says. Every part may be missing; the card is null when all of it is. */
export interface WeatherCard {
  /** The conditions now (today's forecast icon when there are no current ones). */
  icon: Component | null
  /** `12°`, or null for a current temperature that is not known. */
  temperature: string | null
  /** `Light showers`. */
  condition: string | null
  /** `High 14° · Low 8°`. */
  highLow: string | null
  /** `Wind 32 mph`, when today's is above what the display asks for. */
  wind: string | null
  /** The next days that have a forecast, in order. */
  forecast: CardForecastDay[]
}

/**
 * The weather card: the current temperature and conditions with today's high
 * and low, and a forecast for each of `nextDates` (the three days after today),
 * left out for a day without one. Null for no weather at all, or none of it
 * that is known: the view then has no card.
 */
export function classicWeatherCard(weather: WeatherSnapshot | null, now: Date, today: string, nextDates: readonly string[]): WeatherCard | null {
  if (!weather) return null
  const current = currentWeather(weather, now)
  const day = weatherOn(weather, today)
  const forecast = nextDates.flatMap((date): CardForecastDay[] => {
    const next = forecastOn(weather, date, today)
    if (!next) return []
    const high = next.high === null ? null : formatTemperature(next.high)
    const low = next.low === null ? null : formatTemperature(next.low)
    const icon = weatherIcon(next.condition)
    return icon || high || low ? [{ date, weekday: classicShortWeekday(date), icon, high, low }] : []
  })
  const condition = weatherLabel(current?.condition ?? day?.condition ?? null)
  const card: WeatherCard = {
    icon: weatherIcon(current?.condition ?? day?.condition ?? null),
    temperature: current?.temperature == null ? null : formatTemperature(current.temperature),
    condition,
    highLow: day ? formatHighLowWords(day) : null,
    wind: formatWindWords(weather, day),
    forecast,
  }
  return card.icon || card.temperature || card.condition || card.highLow || card.wind || card.forecast.length ? card : null
}

/** The portrait strip's mark beside a day's name: the forecast's icon and its high (`13°`), either of which may be missing; null for neither. */
export function classicStripWeather(weather: WeatherSnapshot | null, date: string): CellWeather | null {
  const day = weatherOn(weather, date)
  if (!day) return null
  const icon = weatherIcon(day.condition)
  const text = day.high === null ? null : formatTemperature(day.high)
  const wind = windOf(weather, day.wind_speed)
  return icon || text || wind ? { icon, text, wind } : null
}

/** How many rows (counting a "+N more" row) a day of the portrait strip holds: its 300 px has room for five lines of 34 px under the day name. */
export const CLASSIC_STRIP_ROWS = 5

/**
 * The side column's sizes, from 1a: the weather card's padding, the day list's
 * heading and rows, and the gaps. Each is a line box set in the styles, so the
 * sums below are the heights the browser draws.
 */
export const CLASSIC_SIDE = {
  gap: 28,
  titleHeight: 84,
  card: { padding: 36, topRow: 108, row: 34, gap: 28 },
  list: { label: 46.2, row: 36.4, rowGap: 12, dayGap: 24 },
  /** A takeover's greeting has this much margin under it and sits at the column's width less nothing: the column is one text width. */
  greetingLeading: 1.05,
  greetingOverlap: 4,
} as const

/** The height of the weather card (px): 72 of padding, the top row if it has one, the forecast row if it has one, and the gap between them. Zero for no card. */
export function classicCardHeight(card: Pick<WeatherCard, 'forecast'> & Partial<Pick<WeatherCard, 'icon' | 'temperature' | 'condition' | 'highLow'>> | null): number {
  if (!card) return 0
  const { padding, topRow, row, gap } = CLASSIC_SIDE.card
  const top = !!(card.icon || card.temperature || card.condition || card.highLow)
  const bottom = card.forecast.length > 0
  return 2 * padding + (top ? topRow : 0) + (bottom ? row : 0) + (top && bottom ? gap : 0)
}

/** The height of a takeover's greeting (px) in the side column: lines at about half its size a character, balanced. */
export function classicGreetingHeight(greeting: string, width = CLASSIC_SIDE_COLUMN): number {
  const size = greetingSize(greeting)
  const lines = Math.max(1, Math.ceil(greeting.length * size * 0.52 / width))
  return lines * size * CLASSIC_SIDE.greetingLeading
}

/** The bin reminder's line in the side column (px). */
export const CLASSIC_REMINDER_HEIGHT = 40

export interface SideInput {
  /** The stage's height (px). */
  stageHeight: number
  showTitle: boolean
  /** The takeover's greeting when it sits in the column; null for none (or when it is in a header row). */
  greeting: string | null
  /** The weather card, or null for none. */
  card: Parameters<typeof classicCardHeight>[0]
  /** Whether this evening's bin reminder has its line under the card. */
  reminder?: boolean
}

/** The height left for the day list under what else is in the side column (px). */
export function classicListHeight({ stageHeight, showTitle, greeting, card, reminder }: SideInput): number {
  const { gap, titleHeight, greetingOverlap } = CLASSIC_SIDE
  let used = 0
  if (showTitle) used += titleHeight + gap
  if (greeting) used += classicGreetingHeight(greeting) - greetingOverlap + gap
  if (card) used += classicCardHeight(card) + gap
  if (reminder) used += CLASSIC_REMINDER_HEIGHT + gap
  return stageHeight - 2 * CLASSIC_PADDING.landscape.y - used
}

/** The height of one day in the list (px): its name, then each row, which is `rows` (a "+N more" counts as one; a day with nothing says so on one). */
export function classicDayHeight(rows: number): number {
  const { label, row, rowGap } = CLASSIC_SIDE.list
  return label + Math.max(1, rows) * (rowGap + row)
}

/**
 * How many of the next days the side list shows (architecture §4.6a): whole
 * days only, from the first, as many as `available` (px) holds, and never
 * fewer than one, so today is always there. `rows` is how many rows each day
 * draws, in order. A smaller pane drops the days at the end that don't fit
 * rather than cutting one.
 */
export function fitClassicDays(rows: readonly number[], available: number): number {
  const { dayGap } = CLASSIC_SIDE.list
  let used = 0
  let shown = 0
  for (const count of rows) {
    const next = used + (shown ? dayGap : 0) + classicDayHeight(count)
    if (next > available + 0.5) break
    used = next
    shown++
  }
  return Math.min(Math.max(1, shown), rows.length)
}

/** A day of the side list, the band or the strip: its rows fitted, with the date written beside its name and, in the strip, the forecast. */
export type ClassicDayView = FittedPanelDay & { dateLabel: string, weather: CellWeather | null }

/** A panel day trimmed to `maxRows` (counting its "+N more"), as the list draws it. Only the first, today, has events that are over. */
export function classicDayView(day: PanelDay, now: Date, isToday: boolean, weather: WeatherSnapshot | null, maxRows?: number, withWeather = false): ClassicDayView {
  return { ...fitPanelDay(day, now, isToday, maxRows), dateLabel: classicDayDate(day.date), weather: withWeather ? classicStripWeather(weather, day.date) : null }
}

/** How many rows a fitted day draws: its events and its "+N more", and one for "Nothing planned". */
export const classicRowsOf = (day: Pick<FittedPanelDay, 'rows' | 'more'>): number => Math.max(1, day.rows.length + (day.more ? 1 : 0))
