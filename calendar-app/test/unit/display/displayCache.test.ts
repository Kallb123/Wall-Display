import { describe, expect, it } from 'vitest'
import { displayStateSchema } from '../../../shared/display'
import type { DisplaySettings } from '../../../shared/display'
import { loadCache, loadLastDisplayId, saveCache, saveLastDisplayId } from '../../../app/utils/displayCache'
import type { DisplayCache } from '../../../app/utils/displayCache'
import type { CustomLayout } from '../../../shared/layouts'
import type { Schedule } from '../../../shared/schedules'
import type { SpecialDaysResolution } from '../../../shared/special-days'
import type { WeatherSnapshot } from '../../../shared/weather'

/** The parts of Storage the cache uses, backed by a map. */
class FakeStorage {
  items = new Map<string, string>()
  getItem(key: string) {
    return this.items.get(key) ?? null
  }

  setItem(key: string, value: string) {
    this.items.set(key, value)
  }
}

const asStorage = (storage: object) => storage as Storage

/** A storage that throws on every use, as a blocked or full one does. */
const broken = asStorage({
  getItem() {
    throw new Error('blocked')
  },
  setItem() {
    throw new Error('full')
  },
})

const settings: DisplaySettings = { id: 'hallway', name: 'Hallway', theme: 'light', highlight_font: 'caprasimo', style: 'soft', styles: { month: 'soft', week: 'soft', week_parts: 'soft', agenda: 'soft', days: 'soft', today: 'soft', stars: 'soft' }, week_start: 'monday', timezone: 'Europe/London', burn_in: true, motion: 'off', takeover_art: 'behind', orientation: 'auto', night_text: 'none', week_hours: { from: 7, to: 21 }, day_parts: { afternoon: 12, evening: 17 }, weather_on_dates: { month: true, week: true, week_parts: true, agenda: true }, weather_animations: {}, wind_above: null, wind_unit: null, show_locations: true, photo_sources: [], cameras: [], share: { enabled: true, hold_minutes: 5 } }
const weather: WeatherSnapshot = {
  current: { condition: 'rainy', temperature: 12 },
  daily: [{ date: '2026-10-28', condition: 'rainy', high: 14, low: 8 }],
  hourly: [],
  temperature_unit: '°C',
  updated_at: '2026-10-28T09:00:00.000Z',
}
const specialDays: SpecialDaysResolution = {
  today: '2026-10-31',
  from: '2026-09-17',
  to: '2026-11-14',
  tiles: [{ date: '2026-10-31', days: [{ id: 'halloween', name: 'Halloween', palette: 'night', tile_art: 'pumpkin.svg', person: null }] }],
  current: { id: 'halloween', name: 'Halloween', person: null },
  takeover: { id: 'halloween', name: 'Halloween', date: '2026-10-31', greeting: 'Happy Halloween', palette: 'night', animation: null, full_art: 'wall.webp', extra_art: null, full_art_portrait: null, backdrop_art: null, backdrop_art_portrait: null, extra_art_portrait: null, person: null },
  tomorrow_art: ['bonfire.webp'],
}
const layout: CustomLayout = {
  id: 'kitchen',
  name: 'Kitchen',
  landscape: { rows: [{ size: 1, panes: [{ component: 'week', size: 2 }, { component: 'agenda', size: 1 }] }] },
  portrait: { rows: [{ size: 1, panes: [{ component: 'week', size: 2 }] }, { size: 1, panes: [{ component: 'agenda', size: 1 }] }] },
  options: { week: { show_hours: false } },
  photo_feed: null,
  created_at: '2026-10-01T09:00:00.000Z',
  updated_at: '2026-10-01T09:00:00.000Z',
}
const schedule: Schedule = {
  id: 'morning',
  name: 'Morning',
  entries: [
    { days: ['mon', 'tue'], from: '09:00', to: '11:00', action: { type: 'playlist', steps: [{ view: 'agenda', seconds: 300 }, { view: 'photo', seconds: 300, photo_feed: 'mountains' }] } },
    { days: ['mon', 'tue'], from: '11:00', to: '12:00', action: { type: 'screen_off', wake_on_presence: true } },
  ],
  overrides: [],
}
const entry: DisplayCache = {
  settings,
  state: displayStateSchema.parse({ view: 'agenda', brightness: 40 }),
  events: [],
  weather: null,
  special_days: null,
  alarm: null,
  layouts: [],
  schedules: [],
  override_days: {},
  stars: null,
  saved_at: '2026-10-28T09:41:00.000Z',
}

describe('the display cache', () => {
  it('gives back what was saved, under wallcal:display:<id>', () => {
    const storage = new FakeStorage()

    expect(saveCache(asStorage(storage), 'hallway', entry)).toBe(true)

    expect([...storage.items.keys()]).toEqual(['wallcal:display:hallway'])
    expect(loadCache(asStorage(storage), 'hallway')).toEqual(entry)
  })

  it('keeps each display apart', () => {
    const storage = new FakeStorage()
    saveCache(asStorage(storage), 'hallway', entry)

    expect(loadCache(asStorage(storage), 'kitchen')).toBeNull()
  })

  it('returns null for a missing, corrupt or wrongly shaped entry', () => {
    const storage = new FakeStorage()
    expect(loadCache(asStorage(storage), 'hallway')).toBeNull()

    for (const bad of ['{not json', 'null', '[]', '"text"', '{}', JSON.stringify({ ...entry, state: { view: 'sideways' } }), JSON.stringify({ ...entry, events: 'none' })]) {
      storage.setItem('wallcal:display:hallway', bad)
      expect(loadCache(asStorage(storage), 'hallway')).toBeNull()
    }
  })

  it('fills in state fields an older entry lacks', () => {
    const storage = new FakeStorage()
    storage.setItem('wallcal:display:hallway', JSON.stringify({ ...entry, state: { view: 'week' } }))

    expect(loadCache(asStorage(storage), 'hallway')?.state).toEqual(displayStateSchema.parse({ view: 'week' }))
  })

  it('keeps the weather that was saved', () => {
    const storage = new FakeStorage()
    saveCache(asStorage(storage), 'hallway', { ...entry, weather })

    expect(loadCache(asStorage(storage), 'hallway')?.weather).toEqual(weather)
  })

  it('loads an entry saved before there was weather, with none', () => {
    const storage = new FakeStorage()
    const { weather: _none, ...older } = entry
    storage.setItem('wallcal:display:hallway', JSON.stringify(older))

    expect(loadCache(asStorage(storage), 'hallway')).toEqual(entry)
  })

  it('drops weather that is the wrong shape and keeps the rest', () => {
    const storage = new FakeStorage()
    storage.setItem('wallcal:display:hallway', JSON.stringify({ ...entry, weather: { current: 'sunny' } }))

    expect(loadCache(asStorage(storage), 'hallway')).toEqual(entry)
  })

  it('keeps the alarm that was saved', () => {
    const storage = new FakeStorage()
    saveCache(asStorage(storage), 'hallway', { ...entry, alarm: '2026-10-29T06:45:00.000Z' })

    expect(loadCache(asStorage(storage), 'hallway')?.alarm).toBe('2026-10-29T06:45:00.000Z')
  })

  it('loads an entry saved before there was an alarm, with none', () => {
    const storage = new FakeStorage()
    const { alarm: _none, ...older } = entry
    storage.setItem('wallcal:display:hallway', JSON.stringify(older))

    expect(loadCache(asStorage(storage), 'hallway')).toEqual(entry)
  })

  it('drops an alarm that is not a time and keeps the rest', () => {
    const storage = new FakeStorage()
    storage.setItem('wallcal:display:hallway', JSON.stringify({ ...entry, alarm: 'half past six' }))

    expect(loadCache(asStorage(storage), 'hallway')).toEqual(entry)
  })

  it('keeps the layouts that were saved', () => {
    const storage = new FakeStorage()
    saveCache(asStorage(storage), 'hallway', { ...entry, layouts: [layout] })

    expect(loadCache(asStorage(storage), 'hallway')?.layouts).toEqual([layout])
  })

  it('loads a layout cached before pane options, with none set', () => {
    const storage = new FakeStorage()
    const { options: _none, ...older } = layout
    storage.setItem('wallcal:display:hallway', JSON.stringify({ ...entry, layouts: [older] }))

    expect(loadCache(asStorage(storage), 'hallway')?.layouts).toEqual([{ ...older, options: {} }])
  })

  it('loads an entry saved before there were layouts, with none', () => {
    const storage = new FakeStorage()
    const { layouts: _none, ...older } = entry
    storage.setItem('wallcal:display:hallway', JSON.stringify(older))

    expect(loadCache(asStorage(storage), 'hallway')).toEqual(entry)
  })

  it('drops a layout that is the wrong shape and keeps the others', () => {
    const storage = new FakeStorage()
    storage.setItem('wallcal:display:hallway', JSON.stringify({ ...entry, layouts: [{ id: 'broken' }, layout] }))

    expect(loadCache(asStorage(storage), 'hallway')?.layouts).toEqual([layout])
  })

  const stars = { people: [{ id: 'isla', name: 'Isla', initial: 'I', colour: '#D27FA0', period: 'week' as const, goal: 10 }], counts: { isla: { '2026-11-09': 3 } } }

  it('keeps the star chart that was saved', () => {
    const storage = new FakeStorage()
    saveCache(asStorage(storage), 'hallway', { ...entry, stars })

    expect(loadCache(asStorage(storage), 'hallway')?.stars).toEqual(stars)
  })

  it('loads an entry saved before the star chart, or with a bad one, with none', () => {
    const storage = new FakeStorage()
    storage.setItem('wallcal:display:hallway', JSON.stringify(entry))
    expect(loadCache(asStorage(storage), 'hallway')?.stars).toBeNull()

    storage.setItem('wallcal:display:hallway', JSON.stringify({ ...entry, stars: { people: [{ id: 'isla' }], counts: {} } }))
    expect(loadCache(asStorage(storage), 'hallway')?.stars).toBeNull()
    expect(loadCache(asStorage(storage), 'hallway')?.layouts).toEqual([])
  })

  const tiles = {
    tiles: [{ id: 'outside', label: 'Outside', entity_id: 'sensor.outside', conditions: [] }],
    readings: { 'sensor.outside': { state: '4', unit: '°C', attributes: {}, stale: false } },
  }

  it('keeps the tiles and their last readings that were saved', () => {
    const storage = new FakeStorage()
    saveCache(asStorage(storage), 'hallway', { ...entry, tiles })

    expect(loadCache(asStorage(storage), 'hallway')?.tiles).toEqual(tiles)
  })

  it('loads an entry saved before the tiles, or with bad ones, with none', () => {
    const storage = new FakeStorage()
    storage.setItem('wallcal:display:hallway', JSON.stringify(entry))
    expect(loadCache(asStorage(storage), 'hallway')?.tiles).toBeUndefined()

    storage.setItem('wallcal:display:hallway', JSON.stringify({ ...entry, tiles: { tiles: [{ id: 'x' }], readings: {} } }))
    expect(loadCache(asStorage(storage), 'hallway')?.tiles).toBeUndefined()
    expect(loadCache(asStorage(storage), 'hallway')?.stars).toBeNull()
  })

  it('keeps the special days that were saved', () => {
    const storage = new FakeStorage()
    saveCache(asStorage(storage), 'hallway', { ...entry, special_days: specialDays })

    expect(loadCache(asStorage(storage), 'hallway')?.special_days).toEqual(specialDays)
  })

  it('loads an entry saved before special days, with none', () => {
    const storage = new FakeStorage()
    const { special_days: _none, ...older } = entry
    storage.setItem('wallcal:display:hallway', JSON.stringify(older))

    expect(loadCache(asStorage(storage), 'hallway')).toEqual(entry)
  })

  it('drops special days that are the wrong shape and keeps the rest', () => {
    const storage = new FakeStorage()
    for (const bad of [{ today: 'tomorrow' }, 'halloween', { ...specialDays, takeover: { ...specialDays.takeover, palette: 'neon' } }]) {
      storage.setItem('wallcal:display:hallway', JSON.stringify({ ...entry, special_days: bad }))

      expect(loadCache(asStorage(storage), 'hallway')).toEqual(entry)
    }
  })

  it('survives storage that is missing or throws', () => {
    expect(loadCache(null, 'hallway')).toBeNull()
    expect(saveCache(null, 'hallway', entry)).toBe(false)
    expect(loadCache(broken, 'hallway')).toBeNull()
    expect(saveCache(broken, 'hallway', entry)).toBe(false)
  })
})

describe('the cached override days', () => {
  const days = { morning: { birthdays: ['2026-12-20', '2027-03-04'] } }

  it('gives back the override days that were saved', () => {
    const storage = new FakeStorage()
    saveCache(asStorage(storage), 'hallway', { ...entry, override_days: days })

    expect(loadCache(asStorage(storage), 'hallway')?.override_days).toEqual(days)
  })

  it('loads an entry saved before override days, with none', () => {
    const storage = new FakeStorage()
    const { override_days: _none, ...older } = entry as typeof entry & { override_days?: unknown }
    storage.setItem('wallcal:display:hallway', JSON.stringify(older))

    expect(loadCache(asStorage(storage), 'hallway')?.override_days).toEqual({})
  })

  it('has none when what was saved is the wrong shape', () => {
    const storage = new FakeStorage()
    for (const bad of ['text', [], { morning: ['2026-12-20'] }, { morning: { birthdays: ['soon'] } }]) {
      storage.setItem('wallcal:display:hallway', JSON.stringify({ ...entry, override_days: bad }))
      expect(loadCache(asStorage(storage), 'hallway')?.override_days, JSON.stringify(bad)).toEqual({})
    }
  })
})

describe('the cached scene looks', () => {
  const look = { name: 'Christmas', special_days: null }

  it('gives back the scene looks that were saved', () => {
    const storage = new FakeStorage()
    saveCache(asStorage(storage), 'hallway', { ...entry, scene_looks: { christmas: look } })

    expect(loadCache(asStorage(storage), 'hallway')?.scene_looks).toEqual({ christmas: look })
  })

  it('loads an entry saved before scene looks without any, so the wall does not take every scene to be gone', () => {
    const storage = new FakeStorage()
    storage.setItem('wallcal:display:hallway', JSON.stringify(entry))

    expect(loadCache(asStorage(storage), 'hallway')?.scene_looks).toBeUndefined()
  })

  it('drops an entry that is the wrong shape and keeps the rest', () => {
    const storage = new FakeStorage()
    storage.setItem('wallcal:display:hallway', JSON.stringify({ ...entry, scene_looks: { christmas: look, bad: { name: 'Bad', special_days: { nonsense: 1 } }, worse: 'text', nameless: { special_days: null } } }))

    expect(loadCache(asStorage(storage), 'hallway')?.scene_looks).toEqual({ christmas: look })
  })
})

describe('the cached schedules', () => {
  it('gives back the schedule library that was saved', () => {
    const storage = new FakeStorage()
    const other: Schedule = { id: 'night', name: 'Night', entries: [], overrides: [] }
    saveCache(asStorage(storage), 'hallway', { ...entry, schedules: [schedule, other] })

    expect(loadCache(asStorage(storage), 'hallway')?.schedules).toEqual([schedule, other])
  })

  it('loads an entry saved before there were schedules, with none', () => {
    const storage = new FakeStorage()
    const { schedules: _none, ...older } = entry
    storage.setItem('wallcal:display:hallway', JSON.stringify(older))

    expect(loadCache(asStorage(storage), 'hallway')?.schedules).toEqual([])
  })

  it('drops a schedule that no longer parses and keeps the rest', () => {
    const storage = new FakeStorage()
    const overlapping = { ...schedule, id: 'clash', entries: [schedule.entries[0], schedule.entries[0]] }
    storage.setItem('wallcal:display:hallway', JSON.stringify({ ...entry, schedules: [{ id: 'broken' }, schedule, overlapping, 'text', null] }))

    expect(loadCache(asStorage(storage), 'hallway')?.schedules).toEqual([schedule])
  })

  it('has none when what was saved is not a list', () => {
    const storage = new FakeStorage()
    storage.setItem('wallcal:display:hallway', JSON.stringify({ ...entry, schedules: { morning: schedule } }))

    expect(loadCache(asStorage(storage), 'hallway')?.schedules).toEqual([])
  })
})

describe('the last display id', () => {
  it('is remembered under wallcal:last-display', () => {
    const storage = new FakeStorage()
    expect(loadLastDisplayId(asStorage(storage))).toBeNull()

    saveLastDisplayId(asStorage(storage), 'kitchen')

    expect(storage.items.get('wallcal:last-display')).toBe('kitchen')
    expect(loadLastDisplayId(asStorage(storage))).toBe('kitchen')
  })

  it('survives storage that is missing or throws', () => {
    expect(loadLastDisplayId(null)).toBeNull()
    expect(loadLastDisplayId(broken)).toBeNull()
    expect(() => saveLastDisplayId(broken, 'kitchen')).not.toThrow()
    expect(() => saveLastDisplayId(null, 'kitchen')).not.toThrow()
  })
})
