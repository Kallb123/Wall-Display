import { z } from 'zod'
import { addDays, todayIn, wallClockIn } from './dates'

// The weather as the server hands it to the pages (PR 2.7): the current
// conditions from a Home Assistant `weather` entity's state, and its daily
// forecast. Pure: no I/O, and no imports from server/, so the display can use
// it too. The wire format is snake_case, like the state. A view leaves out any
// part that is null, and all of it when there is no snapshot.

/** Home Assistant's weather conditions. Anything else an integration reports is read as null. */
export const WEATHER_CONDITIONS = [
  'clear-night',
  'cloudy',
  'exceptional',
  'fog',
  'hail',
  'lightning',
  'lightning-rainy',
  'partlycloudy',
  'pouring',
  'rainy',
  'snowy',
  'snowy-rainy',
  'sunny',
  'windy',
  'windy-variant',
] as const
export type WeatherCondition = (typeof WEATHER_CONDITIONS)[number]

/** What the wall writes for each condition, as in "12° · Rain". */
export const WEATHER_LABELS: Record<WeatherCondition, string> = {
  'clear-night': 'Clear',
  'cloudy': 'Cloudy',
  'exceptional': 'Unusual weather',
  'fog': 'Fog',
  'hail': 'Hail',
  'lightning': 'Thunder',
  'lightning-rainy': 'Thunderstorms',
  'partlycloudy': 'Partly cloudy',
  'pouring': 'Heavy rain',
  'rainy': 'Rain',
  'snowy': 'Snow',
  'snowy-rainy': 'Sleet',
  'sunny': 'Sunny',
  'windy': 'Windy',
  'windy-variant': 'Windy and cloudy',
}

/** Current conditions older than this are not shown: a wall that lost the server shouldn't claim it is sunny now. */
export const CURRENT_MAX_AGE_MS = 3 * 60 * 60 * 1000

const condition = z.enum(WEATHER_CONDITIONS).nullable()
const temperature = z.number().finite().nullable()
/** In the snapshot's `wind_speed_unit`. Null, or left out by a snapshot cached before it existed, when the integration doesn't say. */
const windSpeed = z.number().finite().nonnegative().nullish()

export const weatherDaySchema = z.object({
  /** `YYYY-MM-DD` in the display's time zone. */
  date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  condition,
  high: temperature,
  low: temperature,
  wind_speed: windSpeed,
})

export const weatherCurrentSchema = z.object({
  condition,
  temperature,
})

export const weatherHourSchema = z.object({
  /** The start of the hour, as an ISO 8601 instant (it names a moment, not a wall-clock reading). */
  time: z.iso.datetime({ offset: true }),
  condition,
  temperature,
  /** Millimetres expected in the hour, or null when the integration doesn't say. */
  precipitation: z.number().finite().nonnegative().nullable(),
  /** The chance of rain in the hour, from 0 to 100, or null. */
  precipitation_probability: z.number().finite().min(0).max(100).nullable(),
  wind_speed: windSpeed,
})

export const weatherSnapshotSchema = z.object({
  current: weatherCurrentSchema,
  /** One entry per day, in date order, no date twice. Starts at the forecast's first day, which may be before today. */
  daily: z.array(weatherDaySchema),
  /**
   * The hours still to come, in time order, no instant twice. Empty when the
   * integration has no hourly forecast. The default keeps a snapshot that was
   * cached on a wall before this field existed valid.
   */
  hourly: z.array(weatherHourSchema).default([]),
  /** As Home Assistant gives it (`°C`, `°F`), or null. The wall shows only `°`. */
  temperature_unit: z.string().nullable(),
  /** The unit of every wind speed here, as Home Assistant gives it (`km/h`, `mph`, `m/s`, `kn`, `ft/s`), or null. */
  wind_speed_unit: z.string().nullish(),
  /** When the server last fetched it successfully, as an ISO 8601 instant. */
  updated_at: z.iso.datetime(),
})

export type WeatherDay = z.output<typeof weatherDaySchema>
export type WeatherHour = z.output<typeof weatherHourSchema>
export type WeatherCurrent = z.output<typeof weatherCurrentSchema>
export type WeatherSnapshot = z.output<typeof weatherSnapshotSchema>

/** The forecast for `date` (`YYYY-MM-DD`), or null when there is none. */
export function weatherOn(snapshot: WeatherSnapshot | null, date: string): WeatherDay | null {
  const day = snapshot?.daily.find(entry => entry.date === date)
  if (!day || (day.condition === null && day.high === null && day.low === null)) return null
  return day
}

/**
 * The forecast to draw next to `date` when today is `today` (both `YYYY-MM-DD`
 * in the display's time zone): `weatherOn`, but null for a day that is over. A
 * forecast often still lists yesterday, and a date in the past shows none.
 */
export function forecastOn(snapshot: WeatherSnapshot | null, date: string, today: string): WeatherDay | null {
  return date < today ? null : weatherOn(snapshot, date)
}

/** A wind speed as the wall draws it: a whole number, and its unit when Home Assistant gave one. */
export interface Wind {
  speed: string
  unit: string | null
}

/** A speed of `snapshot`'s forecast to draw, or null for none. */
export function windOf(snapshot: WeatherSnapshot | null, speed: number | null | undefined): Wind | null {
  return speed == null ? null : { speed: String(Math.round(speed)), unit: snapshot?.wind_speed_unit ?? null }
}

/** `32 mph`, or `32` when the unit isn't known. */
export function formatWind(wind: Wind): string {
  return wind.unit === null ? wind.speed : `${wind.speed} ${wind.unit}`
}

/** The units a display can show the wind in. */
export const WIND_UNITS = ['mph', 'km/h', 'm/s', 'kn'] as const
export type WindUnit = (typeof WIND_UNITS)[number]

/** Metres per second in one of each unit Home Assistant gives a weather's wind in. */
const METRES_PER_SECOND: Readonly<Record<string, number>> = {
  'mph': 0.44704,
  'km/h': 1 / 3.6,
  'm/s': 1,
  'kn': 1852 / 3600,
  'ft/s': 0.3048,
}

/**
 * The snapshot with its winds in `unit`. Unchanged when that is null (the unit
 * Home Assistant uses) or when the snapshot's own unit isn't one we know, as a
 * speed under the wrong unit would be worse than one in another.
 */
export function withWindIn(snapshot: WeatherSnapshot, unit: WindUnit | null): WeatherSnapshot {
  const from = METRES_PER_SECOND[snapshot.wind_speed_unit ?? '']
  if (unit === null || unit === snapshot.wind_speed_unit || from === undefined) return snapshot
  const factor = from / METRES_PER_SECOND[unit]!
  const converted = (speed: number | null | undefined): number | null => speed == null ? null : speed * factor
  return {
    ...snapshot,
    daily: snapshot.daily.map(day => ({ ...day, wind_speed: converted(day.wind_speed) })),
    hourly: snapshot.hourly.map(hour => ({ ...hour, wind_speed: converted(hour.wind_speed) })),
    wind_speed_unit: unit,
  }
}

/**
 * The snapshot with only the winds a display wants to show: in `unit` (its
 * `wind_unit`), those above `threshold` (its `wind_above`, in that same unit),
 * or none when the threshold is null. The page does this once, so a view draws any wind it is given. The
 * rounded speed is compared, so a wall set to 20 never shows a "20".
 */
export function withWindAbove(snapshot: WeatherSnapshot | null, threshold: number | null, unit: WindUnit | null = null): WeatherSnapshot | null {
  if (!snapshot) return null
  const { daily, hourly, ...rest } = withWindIn(snapshot, unit)
  const kept = (speed: number | null | undefined): number | null =>
    speed != null && threshold !== null && Math.round(speed) > threshold ? speed : null
  return {
    ...rest,
    daily: daily.map(day => ({ ...day, wind_speed: kept(day.wind_speed) })),
    hourly: hourly.map(hour => ({ ...hour, wind_speed: kept(hour.wind_speed) })),
  }
}

/** Whether the forecast says anything about the wind: some integrations leave it out. */
export function hasWind(snapshot: WeatherSnapshot): boolean {
  return [...snapshot.daily, ...snapshot.hourly].some(entry => entry.wind_speed != null)
}

/** The current conditions, or null when there are none or they are older than `CURRENT_MAX_AGE_MS` at `now`. */
export function currentWeather(snapshot: WeatherSnapshot | null, now: Date): WeatherCurrent | null {
  if (!snapshot) return null
  const { current } = snapshot
  if (current.condition === null && current.temperature === null) return null
  const age = now.getTime() - new Date(snapshot.updated_at).getTime()
  if (!(age <= CURRENT_MAX_AGE_MS)) return null
  return current
}

/** `12°`, rounded to a whole degree, whatever the unit. Never `-0°`. */
export function formatTemperature(value: number): string {
  const rounded = Math.round(value)
  return `${rounded === 0 ? 0 : rounded}°`
}

/** The label for a condition, or null for none. */
export function weatherLabel(value: WeatherCondition | null): string | null {
  return value === null ? null : WEATHER_LABELS[value]
}

/** The body of `GET /api/weather`: null when weather is off or nothing has been fetched yet. */
export interface WeatherResponse {
  weather: WeatherSnapshot | null
}

/**
 * The parts of the day the photo frame's forecast is split into, as local
 * hours in the display's time zone: an hour belongs to the part whose
 * `[from, to)` holds its hour. Nothing is shown for the night.
 */
export const FORECAST_PARTS = [
  { id: 'morning', label: 'Morning', from: 6, to: 11 },
  { id: 'noon', label: 'Noon', from: 11, to: 14 },
  { id: 'afternoon', label: 'Afternoon', from: 14, to: 18 },
  { id: 'evening', label: 'Evening', from: 18, to: 22 },
] as const
export type ForecastPartId = (typeof FORECAST_PARTS)[number]['id']

export interface ForecastPart {
  id: ForecastPartId
  label: string
  condition: WeatherCondition | null
  /** Mean of the hours' temperatures, or null when none has one. */
  temperature: number | null
  /** Sum of the hours' precipitation in mm, or null when none has one. */
  precipitation: number | null
  /** The most precipitation in any one of the hours, mm, or null when none has one: how hard it comes down at its worst. */
  wettest_hour: number | null
  /** Highest chance of rain among the hours, %, or null when none has one. */
  precipitation_probability: number | null
  /** The strongest wind among the hours, or null when none has one. */
  wind_speed: number | null
}

export interface DayForecast {
  /** `YYYY-MM-DD` in the display zone. */
  date: string
  /** True when today's parts are all over and these are tomorrow's. */
  tomorrow: boolean
  /** In order, only parts that are not over and have at least one hour of data. Never empty. */
  parts: ForecastPart[]
}

const HOUR_MS = 60 * 60 * 1000

/** The conditions from the most to the least severe: when two are equally common in a part, the first of them is shown. */
const SEVERITY: readonly WeatherCondition[] = [
  'lightning-rainy', 'hail', 'pouring', 'snowy-rainy', 'snowy', 'lightning', 'rainy',
  'exceptional', 'fog', 'windy-variant', 'windy', 'cloudy', 'partlycloudy', 'sunny', 'clear-night',
]

/**
 * The forecast by part of day for the wall, or null when there is nothing to
 * show. Only the hours still to come count, so a part in progress is made of
 * what is left of it, and a part that is over is left out. Once the last part
 * of today is over, tomorrow's are given instead. The hours are instants, so no
 * check of the snapshot's age is needed: the ones that have passed are dropped.
 */
export function dayForecast(snapshot: WeatherSnapshot | null, now: Date, timeZone: string): DayForecast | null {
  if (!snapshot || snapshot.hourly.length === 0) return null

  const today = todayIn(now, timeZone)
  const minutesNow = wallClockIn(now, timeZone).minutes
  // The hours that are not over, with where they fall on the wall.
  const upcoming = snapshot.hourly
    .map(hour => ({ hour, start: new Date(hour.time) }))
    .filter(({ start }) => start.getTime() + HOUR_MS > now.getTime())
    .map(({ hour, start }) => {
      const { date, minutes } = wallClockIn(start, timeZone)
      return { hour, date, local: Math.floor(minutes / 60) }
    })

  const partsOn = (date: string, isToday: boolean): ForecastPart[] => {
    const parts: ForecastPart[] = []
    for (const def of FORECAST_PARTS) {
      if (isToday && minutesNow >= def.to * 60) continue
      const hours = upcoming.filter(entry => entry.date === date && entry.local >= def.from && entry.local < def.to).map(entry => entry.hour)
      if (hours.length > 0) parts.push(summarise(def.id, def.label, hours))
    }
    return parts
  }

  const todayParts = partsOn(today, true)
  if (todayParts.length > 0) return { date: today, tomorrow: false, parts: todayParts }
  // Today's parts are all over only after the last of them has ended.
  if (minutesNow < FORECAST_PARTS[FORECAST_PARTS.length - 1]!.to * 60) return null
  const tomorrow = addDays(today, 1)
  const tomorrowParts = partsOn(tomorrow, false)
  return tomorrowParts.length > 0 ? { date: tomorrow, tomorrow: true, parts: tomorrowParts } : null
}

function summarise(id: ForecastPartId, label: string, hours: WeatherHour[]): ForecastPart {
  const known = <Key extends 'temperature' | 'precipitation' | 'precipitation_probability' | 'wind_speed'>(key: Key): number[] =>
    hours.map(hour => hour[key]).filter((value): value is number => value != null)
  const temperatures = known('temperature')
  const rain = known('precipitation')
  const chances = known('precipitation_probability')
  const winds = known('wind_speed')
  return {
    id,
    label,
    condition: commonCondition(hours),
    temperature: temperatures.length > 0 ? temperatures.reduce((sum, value) => sum + value, 0) / temperatures.length : null,
    precipitation: rain.length > 0 ? rain.reduce((sum, value) => sum + value, 0) : null,
    wettest_hour: rain.length > 0 ? Math.max(...rain) : null,
    precipitation_probability: chances.length > 0 ? Math.max(...chances) : null,
    wind_speed: winds.length > 0 ? Math.max(...winds) : null,
  }
}

/** The most frequent condition of the hours that have one; a tie goes to the more severe. */
function commonCondition(hours: WeatherHour[]): WeatherCondition | null {
  const counts = new Map<WeatherCondition, number>()
  for (const hour of hours) {
    if (hour.condition !== null) counts.set(hour.condition, (counts.get(hour.condition) ?? 0) + 1)
  }
  let best: WeatherCondition | null = null
  for (const candidate of SEVERITY) {
    const count = counts.get(candidate) ?? 0
    if (count > 0 && (best === null || count > counts.get(best)!)) best = candidate
  }
  return best
}

/**
 * How hard rain comes down, by the most that falls in any one hour, in the Met
 * Office's bands: slight under 0.5 mm, moderate to 4 mm, heavy above that.
 * Heavy is split at 16 mm an hour, where radar maps turn to "very heavy", so a
 * cloudburst reads differently from a wet afternoon.
 */
export const RAIN_INTENSITIES = [
  { below: 0.5, word: 'Light' },
  { below: 4, word: 'Moderate' },
  { below: 16, word: 'Heavy' },
  { below: Infinity, word: 'Torrential' },
] as const

/** One word for an hour's rain in mm: `Dry` for none, else `Light`, `Moderate`, `Heavy` or `Torrential`. */
export function rainIntensity(mmPerHour: number): string {
  if (mmPerHour <= 0) return 'Dry'
  return RAIN_INTENSITIES.find(band => mmPerHour < band.below)!.word
}

/** How much rain a part expects: `40%` when a chance is known, else one word for its wettest hour (`Dry`, `Light`, `Moderate`, `Heavy`, `Torrential`), else null. */
export function formatRain(part: Pick<ForecastPart, 'wettest_hour' | 'precipitation_probability'>): string | null {
  if (part.precipitation_probability !== null) return `${Math.round(part.precipitation_probability)}%`
  if (part.wettest_hour === null) return null
  return rainIntensity(part.wettest_hour)
}
