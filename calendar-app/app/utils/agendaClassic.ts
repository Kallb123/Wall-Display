import type { Component } from 'vue'
import { addDays, todayIn } from '../../shared/dates'
import { currentWeather, formatTemperature, forecastOn, weatherLabel, weatherOn, windOf } from '../../shared/weather'
import type { WeatherCondition, WeatherSnapshot, Wind } from '../../shared/weather'
import type { AgendaDay, AgendaItem } from './agenda'
import { formatHighLowWords, formatWindWords, weatherIcon } from './weather'

// The sums behind the Classic agenda (PR 5.7c, architecture §4.6a, mocks 5s to
// 5x and 6o): how many rows each list holds on a stage of a given size, the
// rows of a day in order, and the weather card. The sizes are the ones the view
// draws with (AgendaClassicView and agenda-classic/), so a change to one is a
// change to the other. Pure: no Nuxt or Vue state, so they can be tested alone.

/** A row of a list (px), the gap between rows, and the "Now" marker that sits among them. */
export const AGENDA_ROW_HEIGHT = 76
export const AGENDA_ROW_GAP = 10
export const AGENDA_MARKER_HEIGHT = 44
/** The stage's padding (top and bottom), and the gap between the clock column and the lists in portrait. */
export const AGENDA_PADDING_Y = 56
export const AGENDA_PORTRAIT_GAP = 40
/** The clock column's width in landscape (px), and the gap beside it. */
export const AGENDA_SIDE_COLUMN = 680
export const AGENDA_SIDE_GAP = 64
/** The gap between the parts of the clock column (clock, greeting, card). */
export const AGENDA_SIDE_PART_GAP = 28
/** The clock's size, and the greeting's size and line height, in the heading font. */
export const AGENDA_CLOCK_SIZE = { landscape: 84, portrait: 76 } as const
export const AGENDA_GREETING_SIZE = 56
export const AGENDA_GREETING_LINE = 62
/** Today's list takes 7 parts of the portrait stage's lists and tomorrow's 5. */
export const AGENDA_PORTRAIT_SHARE = [7, 5] as const

/** What a list spends on its head: its padding, the name (84px landscape, 76px portrait), the date line and the rule between. */
const LIST_HEAD = {
  landscape: { padding: 56, title: 84, date: 48 },
  portrait: { padding: 48, title: 76, date: 48 },
} as const
/** The gap under the name, and the rule's margins and own height. */
const TITLE_GAP = 10
const RULE_BLOCK = 22 + 2 + 18

/** The weather card without its forecast row, and the row with its gap: the card's padding is 36px at the top and the bottom, the icon and the temperature 108px tall. */
const CARD_NOW = 72 + 108
const CARD_FORECAST = AGENDA_SIDE_PART_GAP + 34

/** How tall the weather card is (px), or 0 when there is none. */
export function agendaCardHeight(card: AgendaCard | null): number {
  if (!card) return 0
  return CARD_NOW + (card.days.length ? CARD_FORECAST : 0)
}

/** The lines a greeting takes in the portrait stage's width: a line holds about as many letters as the width has halves of its size. */
export function agendaGreetingLines(greeting: string | null, width: number): number {
  if (!greeting) return 0
  return Math.max(1, Math.ceil(greeting.length * (AGENDA_GREETING_SIZE / 2) / width))
}

/** What the lists share the stage with, besides the stage itself. */
export interface AgendaRowsContext {
  /** The weather card's height, from `agendaCardHeight`. */
  card: number
  /** The greeting's lines in the clock column (portrait only; in landscape the column is beside the lists). */
  greeting: number
}

/**
 * The most rows each list holds, today's and then tomorrow's, on a stage. The
 * lists are as tall as the stage in landscape. In portrait they share what is
 * left under the clock column (the clock, the greeting and the card) 7 to 5.
 * Today's counts the "Now" marker, which is only there when it has timed events,
 * so a day without one has room to spare. The "+N more" row is one of the rows.
 */
export function agendaClassicMaxRows(stage: { width: number, height: number, orientation: 'landscape' | 'portrait' }, context: AgendaRowsContext): [number, number] {
  const portrait = stage.orientation === 'portrait'
  const head = LIST_HEAD[stage.orientation]
  const height = stage.height - 2 * AGENDA_PADDING_Y
  const lists: [number, number] = [height, height]
  if (portrait) {
    const side = AGENDA_CLOCK_SIZE.portrait
      + (context.greeting ? AGENDA_SIDE_PART_GAP + context.greeting * AGENDA_GREETING_LINE : 0)
      + (context.card ? AGENDA_SIDE_PART_GAP + context.card : 0)
    const shared = height - side - AGENDA_PORTRAIT_GAP
    const total = AGENDA_PORTRAIT_SHARE[0] + AGENDA_PORTRAIT_SHARE[1]
    lists[0] = shared * AGENDA_PORTRAIT_SHARE[0] / total
    lists[1] = shared * AGENDA_PORTRAIT_SHARE[1] / total
  }
  const rows = (list: number) => list - head.padding - head.title - TITLE_GAP - head.date - RULE_BLOCK
  const step = AGENDA_ROW_HEIGHT + AGENDA_ROW_GAP
  const today = Math.floor((rows(lists[0]) - AGENDA_MARKER_HEIGHT) / step)
  const tomorrow = Math.floor((rows(lists[1]) + AGENDA_ROW_GAP) / step)
  return [Math.max(1, today), Math.max(1, tomorrow)]
}

/** A row of a list: an event or the "Now" marker. */
export type AgendaRow
  = | { kind: 'all-day' | 'timed', item: AgendaItem }
    | { kind: 'now' }

/** The day's rows in order: all-day first, then the timed ones with the marker among them. The marker is only worth drawing among timed events. */
export function agendaRows(day: AgendaDay): AgendaRow[] {
  const marker = day.timed.length > 0 ? day.marker : null
  const rows: AgendaRow[] = day.allDay.map(item => ({ kind: 'all-day', item }))
  day.timed.forEach((item, index) => {
    if (marker === index) rows.push({ kind: 'now' })
    rows.push({ kind: 'timed', item })
  })
  if (marker === day.timed.length) rows.push({ kind: 'now' })
  return rows
}

/** The most people whose dots a row shows, as in the Soft agenda's badges. */
export const AGENDA_MAX_DOTS = 3

/** The widest the dots of any row are, so a list's times line up: how many dots (1 to `AGENDA_MAX_DOTS`) the busiest row has. */
export function agendaDotsIn(rows: readonly AgendaRow[]): number {
  let most = 1
  for (const row of rows) if (row.kind !== 'now') most = Math.max(most, Math.min(AGENDA_MAX_DOTS, row.item.event.people.length))
  return most
}

/** The time column of a list: wide enough for "Until 11:30" when a row has one, else the 170px of the mock. */
export function agendaTimeColumn(rows: readonly AgendaRow[]): number {
  return rows.some(row => row.kind === 'timed' && row.item.time !== null && row.item.time.length > 5) ? 250 : 170
}

/** An icon and a high for a list's date line, or null when there is neither. */
export interface AgendaDateWeather {
  icon: Component | null
  high: string | null
  wind: Wind | null
}

/** `12°`, or null when it isn't known. */
const temperatureText = (value: number | null | undefined): string | null => value == null ? null : formatTemperature(value)

/** The mark beside a day's date: the forecast's icon and high (today's icon is the current conditions' when the forecast has none). */
export function agendaDateWeather(weather: WeatherSnapshot | null, date: string, now: Date, timeZone: string): AgendaDateWeather | null {
  const today = todayIn(now, timeZone)
  const forecast = forecastOn(weather, date, today)
  const current = date === today ? currentWeather(weather, now) : null
  const condition: WeatherCondition | null = forecast?.condition ?? current?.condition ?? null
  const high = temperatureText(forecast?.high)
  const icon = weatherIcon(condition)
  const wind = windOf(weather, forecast?.wind_speed)
  return icon || high || wind ? { icon, high, wind } : null
}

/** One of the card's forecast days: `Thu`, its icon, and the high and low (`13°`, `7°`) either of which can be missing. */
export interface AgendaCardDay {
  date: string
  short: string
  icon: Component | null
  high: string | null
  low: string | null
}

/** The weather card of mock 1a: today's conditions, and the next three days. Any part can be missing. */
export interface AgendaCard {
  icon: Component | null
  /** `12°`, from the current conditions, or null when they are missing or old. */
  temperature: string | null
  /** `Light showers`. */
  condition: string | null
  /** `High 14° · Low 8°`. */
  range: string | null
  /** `Wind 32 mph`, when today's is above what the display asks for. */
  wind: string | null
  days: AgendaCardDay[]
}

/** The forecast days in the card's row. */
const CARD_DAYS = 3

const SHORT_DAY = new Intl.DateTimeFormat('en-GB', { weekday: 'short', timeZone: 'UTC' })

/** `Thu`, for a `YYYY-MM-DD` date. Noon UTC is on the date whatever the zone. */
const shortDay = (date: string): string => SHORT_DAY.format(new Date(`${date}T12:00:00Z`))

/** The forecast for `date` as the card shows it, or null when there is nothing to show. */
function cardDay(weather: WeatherSnapshot, date: string): AgendaCardDay | null {
  const day = weatherOn(weather, date)
  if (!day) return null
  const icon = weatherIcon(day.condition)
  const high = temperatureText(day.high)
  const low = temperatureText(day.low)
  return icon || high || low ? { date, short: shortDay(date), icon, high, low } : null
}

/** The card, or null when there is no weather to put in it (none set up, or nothing today or in the next three days). */
export function agendaCard(weather: WeatherSnapshot | null, now: Date, timeZone: string): AgendaCard | null {
  if (!weather) return null
  const today = todayIn(now, timeZone)
  const current = currentWeather(weather, now)
  const forecast = weatherOn(weather, today)
  const condition = current?.condition ?? forecast?.condition ?? null
  const days: AgendaCardDay[] = []
  for (let offset = 1; offset <= CARD_DAYS; offset++) {
    const day = cardDay(weather, addDays(today, offset))
    if (day) days.push(day)
  }
  const card: AgendaCard = {
    icon: weatherIcon(condition),
    temperature: temperatureText(current?.temperature),
    condition: weatherLabel(condition),
    range: forecast ? formatHighLowWords(forecast) : null,
    wind: formatWindWords(weather, forecast),
    days,
  }
  return card.icon || card.temperature || card.condition || card.range || card.wind || days.length ? card : null
}
