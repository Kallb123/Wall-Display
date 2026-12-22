import { displaySettingsSchema, displayStateSchema, nextAlarmSchema, wallTimersSchema } from '../../shared/display'
import type { DisplaySettings, DisplayState, NextAlarm, SceneLook, SocketRole, WallTimer } from '../../shared/display'
import { customLayoutSchema } from '../../shared/layouts'
import { scheduleSchema } from '../../shared/schedules'
import type { Schedule } from '../../shared/schedules'
import type { CustomLayout } from '../../shared/layouts'
import { starChartSchema } from '../../shared/stars'
import { wallTilesSchema } from '../../shared/tiles'
import type { WallTiles } from '../../shared/tiles'
import type { StarChart } from '../../shared/stars'
import { specialDaysResolutionSchema } from '../../shared/special-days'
import type { SpecialDaysResolution } from '../../shared/special-days'
import { APP_VERSION } from '../../shared/version'
import { weatherSnapshotSchema } from '../../shared/weather'
import type { WeatherSnapshot } from '../../shared/weather'
import { reconnectDelay } from '~/utils/backoff'
import { parseScheduleOverrideDays } from '~/utils/scheduleOverrideDays'
import type { ScheduleOverrideDays } from '~/utils/scheduleOverrideDays'

/** `value` as scene looks by scene id, dropping an entry that is the wrong shape. A server from before P.10 sends none: `undefined` then. */
export function parseSceneLooks(value: unknown): Record<string, SceneLook> | undefined {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return undefined
  const looks: Record<string, SceneLook> = {}
  for (const [id, look] of Object.entries(value)) {
    if (typeof look !== 'object' || look === null) continue
    const { name, special_days: days } = look as Record<string, unknown>
    const parsed = specialDaysResolutionSchema.nullable().safeParse(days)
    if (typeof name === 'string' && parsed.success) looks[id] = { name, special_days: parsed.data }
  }
  return looks
}

export type SocketStatus = 'connecting' | 'open' | 'closed'

export interface DisplaySocketOptions {
  /** Who is connecting: the wall (the default) or the phone's remote page. */
  role?: SocketRole
  /** Every time the socket opens, including after a reconnect (events may have changed while it was down). */
  onOpen?: () => void
  /** The server has synced calendars. The page decides whether it cares. */
  onEventsUpdated?: () => void
  /** Someone asked for this display's page to be loaded again past every cache (`display.reload`, the remote's Hard reload). Only the wall's socket is sent it. */
  onReload?: () => void
  /** The display was removed on the settings page (`display.removed`). The socket has been closed and will not reconnect, so the page shows that the display is unknown. */
  onRemoved?: () => void
}

/**
 * A display's socket (`/_ws?display=<id>&role=display`, or `role=remote` for
 * the phone, with the page's `version`). The server sends the whole state when it connects and again
 * whenever it changes, so `state` is null only until the first message. The
 * weather follows the state, and is `undefined` until it has been heard (a
 * null is the server saying there is none), and so do the special days (the
 * tiles and takeover to draw, architecture §6.5) and the next alarm (a null
 * being none, for the night view). `layouts` is the library of custom layouts
 * (PR 5.17), `undefined` until heard, and a message with a layout that does not
 * parse is dropped whole, so the last good list stays. `stars` is the star
 * chart (PR 5.20), `undefined` until heard and kept the same way when a message
 * does not parse. `schedules` is the schedule library (`schedules.updated`,
 * sent whenever it changes; schedules P.5), kept the same way. `overrideDays` is
 * what that message carries for the date overrides (PR P.9): the dates each
 * special-day override covers, by schedule and override id, `undefined` until
 * heard and `{}` when a message's is missing or bad. `sceneLooks` is the same message's `scene_looks` (PR P.10): what the wall draws for each scene a step shows, by scene id, with a bad entry dropped, `undefined` until heard and when a server from before P.10 sends none. `settings` is this display's own settings
 * (`settings.updated`, sent on connect and whenever the settings page changes
 * them), `undefined` until heard. `photoNext` counts the
 * `photo.next` messages for this display (the server's cue to show another
 * photo; a rise is the signal, the number means nothing) and `opens` counts
 * the times the socket has opened, a reconnect being one more. Both only ever
 * grow, even when the display changes. `timers` is this display's kitchen
 * timers (`timers.updated`), `undefined` until heard; they are kept when the
 * socket drops, because the wall counts them down itself, and a message that
 * does not parse is dropped. `tiles` is this display's Home Assistant tiles
 * and their readings (`tiles.updated`, issue 73), `undefined` until heard, and
 * kept the same way when a message does not parse. If
 * the socket closes or errors it is opened again after a growing wait (see
 * `reconnectDelay`), for as long as the scope lives, unless the server says the
 * display was removed (`display.removed`): the socket then stays closed, and
 * `onRemoved` is called. `displayId` may be null
 * (nothing to connect to yet) and may change.
 */
export function useDisplaySocket(displayId: MaybeRefOrGetter<string | null>, options: DisplaySocketOptions = {}) {
  const status = ref<SocketStatus>('connecting')
  const state = ref<DisplayState | null>(null)
  const weather = ref<WeatherSnapshot | null | undefined>(undefined)
  const specialDays = ref<SpecialDaysResolution | null | undefined>(undefined)
  const alarm = ref<NextAlarm | undefined>(undefined)
  const layouts = ref<CustomLayout[] | undefined>(undefined)
  const stars = ref<StarChart | undefined>(undefined)
  const schedules = ref<Schedule[] | undefined>(undefined)
  const overrideDays = ref<ScheduleOverrideDays | undefined>(undefined)
  const sceneLooks = ref<Record<string, SceneLook> | undefined>(undefined)
  const settings = ref<DisplaySettings | undefined>(undefined)
  const timers = ref<WallTimer[] | undefined>(undefined)
  const tiles = ref<WallTiles | undefined>(undefined)
  const photoNext = ref(0)
  const opens = ref(0)

  let socket: WebSocket | null = null
  let timer: ReturnType<typeof setTimeout> | undefined
  let attempt = 0

  function close() {
    clearTimeout(timer)
    timer = undefined
    if (socket) {
      // Detach first, so closing it on purpose doesn't schedule a reconnect.
      socket.onopen = socket.onmessage = socket.onclose = socket.onerror = null
      socket.close()
      socket = null
    }
  }

  function connect(id: string) {
    status.value = 'connecting'
    const scheme = location.protocol === 'https:' ? 'wss' : 'ws'
    const current = new WebSocket(`${scheme}://${location.host}/_ws?display=${encodeURIComponent(id)}&role=${options.role ?? 'display'}&version=${APP_VERSION}`)
    socket = current

    current.onopen = () => {
      attempt = 0
      status.value = 'open'
      opens.value++
      options.onOpen?.()
    }

    current.onmessage = (event) => {
      handleMessage(id, event.data)
    }

    // An error is followed by a close, so only the close reconnects.
    current.onclose = () => {
      if (socket !== current) return
      socket = null
      status.value = 'closed'
      timer = setTimeout(() => connect(id), reconnectDelay(attempt++))
    }
  }

  function handleMessage(id: string, data: unknown) {
    let message: unknown
    try {
      message = JSON.parse(String(data))
    } catch {
      return
    }
    if (typeof message !== 'object' || message === null) return
    const { type, display_id: from, state: next, weather: nextWeather, special_days: nextSpecialDays, alarm: nextAlarm, layouts: nextLayouts, stars: nextStars, schedules: nextSchedules, override_days: nextOverrideDays, scene_looks: nextSceneLooks, settings: nextSettings, timers: nextTimers, tiles: nextTiles } = message as Record<string, unknown>

    if (type === 'state.updated' && from === id) {
      const parsed = displayStateSchema.safeParse(next)
      if (parsed.success) state.value = parsed.data
    } else if (type === 'events.updated') {
      options.onEventsUpdated?.()
    } else if (type === 'weather.updated') {
      // Not tied to a display: it is the same weather for every wall. A bad one is ignored, so the last good one stays.
      const parsed = weatherSnapshotSchema.nullable().safeParse(nextWeather)
      if (parsed.success) weather.value = parsed.data
    } else if (type === 'special_days.updated') {
      // For every wall too, and ignored the same way when it is bad.
      const parsed = specialDaysResolutionSchema.nullable().safeParse(nextSpecialDays)
      if (parsed.success) specialDays.value = parsed.data
    } else if (type === 'alarm.updated') {
      // For every wall too. The schema also turns away a time that isn't an instant.
      const parsed = nextAlarmSchema.safeParse(nextAlarm)
      if (parsed.success) alarm.value = parsed.data
    } else if (type === 'layouts.updated') {
      // For every wall too. One bad layout drops the whole message: a half-drawn library is worse than the last good one.
      const parsed = customLayoutSchema.array().safeParse(nextLayouts)
      if (parsed.success) layouts.value = parsed.data
    } else if (type === 'stars.updated') {
      // For every wall too, and ignored the same way when it is bad.
      const parsed = starChartSchema.safeParse(nextStars)
      if (parsed.success) stars.value = parsed.data
    } else if (type === 'schedules.updated') {
      // For every wall too. One bad schedule drops the whole message, as with the layouts.
      const parsed = scheduleSchema.array().safeParse(nextSchedules)
      if (parsed.success) {
        schedules.value = parsed.data
        // A server from before P.9 sends none, and a bad one is as good as none: the wall then has no override days.
        overrideDays.value = parseScheduleOverrideDays(nextOverrideDays)
        sceneLooks.value = parseSceneLooks(nextSceneLooks)
      }
    } else if (type === 'settings.updated' && from === id) {
      // This display's own settings, as the settings page changes them. One that is the wrong shape, or names another display, is ignored.
      const parsed = displaySettingsSchema.safeParse(nextSettings)
      if (parsed.success && parsed.data.id === id) settings.value = parsed.data
    } else if (type === 'timers.updated' && from === id) {
      // This display's own timers: another display's are not for this wall. A list that is the wrong shape is ignored, so the last good one stays.
      const parsed = wallTimersSchema.safeParse(nextTimers)
      if (parsed.success) timers.value = parsed.data
    } else if (type === 'tiles.updated' && from === id) {
      // This display's own tiles, the same way.
      const parsed = wallTilesSchema.safeParse(nextTiles)
      if (parsed.success) tiles.value = parsed.data
    } else if (type === 'photo.next' && from === id) {
      photoNext.value++
    } else if (type === 'display.reload' && from === id) {
      options.onReload?.()
    } else if (type === 'display.removed' && from === id) {
      // Gone for good: close without a reconnect, as the server is about to close it too.
      close()
      status.value = 'closed'
      options.onRemoved?.()
    }
  }

  watch(() => toValue(displayId), (id) => {
    close()
    attempt = 0
    state.value = null
    weather.value = undefined
    specialDays.value = undefined
    alarm.value = undefined
    layouts.value = undefined
    stars.value = undefined
    schedules.value = undefined
    overrideDays.value = undefined
    sceneLooks.value = undefined
    settings.value = undefined
    timers.value = undefined
    tiles.value = undefined
    if (id) connect(id)
    else status.value = 'closed'
  }, { immediate: true })

  onScopeDispose(close)

  return { status, state, weather, specialDays, alarm, layouts, stars, schedules, overrideDays, sceneLooks, settings, timers, tiles, photoNext, opens }
}
