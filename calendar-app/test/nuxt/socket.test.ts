import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { effectScope, nextTick, ref } from 'vue'
import { useDisplaySocket } from '~/composables/useDisplaySocket'
import type { CustomLayout } from '../../shared/layouts'
import type { Schedule } from '../../shared/schedules'
import type { SpecialDaysResolution } from '../../shared/special-days'
import type { WeatherSnapshot } from '../../shared/weather'

// What the socket composable does with the weather messages. The state and
// reconnect behaviour is covered through the pages that use it.

class FakeSocket {
  static all: FakeSocket[] = []
  onopen: (() => void) | null = null
  onmessage: ((event: { data: string }) => void) | null = null
  onclose: (() => void) | null = null
  onerror: (() => void) | null = null
  constructor(public url: string) {
    FakeSocket.all.push(this)
  }

  close() {}
  push(message: unknown) {
    this.onmessage?.({ data: JSON.stringify(message) })
  }
}

const weather: WeatherSnapshot = {
  current: { condition: 'rainy', temperature: 12 },
  daily: [{ date: '2026-10-28', condition: 'rainy', high: 14, low: 8 }],
  hourly: [],
  temperature_unit: '°C',
  updated_at: '2026-10-28T09:00:00.000Z',
}

/** A socket for the hallway display, kept alive in a scope the test stops. */
function open() {
  const scope = effectScope()
  const socket = scope.run(() => useDisplaySocket('hallway'))!
  return { socket, scope, fake: FakeSocket.all.at(-1)! }
}

describe('useDisplaySocket weather', () => {
  beforeEach(() => {
    FakeSocket.all = []
    vi.stubGlobal('WebSocket', FakeSocket)
  })

  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it('has not heard any until the server sends it', () => {
    const { socket, scope } = open()

    expect(socket.weather.value).toBeUndefined()
    scope.stop()
  })

  it('keeps a snapshot, and then a null as the server saying there is none', () => {
    const { socket, scope, fake } = open()

    fake.push({ type: 'weather.updated', weather })
    expect(socket.weather.value).toEqual(weather)

    fake.push({ type: 'weather.updated', weather: null })
    expect(socket.weather.value).toBeNull()
    scope.stop()
  })

  it('ignores a payload that is the wrong shape, and keeps the last good one', () => {
    const { socket, scope, fake } = open()
    fake.push({ type: 'weather.updated', weather })

    fake.push({ type: 'weather.updated', weather: { current: 'sunny' } })
    fake.push({ type: 'weather.updated' })
    fake.push({ type: 'weather.updated', weather: { ...weather, current: { condition: 'hot', temperature: 1 } } })

    expect(socket.weather.value).toEqual(weather)
    scope.stop()
  })

  it('does not let it touch the state', () => {
    const { socket, scope, fake } = open()

    fake.push({ type: 'weather.updated', weather })

    expect(socket.state.value).toBeNull()
    scope.stop()
  })
})

const specialDays: SpecialDaysResolution = {
  today: '2026-10-31',
  from: '2026-09-17',
  to: '2026-11-14',
  tiles: [{ date: '2026-10-31', days: [{ id: 'halloween', name: 'Halloween', palette: 'night', tile_art: 'pumpkin.svg', person: null }] }],
  current: { id: 'halloween', name: 'Halloween', person: null },
  takeover: { id: 'halloween', name: 'Halloween', date: '2026-10-31', greeting: 'Happy Halloween', palette: 'night', animation: null, full_art: 'wall.webp', extra_art: null, full_art_portrait: null, backdrop_art: null, backdrop_art_portrait: null, extra_art_portrait: null, person: null },
  tomorrow_art: [],
}

describe('useDisplaySocket special days', () => {
  beforeEach(() => {
    FakeSocket.all = []
    vi.stubGlobal('WebSocket', FakeSocket)
  })

  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it('has not heard any until the server sends them', () => {
    const { socket, scope } = open()

    expect(socket.specialDays.value).toBeUndefined()
    scope.stop()
  })

  it('keeps a resolution, and then a null as the server saying there is none', () => {
    const { socket, scope, fake } = open()

    fake.push({ type: 'special_days.updated', special_days: specialDays })
    expect(socket.specialDays.value).toEqual(specialDays)

    fake.push({ type: 'special_days.updated', special_days: null })
    expect(socket.specialDays.value).toBeNull()
    scope.stop()
  })

  it('fills in tomorrow\'s art for a server that does not send it', () => {
    const { socket, scope, fake } = open()
    const { tomorrow_art: _none, ...older } = specialDays

    fake.push({ type: 'special_days.updated', special_days: older })

    expect(socket.specialDays.value?.tomorrow_art).toEqual([])
    scope.stop()
  })

  it('ignores a payload that is the wrong shape, and keeps the last good one', () => {
    const { socket, scope, fake } = open()
    fake.push({ type: 'special_days.updated', special_days: specialDays })

    fake.push({ type: 'special_days.updated', special_days: { today: 'tomorrow' } })
    fake.push({ type: 'special_days.updated' })
    fake.push({ type: 'special_days.updated', special_days: { ...specialDays, takeover: { ...specialDays.takeover, palette: 'neon' } } })

    expect(socket.specialDays.value).toEqual(specialDays)
    scope.stop()
  })

  it('does not let them touch the state or the weather', () => {
    const { socket, scope, fake } = open()

    fake.push({ type: 'special_days.updated', special_days: specialDays })

    expect(socket.state.value).toBeNull()
    expect(socket.weather.value).toBeUndefined()
    scope.stop()
  })
})

describe('useDisplaySocket next alarm', () => {
  beforeEach(() => {
    FakeSocket.all = []
    vi.stubGlobal('WebSocket', FakeSocket)
  })

  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it('has not heard any until the server sends it', () => {
    const { socket, scope } = open()

    expect(socket.alarm.value).toBeUndefined()
    scope.stop()
  })

  it('keeps an alarm, and then a null as the server saying there is none', () => {
    const { socket, scope, fake } = open()

    fake.push({ type: 'alarm.updated', alarm: '2026-10-29T06:45:00.000Z' })
    expect(socket.alarm.value).toBe('2026-10-29T06:45:00.000Z')

    fake.push({ type: 'alarm.updated', alarm: null })
    expect(socket.alarm.value).toBeNull()
    scope.stop()
  })

  it('takes a time with an offset', () => {
    const { socket, scope, fake } = open()

    fake.push({ type: 'alarm.updated', alarm: '2026-10-29T07:45:00+01:00' })

    expect(socket.alarm.value).toBe('2026-10-29T07:45:00+01:00')
    scope.stop()
  })

  it('ignores a payload that is not a time, and keeps the last good one', () => {
    const { socket, scope, fake } = open()
    fake.push({ type: 'alarm.updated', alarm: '2026-10-29T06:45:00.000Z' })

    fake.push({ type: 'alarm.updated', alarm: 'half past six' })
    fake.push({ type: 'alarm.updated', alarm: 645 })
    fake.push({ type: 'alarm.updated' })

    expect(socket.alarm.value).toBe('2026-10-29T06:45:00.000Z')
    scope.stop()
  })

  it('does not let it touch the state, the weather or the special days', () => {
    const { socket, scope, fake } = open()

    fake.push({ type: 'alarm.updated', alarm: '2026-10-29T06:45:00.000Z' })

    expect(socket.state.value).toBeNull()
    expect(socket.weather.value).toBeUndefined()
    expect(socket.specialDays.value).toBeUndefined()
    scope.stop()
  })
})

describe('useDisplaySocket photo.next and opens', () => {
  beforeEach(() => {
    FakeSocket.all = []
    vi.stubGlobal('WebSocket', FakeSocket)
  })

  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it('counts a photo.next for its own display, and nothing else', () => {
    const { socket, scope, fake } = open()
    expect(socket.photoNext.value).toBe(0)

    fake.push({ type: 'photo.next', display_id: 'hallway' })
    fake.push({ type: 'photo.next', display_id: 'hallway' })
    fake.push({ type: 'photo.next', display_id: 'kitchen' })
    fake.push({ type: 'photo.next' })

    expect(socket.photoNext.value).toBe(2)
    expect(socket.state.value).toBeNull()
    scope.stop()
  })

  it('counts each time the socket opens, a reconnect included', () => {
    const { socket, scope, fake } = open()
    expect(socket.opens.value).toBe(0)

    fake.onopen?.()
    expect(socket.opens.value).toBe(1)

    fake.onopen?.()
    expect(socket.opens.value).toBe(2)
    scope.stop()
  })
})

describe('useDisplaySocket settings', () => {
  const settings = {
    id: 'hallway',
    name: 'Hallway',
    theme: 'dark',
    highlight_font: 'caprasimo',
    style: 'soft', styles: { month: 'soft', week: 'soft', week_parts: 'soft', agenda: 'soft', days: 'soft', today: 'soft', stars: 'soft' },
    week_start: 'sunday',
    timezone: 'Europe/London',
    burn_in: false,
    motion: 'off',
    takeover_art: 'behind',
    orientation: 'auto',
    night_text: 'first_event',
    week_hours: { from: 6, to: 22 },
    day_parts: { afternoon: 11, evening: 18 },
    weather_on_dates: { month: true, week: true, week_parts: true, agenda: true },
    weather_animations: {}, wind_above: null, wind_unit: null,
    show_locations: true,
    photo_sources: ['local'],
    cameras: [],
    share: { enabled: true, hold_minutes: 5 },
  }

  beforeEach(() => {
    FakeSocket.all = []
    vi.stubGlobal('WebSocket', FakeSocket)
  })

  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it('has not heard any until the server sends them', () => {
    const { socket, scope } = open()

    expect(socket.settings.value).toBeUndefined()
    scope.stop()
  })

  it('keeps the settings sent for its own display, and the newest after a change', () => {
    const { socket, scope, fake } = open()

    fake.push({ type: 'settings.updated', display_id: 'hallway', settings })
    expect(socket.settings.value).toEqual(settings)

    fake.push({ type: 'settings.updated', display_id: 'hallway', settings: { ...settings, theme: 'light' } })
    expect(socket.settings.value?.theme).toBe('light')
    scope.stop()
  })

  it('ignores another display\'s, and a payload that is the wrong shape', () => {
    const { socket, scope, fake } = open()
    fake.push({ type: 'settings.updated', display_id: 'hallway', settings })

    fake.push({ type: 'settings.updated', display_id: 'kitchen', settings: { ...settings, id: 'kitchen', theme: 'light' } })
    fake.push({ type: 'settings.updated', display_id: 'hallway', settings: { ...settings, theme: 'purple' } })
    fake.push({ type: 'settings.updated', display_id: 'hallway', settings: { ...settings, id: 'kitchen' } })
    fake.push({ type: 'settings.updated', display_id: 'hallway', settings: null })

    expect(socket.settings.value).toEqual(settings)
    scope.stop()
  })

  it('forgets them when the display changes', async () => {
    const id = ref<string | null>('hallway')
    const scope = effectScope()
    const socket = scope.run(() => useDisplaySocket(id))!
    FakeSocket.all.at(-1)!.push({ type: 'settings.updated', display_id: 'hallway', settings })

    id.value = 'kitchen'
    await nextTick()

    expect(socket.settings.value).toBeUndefined()
    scope.stop()
  })
})

describe('useDisplaySocket layouts', () => {
  const layout: CustomLayout = {
    id: 'kitchen',
    name: 'Kitchen',
    landscape: { rows: [{ size: 1, panes: [{ component: 'photo', size: 2 }, { component: 'week', size: 3 }] }] },
    portrait: { rows: [{ size: 2, panes: [{ component: 'photo', size: 1 }] }, { size: 3, panes: [{ component: 'week', size: 1 }] }] },
    options: {},
    photo_feed: null,
    created_at: '2026-10-28T12:00:00.000Z',
    updated_at: '2026-10-28T12:00:00.000Z',
  }

  beforeEach(() => {
    FakeSocket.all = []
    vi.stubGlobal('WebSocket', FakeSocket)
  })

  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it('has not heard any until the server sends them', () => {
    const { socket, scope } = open()

    expect(socket.layouts.value).toBeUndefined()
    scope.stop()
  })

  it('keeps the list, and then an empty one as the library being emptied', () => {
    const { socket, scope, fake } = open()

    fake.push({ type: 'layouts.updated', layouts: [layout] })
    expect(socket.layouts.value).toEqual([layout])

    fake.push({ type: 'layouts.updated', layouts: [] })
    expect(socket.layouts.value).toEqual([])
    scope.stop()
  })

  it('drops a message with a layout that does not parse, and keeps the last good list', () => {
    const { socket, scope, fake } = open()
    fake.push({ type: 'layouts.updated', layouts: [layout] })

    fake.push({ type: 'layouts.updated', layouts: [layout, { ...layout, id: 'Bad Id' }] })
    fake.push({ type: 'layouts.updated', layouts: [{ ...layout, portrait: { rows: [] } }] })
    fake.push({ type: 'layouts.updated', layouts: 'none' })
    fake.push({ type: 'layouts.updated' })

    expect(socket.layouts.value).toEqual([layout])
    scope.stop()
  })
})

describe('useDisplaySocket schedules', () => {
  const schedule: Schedule = {
    id: 'kitchen-week',
    name: 'Kitchen week',
    overrides: [],
    entries: [{ days: ['mon', 'tue'], from: '06:30', to: '08:30', action: { type: 'playlist', steps: [{ view: 'agenda', seconds: 120 }] } }],
  }

  beforeEach(() => {
    FakeSocket.all = []
    vi.stubGlobal('WebSocket', FakeSocket)
  })

  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it('has not heard any until the server sends them', () => {
    const { socket, scope } = open()

    expect(socket.schedules.value).toBeUndefined()
    scope.stop()
  })

  it('keeps the list, and then an empty one as the library being emptied', () => {
    const { socket, scope, fake } = open()

    fake.push({ type: 'schedules.updated', schedules: [schedule] })
    expect(socket.schedules.value).toEqual([schedule])

    fake.push({ type: 'schedules.updated', schedules: [] })
    expect(socket.schedules.value).toEqual([])
    scope.stop()
  })

  it('drops a message with a schedule that does not parse, and keeps the last good list', () => {
    const { socket, scope, fake } = open()
    fake.push({ type: 'schedules.updated', schedules: [schedule] })

    fake.push({ type: 'schedules.updated', schedules: [schedule, { ...schedule, id: 'Bad Id' }] })
    fake.push({ type: 'schedules.updated', schedules: [{ ...schedule, entries: [{ ...schedule.entries[0], from: '25:00' }] }] })
    fake.push({ type: 'schedules.updated', schedules: [{ ...schedule, extra: true }] })
    fake.push({ type: 'schedules.updated', schedules: 'none' })
    fake.push({ type: 'schedules.updated' })

    expect(socket.schedules.value).toEqual([schedule])
    scope.stop()
  })

  it('takes the library for every display, whatever display id the message names', () => {
    const { socket, scope, fake } = open()

    fake.push({ type: 'schedules.updated', display_id: 'kitchen', schedules: [schedule] })

    expect(socket.schedules.value).toEqual([schedule])
    scope.stop()
  })

  it('keeps the override days a schedules message carries, and {} for a missing or bad one', () => {
    const { socket, scope, fake } = open()
    expect(socket.overrideDays.value).toBeUndefined()

    fake.push({ type: 'schedules.updated', schedules: [schedule], override_days: { 'kitchen-week': { birthdays: ['2026-12-20', '2027-03-04'] } } })
    expect(socket.overrideDays.value).toEqual({ 'kitchen-week': { birthdays: ['2026-12-20', '2027-03-04'] } })

    // A server from before P.9 sends none.
    fake.push({ type: 'schedules.updated', schedules: [schedule] })
    expect(socket.overrideDays.value).toEqual({})

    fake.push({ type: 'schedules.updated', schedules: [schedule], override_days: { 'kitchen-week': { birthdays: ['2026-12-20'] } } })
    for (const bad of ['text', null, 7, [], { 'kitchen-week': 'x' }, { 'kitchen-week': { birthdays: 'x' } }, { 'kitchen-week': { birthdays: ['20 Dec'] } }]) {
      fake.push({ type: 'schedules.updated', schedules: [schedule], override_days: bad })
      expect(socket.overrideDays.value, JSON.stringify(bad)).toEqual({})
      fake.push({ type: 'schedules.updated', schedules: [schedule], override_days: { 'kitchen-week': { birthdays: ['2026-12-20'] } } })
    }
    scope.stop()
  })

  it('leaves the override days alone when the schedules do not parse', () => {
    const { socket, scope, fake } = open()
    fake.push({ type: 'schedules.updated', schedules: [schedule], override_days: { 'kitchen-week': { birthdays: ['2026-12-20'] } } })

    fake.push({ type: 'schedules.updated', schedules: 'none', override_days: {} })

    expect(socket.overrideDays.value).toEqual({ 'kitchen-week': { birthdays: ['2026-12-20'] } })
    scope.stop()
  })

  it('forgets them when the display changes', async () => {
    const id = ref<string | null>('hallway')
    const scope = effectScope()
    const socket = scope.run(() => useDisplaySocket(id))!
    FakeSocket.all.at(-1)!.push({ type: 'schedules.updated', schedules: [schedule], override_days: { 'kitchen-week': { birthdays: ['2026-12-20'] } } })

    id.value = 'kitchen'
    await nextTick()

    expect(socket.schedules.value).toBeUndefined()
    expect(socket.overrideDays.value).toBeUndefined()
    scope.stop()
  })
})

describe('useDisplaySocket stars', () => {
  const stars = { people: [{ id: 'isla', name: 'Isla', initial: 'I', colour: '#D27FA0', period: 'week', goal: null }], counts: { isla: { '2026-11-09': 3 } } }

  beforeEach(() => {
    FakeSocket.all = []
    vi.stubGlobal('WebSocket', FakeSocket)
  })

  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it('has not heard the chart until the server sends it, then keeps the latest', () => {
    const { socket, scope, fake } = open()
    expect(socket.stars.value).toBeUndefined()

    fake.push({ type: 'stars.updated', stars })
    expect(socket.stars.value).toEqual(stars)

    fake.push({ type: 'stars.updated', stars: { people: [], counts: {} } })
    expect(socket.stars.value).toEqual({ people: [], counts: {} })
    scope.stop()
  })

  it('drops a chart that does not parse, and keeps the last good one', () => {
    const { socket, scope, fake } = open()
    fake.push({ type: 'stars.updated', stars })

    fake.push({ type: 'stars.updated', stars: { people: [{ id: 'isla' }], counts: {} } })
    fake.push({ type: 'stars.updated', stars: 'none' })
    fake.push({ type: 'stars.updated' })

    expect(socket.stars.value).toEqual(stars)
    scope.stop()
  })
})

describe('useDisplaySocket timers', () => {
  const pasta = { id: 'timer.pasta', label: 'Pasta', status: 'running', ends_at: '2026-10-28T09:46:00.000Z', remaining_seconds: null, duration_seconds: 600 }

  beforeEach(() => {
    FakeSocket.all = []
    vi.stubGlobal('WebSocket', FakeSocket)
  })

  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it('has not heard any until the server sends them', () => {
    const { socket, scope } = open()

    expect(socket.timers.value).toBeUndefined()
    scope.stop()
  })

  it('keeps the timers sent for its own display, and an empty list as none', () => {
    const { socket, scope, fake } = open()

    fake.push({ type: 'timers.updated', display_id: 'hallway', timers: [pasta] })
    expect(socket.timers.value).toEqual([pasta])

    fake.push({ type: 'timers.updated', display_id: 'hallway', timers: [] })
    expect(socket.timers.value).toEqual([])
    scope.stop()
  })

  it('ignores the timers of another display', () => {
    const { socket, scope, fake } = open()

    fake.push({ type: 'timers.updated', display_id: 'kitchen', timers: [pasta] })

    expect(socket.timers.value).toBeUndefined()
    scope.stop()
  })

  it('drops a payload that is the wrong shape, and keeps the last good list', () => {
    const { socket, scope, fake } = open()
    fake.push({ type: 'timers.updated', display_id: 'hallway', timers: [pasta] })

    fake.push({ type: 'timers.updated', display_id: 'hallway', timers: [{ ...pasta, status: 'exploding' }] })
    fake.push({ type: 'timers.updated', display_id: 'hallway', timers: 'soon' })
    fake.push({ type: 'timers.updated', display_id: 'hallway' })

    expect(socket.timers.value).toEqual([pasta])
    scope.stop()
  })

  it('keeps its timers when the socket drops, as the wall counts them down itself', () => {
    const { socket, scope, fake } = open()
    fake.push({ type: 'timers.updated', display_id: 'hallway', timers: [pasta] })

    fake.onclose?.()

    expect(socket.status.value).toBe('closed')
    expect(socket.timers.value).toEqual([pasta])
    scope.stop()
  })
})

describe('useDisplaySocket display.reload', () => {
  beforeEach(() => {
    FakeSocket.all = []
    vi.stubGlobal('WebSocket', FakeSocket)
  })

  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it('calls onReload for its own display, and for nothing else', () => {
    const onReload = vi.fn()
    const scope = effectScope()
    scope.run(() => useDisplaySocket('hallway', { onReload }))
    const fake = FakeSocket.all.at(-1)!

    fake.push({ type: 'display.reload', display_id: 'kitchen' })
    fake.push({ type: 'display.reload' })
    expect(onReload).not.toHaveBeenCalled()

    fake.push({ type: 'display.reload', display_id: 'hallway' })
    expect(onReload).toHaveBeenCalledOnce()
    scope.stop()
  })
})

describe('useDisplaySocket tiles', () => {
  const tiles = {
    tiles: [{ id: 'outside', label: 'Outside', entity_id: 'sensor.outside', conditions: [] }],
    readings: { 'sensor.outside': { state: '4', unit: '°C', attributes: {}, stale: false } },
  }

  beforeEach(() => {
    FakeSocket.all = []
    vi.stubGlobal('WebSocket', FakeSocket)
  })

  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it('has not heard any until the server sends them, then keeps its own display\'s', () => {
    const { socket, scope, fake } = open()
    expect(socket.tiles.value).toBeUndefined()

    fake.push({ type: 'tiles.updated', display_id: 'kitchen', tiles })
    expect(socket.tiles.value).toBeUndefined()

    fake.push({ type: 'tiles.updated', display_id: 'hallway', tiles })
    expect(socket.tiles.value).toEqual(tiles)
    scope.stop()
  })

  it('drops a payload that is the wrong shape, and keeps the last good one', () => {
    const { socket, scope, fake } = open()
    fake.push({ type: 'tiles.updated', display_id: 'hallway', tiles })

    fake.push({ type: 'tiles.updated', display_id: 'hallway', tiles: { tiles: [{ id: 'x' }], readings: {} } })
    fake.push({ type: 'tiles.updated', display_id: 'hallway', tiles: 'none' })
    fake.push({ type: 'tiles.updated', display_id: 'hallway' })

    expect(socket.tiles.value).toEqual(tiles)
    scope.stop()
  })
})

describe('useDisplaySocket when the display is removed', () => {
  beforeEach(() => {
    FakeSocket.all = []
    vi.useFakeTimers()
    vi.stubGlobal('WebSocket', FakeSocket)
  })

  afterEach(() => {
    vi.useRealTimers()
    vi.unstubAllGlobals()
  })

  it('closes, calls onRemoved and does not reconnect', () => {
    const onRemoved = vi.fn()
    const scope = effectScope()
    const socket = scope.run(() => useDisplaySocket('hallway', { onRemoved }))!
    const fake = FakeSocket.all.at(-1)!
    fake.onopen?.()

    fake.push({ type: 'display.removed', display_id: 'hallway' })
    fake.onclose?.()
    vi.advanceTimersByTime(10 * 60_000)

    expect(onRemoved).toHaveBeenCalledTimes(1)
    expect(socket.status.value).toBe('closed')
    expect(FakeSocket.all).toHaveLength(1)
    scope.stop()
  })

  it('ignores another display\'s removal', () => {
    const onRemoved = vi.fn()
    const scope = effectScope()
    const socket = scope.run(() => useDisplaySocket('hallway', { onRemoved }))!
    const fake = FakeSocket.all.at(-1)!
    fake.onopen?.()

    fake.push({ type: 'display.removed', display_id: 'kitchen' })

    expect(onRemoved).not.toHaveBeenCalled()
    expect(socket.status.value).toBe('open')
    scope.stop()
  })
})
