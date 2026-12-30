import type { z } from 'zod'
import { displayStateSchema, nextAlarmSchema } from '../../shared/display'
import type { DisplaySettings, DisplayState, NextAlarm, SceneLook } from '../../shared/display'
import { customLayoutSchema } from '../../shared/layouts'
import type { CustomLayout } from '../../shared/layouts'
import { scheduleSchema } from '../../shared/schedules'
import type { Schedule } from '../../shared/schedules'
import { parseScheduleOverrideDays } from './scheduleOverrideDays'
import type { ScheduleOverrideDays } from './scheduleOverrideDays'
import { starChartSchema } from '../../shared/stars'
import type { StarChart } from '../../shared/stars'
import { wallTilesSchema } from '../../shared/tiles'
import type { WallTiles } from '../../shared/tiles'
import type { CalendarEvent } from '../../shared/types/events'
import { specialDaysResolutionSchema } from '../../shared/special-days'
import type { SpecialDaysResolution } from '../../shared/special-days'
import { weatherSnapshotSchema } from '../../shared/weather'
import type { WeatherSnapshot } from '../../shared/weather'

// What the display keeps in `localStorage` so a reload while the server is
// unreachable still shows the last-known wall (architecture §4.2). Storage can
// be missing, full, blocked or hold something an older version wrote, so every
// access is guarded and a bad entry is the same as no entry. Pure: the storage
// is passed in.

export interface DisplayCache {
  settings: DisplaySettings
  state: DisplayState
  events: CalendarEvent[]
  /** The last weather the server sent, or null for none. An entry from before PR 2.7 has none. */
  weather: WeatherSnapshot | null
  /** The last special days the server sent (never a preview's), or null for none. An entry from before PR S.3 has none. */
  special_days: SpecialDaysResolution | null
  /** The last next alarm the server sent, or null for none. Optional: an entry from before PR 5.2 has none, and loads as null. */
  alarm?: NextAlarm
  /** The custom layouts the server last sent. An entry from before PR 5.17 has none, and loads as an empty list. */
  layouts?: CustomLayout[]
  /** The schedule library the server last sent, so the wall runs its schedule offline. An entry from before schedules P.6 has none, and loads as an empty list. */
  schedules?: Schedule[]
  /** The dates the server resolved for each special-day override, by schedule id and override id. An entry from before schedules P.9 has none, and loads as `{}`. */
  override_days?: ScheduleOverrideDays
  /** What the wall draws for each scene a schedule step shows, by scene id (PR P.10). An entry from before P.10 has none, and loads without. */
  scene_looks?: Record<string, SceneLook>
  /** The star chart the server last sent, or null for none. An entry from before PR 5.20 has none, and loads as null. */
  stars?: StarChart | null
  /** The display's Home Assistant tiles and their last readings (issue 73), so a reload offline still shows the last known values. An entry from before them has none, and loads as no tiles. */
  tiles?: WallTiles
  /** When it was saved, as an ISO 8601 instant. */
  saved_at: string
}

const key = (displayId: string) => `wallcal:display:${displayId}`
const LAST_KEY = 'wallcal:last-display'

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/** `value` as `schema` reads it, or null: anything wrong with one part of the cache costs that part, not the wall. */
function parsedOrNull<Schema extends z.ZodType>(schema: Schema, value: unknown): z.output<Schema> | null {
  const parsed = schema.safeParse(value)
  return parsed.success ? parsed.data : null
}

/** The items of a stored list, one by one, so one that no longer parses costs only itself. */
function parsedItems<Schema extends z.ZodType>(schema: Schema, value: unknown): z.output<Schema>[] {
  if (!Array.isArray(value)) return []
  return value.flatMap((item) => {
    const parsed = schema.safeParse(item)
    return parsed.success ? [parsed.data] : []
  })
}

/** The scene looks, one by one too. An entry from before P.10 has none at all, which is not the same as none being needed. */
function parseSceneLooks(value: unknown): Record<string, SceneLook> | undefined {
  if (!isRecord(value)) return undefined
  const looks: Record<string, SceneLook> = {}
  for (const [id, look] of Object.entries(value)) {
    if (!isRecord(look) || typeof look.name !== 'string') continue
    const days = specialDaysResolutionSchema.nullable().safeParse(look.special_days)
    if (days.success) looks[id] = { name: look.name, special_days: days.data }
  }
  return looks
}

export function loadCache(storage: Storage | null | undefined, displayId: string): DisplayCache | null {
  try {
    const raw = storage?.getItem(key(displayId))
    if (!raw) return null
    const data: unknown = JSON.parse(raw)
    if (!isRecord(data) || !isRecord(data.settings) || !Array.isArray(data.events) || typeof data.saved_at !== 'string') return null
    // The state is parsed, so a document from an older version gets its defaults.
    const state = displayStateSchema.safeParse(data.state)
    if (!state.success) return null
    const tiles = parsedOrNull(wallTilesSchema, data.tiles)
    return {
      settings: data.settings as unknown as DisplaySettings,
      state: state.data,
      events: data.events as CalendarEvent[],
      weather: parsedOrNull(weatherSnapshotSchema, data.weather),
      special_days: parsedOrNull(specialDaysResolutionSchema, data.special_days),
      alarm: parsedOrNull(nextAlarmSchema, data.alarm),
      layouts: parsedItems(customLayoutSchema, data.layouts),
      schedules: parsedItems(scheduleSchema, data.schedules),
      override_days: parseScheduleOverrideDays(data.override_days),
      scene_looks: parseSceneLooks(data.scene_looks),
      stars: parsedOrNull(starChartSchema, data.stars),
      ...(tiles && { tiles }),
      saved_at: data.saved_at,
    }
  } catch {
    return null
  }
}

/** Returns whether it was saved: a full or blocked store is not an error for the wall. */
export function saveCache(storage: Storage | null | undefined, displayId: string, data: DisplayCache): boolean {
  try {
    storage?.setItem(key(displayId), JSON.stringify(data))
    return storage != null
  } catch {
    return false
  }
}

/** The display this browser showed last, for `/display` with no `?id=` while the server is out of reach. */
export function loadLastDisplayId(storage: Storage | null | undefined): string | null {
  try {
    return storage?.getItem(LAST_KEY) || null
  } catch {
    return null
  }
}

export function saveLastDisplayId(storage: Storage | null | undefined, displayId: string): void {
  try {
    storage?.setItem(LAST_KEY, displayId)
  } catch {
    // Nothing to do: the wall works without it.
  }
}

/** The browser's `localStorage`, or null where it is missing or blocked (even asking can throw). */
export function browserStorage(): Storage | null {
  try {
    return globalThis.localStorage ?? null
  } catch {
    return null
  }
}
