import { describe, expect, it } from 'vitest'
import { applyDisplayCreate, applyDisplayRemove, applyDisplayUpdate, displayBodySchema, displaySetupStatus, whoUsesDisplay } from '../../../server/settings/displays'
import { SettingsRefusedError, UnknownItemError } from '../../../server/settings/refusal'
import type { SettingsChange } from '../../../server/settings/refusal'
import { saveChange } from '../../../server/settings/save'
import { deleteDisplayState, loadDisplayState, saveDisplayState } from '../../../server/control/store'
import { defaultDisplayState } from '../../../server/control/commands'
import { storeWith } from '../config/storeHelpers'
import { PHOTOS, rawConfig } from './helpers'

// Displays: the bodies, the writes against the config's own checks, and who
// still uses a display. Against a real config store, so a refusal that comes
// from the config's checks is the real one.

const HA = { homeassistant: { url: 'http://ha.local:8123', token: 'secret-token' } }
const MONITOR = { entity_id: 'media_player.kitchen_monitor', wall_source: 'HDMI 1', power: true, track_input: false }

function setup(extra: Record<string, unknown> = {}, display: Record<string, unknown> = {}) {
  const context = storeWith(rawConfig(extra, display))
  const save = (build: (raw: ReturnType<typeof context.store.raw>) => SettingsChange) => saveChange(context.store, build)
  return { ...context, save }
}

function refusal(run: () => unknown) {
  try {
    run()
  } catch (error) {
    if (error instanceof SettingsRefusedError) return error.refusal
    throw error
  }
  throw new Error('was not refused')
}

describe('displaySetupStatus', () => {
  it('lists each display with its name, initial state and monitor, null when not set, in config order', () => {
    const { store } = setup({ ...HA, ...PHOTOS }, { initial_state: { view: 'week', auto_presence: false }, monitor: MONITOR })

    expect(displaySetupStatus(store.config())).toEqual({
      displays: [
        { id: 'hallway', name: 'Hallway', initial_state: { view: 'week', auto_presence: false }, monitor: MONITOR },
        { id: 'kitchen', name: 'Kitchen', initial_state: null, monitor: null },
      ],
      homeassistant: true,
      photos: true,
      photo_sources: ['shared'],
    })
  })

  it('says what is set up: Home Assistant, the photos block, and the photo sources in PHOTO_SOURCES order, with shared while sharing is on', () => {
    expect(displaySetupStatus(setup().store.config())).toMatchObject({ homeassistant: false, photos: false, photo_sources: ['shared'] })
    expect(displaySetupStatus(setup({ photos: { unsplash: { access_key: 'k' }, local: { path: '/tmp' } } }).store.config()).photo_sources).toEqual(['local', 'unsplash', 'shared'])
    expect(displaySetupStatus(setup({ share: { enabled: false } }).store.config()).photo_sources).toEqual([])
  })

  it('holds no secret', () => {
    expect(JSON.stringify(displaySetupStatus(setup({ ...HA }).store.config()))).not.toContain('secret-token')
  })
})

describe('applyDisplayCreate', () => {
  it('adds a display at the end with just its id and name, so it has the defaults', () => {
    const { save, store, configEvents } = setup()

    save(raw => applyDisplayCreate(raw, { id: 'bedroom', name: 'Bedroom' }))

    expect(store.raw().displays).toHaveLength(3)
    expect(store.raw().displays[2]).toEqual({ id: 'bedroom', name: 'Bedroom' })
    expect(store.config().displays.at(-1)).toMatchObject({ id: 'bedroom', name: 'Bedroom', theme: 'light', week_start: 'monday', schedule: null })
    expect(configEvents).toEqual([{ sections: ['displays'] }])
  })

  it('keeps an initial state and a monitor it is given', () => {
    const { save, store } = setup({ ...HA, ...PHOTOS })

    save(raw => applyDisplayCreate(raw, { id: 'bedroom', name: 'Bedroom', initial_state: { view: 'photo', photo_source: 'shared' }, monitor: MONITOR }))

    expect(store.raw().displays[2]).toEqual({ id: 'bedroom', name: 'Bedroom', initial_state: { view: 'photo', photo_source: 'shared' }, monitor: MONITOR })
  })

  it('copies the preferences of another display, schedule included, and nothing else', () => {
    const { save, store } = setup({ ...HA }, { theme: 'dark', week_start: 'sunday', schedule: 'school', show_locations: false, initial_state: { view: 'week' }, monitor: MONITOR })

    save(raw => applyDisplayCreate(raw, { id: 'bedroom', name: 'Bedroom', copy_preferences_from: 'hallway' }))

    expect(store.raw().displays[2]).toEqual({ id: 'bedroom', name: 'Bedroom', theme: 'dark', week_start: 'sunday', schedule: 'school', show_locations: false })
  })

  it('copies month_style, the older name of styles.month, too', () => {
    const { save, store } = setup({}, { month_style: 'classic' })

    save(raw => applyDisplayCreate(raw, { id: 'bedroom', name: 'Bedroom', copy_preferences_from: 'hallway' }))

    expect(store.config().displays.at(-1)!.styles.month).toBe('classic')
  })

  it('does not share the copied objects with the source', () => {
    const { save, store } = setup({}, { week_hours: { from: 6, to: 22 } })

    save(raw => applyDisplayCreate(raw, { id: 'bedroom', name: 'Bedroom', copy_preferences_from: 'hallway' }))

    expect(store.raw().displays[2]!.week_hours).toEqual({ from: 6, to: 22 })
    expect(store.raw().displays[2]!.week_hours).not.toBe(store.raw().displays[0]!.week_hours)
  })

  it('refuses an id already used, naming the field', () => {
    const { store } = setup()

    expect(refusal(() => applyDisplayCreate(store.raw(), { id: 'kitchen', name: 'Another' })).fields).toEqual({ id: 'is already the id of a display' })
  })

  it('refuses an unknown display to copy from, naming the field', () => {
    const { store } = setup()

    expect(refusal(() => applyDisplayCreate(store.raw(), { id: 'bedroom', name: 'Bedroom', copy_preferences_from: 'ghost' })).fields).toEqual({ copy_preferences_from: 'unknown display "ghost"' })
  })

  it('refuses a bad body by field: id, empty name, a stray key, a custom initial view', () => {
    const { store } = setup()

    const fields = refusal(() => applyDisplayCreate(store.raw(), { id: 'Bad Id', name: ' ', wallpaper: 'x', initial_state: { view: 'custom' } })).fields

    expect(Object.keys(fields).sort()).toEqual(['id', 'initial_state.view', 'name', 'wallpaper'])
    expect(fields.wallpaper).toBe('is not a setting here')
    expect(refusal(() => applyDisplayCreate(store.raw(), { name: 'Bedroom' })).fields).toEqual({ id: 'is required' })
  })

  it('sorts the config\'s own checks into the body\'s fields, and saves nothing', () => {
    const { save, store, configEvents } = setup()
    const create = (body: Record<string, unknown>) => refusal(() => save(raw => applyDisplayCreate(raw, body)))

    expect(create({ id: 'bedroom', name: 'Bedroom', monitor: MONITOR }).fields.monitor).toContain('no "homeassistant" block')
    expect(create({ id: 'bedroom', name: 'Bedroom', initial_state: { view: 'photo' } }).fields['initial_state.view']).toContain('no "photos" block')
    expect(create({ id: 'bedroom', name: 'Bedroom', initial_state: { photo_source: 'immich' } }).fields['initial_state.photo_source']).toContain('is not set up')
    expect(create({ id: 'bedroom', name: 'Bedroom', monitor: { entity_id: 'light.x', wall_source: 'x' } }).fields['monitor.entity_id']).toContain('media_player')
    expect(store.raw().displays).toHaveLength(2)
    expect(configEvents).toEqual([])
  })
})

describe('applyDisplayUpdate', () => {
  it('replaces the name, initial state and monitor, and keeps every other key as written', () => {
    const { save, store, configEvents } = setup({ ...HA, ...PHOTOS }, { theme: 'dark', schedule: 'school', styles: { week: 'classic' }, schedules: [] })

    save(raw => applyDisplayUpdate(raw, 'hallway', { name: 'Front hall', initial_state: { view: 'photo', auto_brightness: false }, monitor: MONITOR }))

    expect(store.raw().displays[0]).toEqual({ id: 'hallway', name: 'Front hall', theme: 'dark', schedule: 'school', styles: { week: 'classic' }, schedules: [], initial_state: { view: 'photo', auto_brightness: false }, monitor: MONITOR })
    expect(store.raw().displays[1]).toEqual({ id: 'kitchen', name: 'Kitchen', theme: 'dark' })
    expect(configEvents).toEqual([{ sections: ['displays'] }])
  })

  it('removes initial_state and monitor when they are null or left out', () => {
    const { save, store } = setup({ ...HA }, { initial_state: { view: 'week' }, monitor: MONITOR })

    save(raw => applyDisplayUpdate(raw, 'hallway', { name: 'Hallway', initial_state: null, monitor: null }))
    expect(store.raw().displays[0]).toEqual({ id: 'hallway', name: 'Hallway' })

    save(raw => applyDisplayUpdate(raw, 'hallway', { name: 'Hallway', initial_state: { view: 'month' }, monitor: MONITOR }))
    save(raw => applyDisplayUpdate(raw, 'hallway', { name: 'Hallway' }))
    expect(store.raw().displays[0]).toEqual({ id: 'hallway', name: 'Hallway' })
  })

  it('writes an empty initial state as not set', () => {
    const { save, store } = setup()

    save(raw => applyDisplayUpdate(raw, 'hallway', { name: 'Hallway', initial_state: {} }))

    expect(store.raw().displays[0]).toEqual({ id: 'hallway', name: 'Hallway' })
  })

  it('fills in the monitor\'s defaults', () => {
    const { save, store } = setup({ ...HA })

    save(raw => applyDisplayUpdate(raw, 'hallway', { name: 'Hallway', monitor: { entity_id: 'media_player.tv', wall_source: 'Pi' } }))

    expect(store.config().displays[0]!.monitor).toEqual({ entity_id: 'media_player.tv', wall_source: 'Pi', power: false, track_input: true })
  })

  it('refuses a monitor without Home Assistant on the monitor field, and an initial photo view without photos on initial_state.view', () => {
    const { save, store } = setup()

    expect(refusal(() => save(raw => applyDisplayUpdate(raw, 'hallway', { name: 'Hallway', monitor: MONITOR }))).fields.monitor).toContain('no "homeassistant" block')
    expect(refusal(() => save(raw => applyDisplayUpdate(raw, 'hallway', { name: 'Hallway', initial_state: { view: 'week_photo' } }))).fields).toEqual({ 'initial_state.view': expect.stringContaining('no "photos" block') })
    expect(store.raw().displays[0]).toEqual({ id: 'hallway', name: 'Hallway' })
  })

  it('refuses a photo source that is not set up, naming the ones that are', () => {
    const { save } = setup({ ...PHOTOS, photos: { interval_seconds: 30, local: { path: '/tmp' } } })

    expect(refusal(() => save(raw => applyDisplayUpdate(raw, 'hallway', { name: 'Hallway', initial_state: { photo_source: 'unsplash' } }))).fields['initial_state.photo_source']).toContain('must be one of local, shared')
    expect(() => save(raw => applyDisplayUpdate(raw, 'hallway', { name: 'Hallway', initial_state: { photo_source: 'local' } }))).not.toThrow()
  })

  it('refuses a missing or empty name, and a field that is not a setting', () => {
    const { store } = setup()

    expect(refusal(() => applyDisplayUpdate(store.raw(), 'hallway', {})).fields).toEqual({ name: 'is required' })
    expect(refusal(() => applyDisplayUpdate(store.raw(), 'hallway', { name: '' })).fields.name).toContain('must not be empty')
    expect(refusal(() => applyDisplayUpdate(store.raw(), 'hallway', { name: 'Hall', id: 'x', theme: 'dark' })).fields).toEqual({ id: 'is not a setting here', theme: 'is not a setting here' })
    expect(refusal(() => applyDisplayUpdate(store.raw(), 'hallway', { name: 'Hall', monitor: { entity_id: 'media_player.x' } })).fields).toEqual({ 'monitor.wall_source': 'is required' })
  })

  it('throws UnknownItemError for an id that is not in the config', () => {
    const { store } = setup()

    expect(() => applyDisplayUpdate(store.raw(), 'ghost', { name: 'Ghost' })).toThrow(UnknownItemError)
    expect(() => applyDisplayUpdate(store.raw(), 'ghost', { name: 'Ghost' })).toThrow('Unknown display "ghost"')
  })
})

describe('whoUsesDisplay', () => {
  const uses = { timers: { entities: [{ entity_id: 'timer.pasta', displays: ['kitchen'] }, { entity_id: 'timer.all' }] }, triggers: [{ id: 'doorbell', displays: ['kitchen', 'hallway'], on: {}, actions: [] }, { id: 'any' }] }

  it('names the timers, triggers and tiles that list the display, in the words the refusal uses', () => {
    expect(whoUsesDisplay({ ...rawConfig(), ...uses }, 'kitchen', ['Front door'])).toEqual([
      'in the displays of the timer timer.pasta',
      'in the displays of the trigger doorbell',
      'in the displays of the tile Front door',
    ])
  })

  it('does not count what is for every display or for another', () => {
    expect(whoUsesDisplay({ ...rawConfig(), ...uses }, 'bedroom', [])).toEqual([])
    expect(whoUsesDisplay(rawConfig(), 'kitchen', [])).toEqual([])
  })
})

describe('applyDisplayRemove', () => {
  it('removes a display and keeps the others in order', () => {
    const { save, store, configEvents } = setup()

    save(raw => applyDisplayRemove(raw, 'kitchen', []))

    expect(store.config().displays.map(display => display.id)).toEqual(['hallway'])
    expect(configEvents).toEqual([{ sections: ['displays'] }])
  })

  it('is refused for the last display', () => {
    const { save } = setup()
    save(raw => applyDisplayRemove(raw, 'kitchen', []))

    expect(refusal(() => save(raw => applyDisplayRemove(raw, 'hallway', []))).problems).toEqual(['Hallway is the last display: there must be at least one'])
  })

  it('is refused while a timer, trigger or tile lists it, saying which', () => {
    const { store } = setup({ ...HA, timers: { entities: [{ entity_id: 'timer.pasta', displays: ['kitchen'] }] }, triggers: [{ id: 'doorbell', displays: ['kitchen'], when: { entity_id: 'binary_sensor.door', to: 'on' }, actions: [{ type: 'set_view', view: 'week' }] }] })

    expect(refusal(() => applyDisplayRemove(store.raw(), 'kitchen', ['Front door'])).problems).toEqual([
      'Kitchen is still in the displays of the timer timer.pasta',
      'Kitchen is still in the displays of the trigger doorbell',
      'Kitchen is still in the displays of the tile Front door',
    ])
    expect(() => applyDisplayRemove(store.raw(), 'hallway', [])).not.toThrow()
  })

  it('throws UnknownItemError for an id that is not in the config', () => {
    const { store } = setup()

    expect(() => applyDisplayRemove(store.raw(), 'ghost', [])).toThrow(UnknownItemError)
  })
})

describe('deleteDisplayState', () => {
  it('deletes the stored state of that display only', () => {
    const { db } = setup()
    const state = defaultDisplayState()
    saveDisplayState(db, 'kitchen', state)
    saveDisplayState(db, 'hallway', state)

    deleteDisplayState(db, 'kitchen')
    deleteDisplayState(db, 'never-had-one')

    expect(loadDisplayState(db, 'kitchen')).toBeUndefined()
    expect(loadDisplayState(db, 'hallway')).toBeDefined()
  })
})

describe('displayBodySchema', () => {
  it('accepts a name alone, and null for the optional parts', () => {
    expect(displayBodySchema.safeParse({ name: 'Hall' }).success).toBe(true)
    expect(displayBodySchema.safeParse({ name: 'Hall', initial_state: null, monitor: null }).success).toBe(true)
  })
})
