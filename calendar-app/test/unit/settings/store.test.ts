import { describe, expect, it } from 'vitest'
import type { BusEvents } from '../../../server/events/bus'
import { configSections } from '../../../server/db/schema'
import { createSettingsStore, PreferencesRefusedError, UnknownDisplayError, UnknownPersonError } from '../../../server/settings/store'
import { storeWith } from '../config/storeHelpers'
import { ALARM, PHOTOS, rawConfig } from './helpers'

function setup(raw = rawConfig(PHOTOS)) {
  const context = storeWith(raw)
  const events: BusEvents['settings.updated'][] = []
  context.bus.on('settings.updated', payload => events.push(payload))
  const settings = () => createSettingsStore({ config: context.store, bus: context.bus })
  return { ...context, events, settings, store: settings() }
}

/** The stored row of one section, as written. */
function section(db: ReturnType<typeof setup>['db'], key: string): unknown {
  return db.select().from(configSections).all().find(row => row.key === key)?.value
}

const refused = (run: () => unknown): Record<string, string> => {
  try {
    run()
  } catch (error) {
    if (error instanceof PreferencesRefusedError) return error.fields as Record<string, string>
    throw error
  }
  throw new Error('expected the save to be refused')
}

describe('the settings store', () => {
  it('gives each display\'s values and the shared ones from the config', () => {
    const { store } = setup()

    const status = store.status()
    expect(status.displays.map(entry => [entry.id, entry.name, entry.values.theme])).toEqual([['hallway', 'Hallway', 'light'], ['kitchen', 'Kitchen', 'dark']])
    expect(status.shared.values.photo_interval_seconds).toBe(30)
    expect(status).toMatchObject({ photos_configured: true, alarm_configured: false, mqtt_configured: false })
  })

  it('saves a display\'s preferences into the config, in force at once, and says which display changed', () => {
    const { store, events, configEvents, db } = setup()

    const status = store.updateDisplay('hallway', { set: { theme: 'dark', month_return_minutes: 5 } })

    expect(status.displays[0]!.values).toMatchObject({ theme: 'dark', month_return_minutes: 5 })
    expect(store.config().displays[0]).toMatchObject({ theme: 'dark', month_return_minutes: 5 })
    expect(store.config().displays[1]!.theme).toBe('dark')
    expect(section(db, 'displays')).toEqual([{ id: 'hallway', name: 'Hallway', theme: 'dark', month_return_minutes: 5 }, { id: 'kitchen', name: 'Kitchen', theme: 'dark' }])
    expect(events).toEqual([{ displayIds: ['hallway'], shared: false }])
    expect(configEvents).toEqual([{ sections: ['displays'] }])
  })

  it('saves orientation and refuses one that is not a choice', () => {
    const { store, events } = setup()

    expect(store.updateDisplay('hallway', { set: { orientation: 'portrait' } }).displays[0]!.values.orientation).toBe('portrait')
    expect(refused(() => store.updateDisplay('hallway', { set: { orientation: 'sideways' } }))).toEqual({ orientation: expect.any(String) })
    expect(events).toHaveLength(1)
  })

  it('refuses reset, which went with the config moving into the database', () => {
    const { store } = setup()

    expect(refused(() => store.updateDisplay('hallway', { set: {}, reset: ['theme'] }))).toEqual({ reset: expect.stringContaining('"set"') })
  })

  it('saves the shared preferences, a null leaving the setting out of the config', () => {
    const { store, events, db } = setup(rawConfig({ ...PHOTOS, policies: { auto_presence: { quiet_hours: { from: '22:00', to: '06:00' } } } }))

    const status = store.updateShared({ set: { photo_interval_seconds: 20, quiet_hours: null, night_action: 'night_view', night_below_lux: 4 } })

    expect(status.shared.values).toMatchObject({ photo_interval_seconds: 20, quiet_hours: null, night_action: 'night_view', night_below_lux: 4 })
    expect(store.config().photos!.interval_seconds).toBe(20)
    expect(store.config().policies.auto_presence.quiet_hours).toBeUndefined()
    expect(section(db, 'policies')).toEqual({ auto_presence: {}, auto_brightness: { night_action: 'night_view', night_below_lux: 4 } })
    expect(events).toEqual([{ displayIds: [], shared: true }])
  })

  it('keeps what it saved when the stores are opened again on the same database', () => {
    const { store, open, bus } = setup()
    store.updateDisplay('kitchen', { set: { week_start: 'sunday', week_hours: { from: 8, to: 20 }, day_parts: { afternoon: 11, evening: 18 }, weather_on_dates: { month: true, week: false, week_parts: true, agenda: true } } })
    store.updateShared({ set: { min_step: 12, quiet_hours: { from: '21:00', to: '07:00' } } })

    const again = createSettingsStore({ config: open(), bus })

    expect(again.status()).toEqual(store.status())
    expect(again.config().displays[1]).toMatchObject({ week_start: 'sunday', week_hours: { from: 8, to: 20 }, day_parts: { afternoon: 11, evening: 18 }, weather_on_dates: { month: true, week: false, week_parts: true, agenda: true } })
    expect(again.config().policies.auto_brightness.min_step).toBe(12)
  })

  it('does not emit or write when the values saved are the ones in force', () => {
    const { store, events, configEvents } = setup(rawConfig(PHOTOS, { theme: 'light' }))

    store.updateDisplay('hallway', { set: { theme: 'light' } })
    store.updateShared({ set: {} })
    store.updateShared({ set: { photo_interval_seconds: 30 } })

    expect(events).toEqual([])
    expect(configEvents).toEqual([])
  })

  it('writes a value that equals the default into the config, so it stays when the default would not', () => {
    const { store, events, db } = setup()

    store.updateDisplay('hallway', { set: { theme: 'light' } })

    // Nothing in force changed, but the display now says light rather than leaving it to the default.
    expect(events).toEqual([])
    expect((section(db, 'displays') as Record<string, unknown>[])[0]).toMatchObject({ theme: 'light' })
  })

  it('emits once for a save that changes several keys', () => {
    const { store, events } = setup()

    store.updateDisplay('hallway', { set: { theme: 'dark', burn_in: false, week_start: 'sunday' } })
    store.updateShared({ set: { min_step: 9, smoothing_seconds: 5 } })

    expect(events).toEqual([{ displayIds: ['hallway'], shared: false }, { displayIds: [], shared: true }])
  })

  it('does not emit when a save is refused, and saves nothing', () => {
    const { store, events, configEvents, db } = setup()
    const before = section(db, 'displays')

    const fields = refused(() => store.updateDisplay('hallway', { set: { theme: 'dark', month_return_minutes: 0 } }))

    expect(Object.keys(fields)).toEqual(['month_return_minutes'])
    expect(events).toEqual([])
    expect(configEvents).toEqual([])
    expect(section(db, 'displays')).toEqual(before)
    expect(store.config().displays[0]!.theme).toBe('light')
  })

  it('refuses a cross-field problem under the key the page shows it on', () => {
    const { store } = setup()

    expect(refused(() => store.updateShared({ set: { night_action: 'screen_off' } }))).toEqual({ night_below_lux: expect.stringContaining('night_action is screen_off') })
    expect(refused(() => store.updateDisplay('hallway', { set: { night_text: 'next_alarm' } }))).toEqual({ night_text: expect.stringContaining('alarm') })
  })

  it('refuses a change that breaks a rule against what the config already says', () => {
    const { store } = setup(rawConfig({ ...PHOTOS, policies: { auto_brightness: { night_action: 'night_view', night_below_lux: 5 } } }))

    expect(refused(() => store.updateShared({ set: { night_below_lux: null } }))).toHaveProperty('night_below_lux')
    expect(store.updateShared({ set: { night_action: 'none', night_below_lux: null } }).shared.values).toMatchObject({ night_action: 'none', night_below_lux: null })
  })

  it('refuses the photo interval without a photos block, and next_alarm with no alarm, but takes it with one', () => {
    const without = setup(rawConfig())
    expect(refused(() => without.store.updateShared({ set: { photo_interval_seconds: 10 } }))).toEqual({ photo_interval_seconds: expect.any(String) })
    expect(without.store.status()).toMatchObject({ photos_configured: false })
    expect(without.store.status().shared.values.photo_interval_seconds).toBe(60)

    const withAlarm = setup(rawConfig({ ...ALARM, ...PHOTOS }))
    expect(withAlarm.store.updateDisplay('hallway', { set: { night_text: 'next_alarm' } }).displays[0]!.values.night_text).toBe('next_alarm')
    expect(withAlarm.store.status().alarm_configured).toBe(true)
  })

  it('reports a problem only the whole config finds against the body as a whole', () => {
    // A schedule id the library doesn't have is the schedules' business, but the config checks its form.
    const { store } = setup()

    expect(refused(() => store.updateDisplay('hallway', { set: { schedule: 'Not An Id' } }))).toEqual({ schedule: expect.any(String) })
  })

  it('throws UnknownDisplayError for a display that is not in the config', () => {
    const { store } = setup()

    expect(() => store.updateDisplay('garage', { set: { theme: 'dark' } })).toThrow(UnknownDisplayError)
  })

  it('saves styles over the config\'s older month_style, and an empty styles clears every per-view choice', () => {
    const { store, events, db } = setup(rawConfig(PHOTOS, { month_style: 'classic' }))
    expect(store.status().displays[0]!.values.styles).toEqual({ month: 'classic' })

    store.updateDisplay('hallway', { set: { style: 'classic', styles: { week: 'soft' } } })

    expect(store.config().displays[0]).toMatchObject({ style: 'classic', styles: { week: 'soft' } })
    expect((section(db, 'displays') as Record<string, unknown>[])[0]).not.toHaveProperty('month_style')
    expect(events.at(-1)).toEqual({ displayIds: ['hallway'], shared: false })

    store.updateDisplay('hallway', { set: { styles: {} } })

    expect(store.status().displays[0]!.values.styles).toEqual({})
  })
})

describe('a person\'s colour and initial in the settings store', () => {
  const twoPeople = () => rawConfig({ ...PHOTOS, people: [{ id: 'mum', name: 'Mum', colour: '#C67139' }, { id: 'theo', name: 'Theo', colour: '#5F94C4', initial: 'T', aliases: ['Teddy'] }] })

  function people() {
    const context = setup(twoPeople())
    const peopleEvents: BusEvents['people.updated'][] = []
    context.bus.on('people.updated', payload => peopleEvents.push(payload))
    return { ...context, peopleEvents }
  }

  it('gives each person as the config has them', () => {
    const { store } = people()

    expect(store.peopleStatus()).toEqual({ people: [
      { id: 'mum', name: 'Mum', values: { colour: '#C67139', initial: 'M' } },
      { id: 'theo', name: 'Theo', values: { colour: '#5F94C4', initial: 'T' } },
    ] })
  })

  it('saves a colour into the config, changing nothing else about them, and says so on the bus', () => {
    const { store, peopleEvents, events, configEvents } = people()
    const before = store.config()

    const status = store.updatePerson('theo', { set: { colour: '#4F9D96' } })

    expect(status.people[1]).toEqual({ id: 'theo', name: 'Theo', values: { colour: '#4F9D96', initial: 'T' } })
    expect(store.config().people[1]).toEqual({ ...before.people[1], colour: '#4F9D96' })
    expect(store.config().people[0]).toEqual(before.people[0])
    expect(store.config().displays).toEqual(before.displays)
    expect(peopleEvents).toEqual([{ personIds: ['theo'] }])
    expect(configEvents).toEqual([{ sections: ['people'] }])
    expect(events).toEqual([])
  })

  it('keeps it when the stores are opened again on the same database', () => {
    const { store, open, bus } = people()
    store.updatePerson('mum', { set: { colour: '#9A7BC4', initial: 'S' } })

    expect(createSettingsStore({ config: open(), bus }).config().people[0]).toMatchObject({ colour: '#9A7BC4', initial: 'S' })
  })

  it('refuses a colour or initial the config would refuse, and saves nothing', () => {
    const { store, peopleEvents, configEvents } = people()

    expect(refused(() => store.updatePerson('mum', { set: { colour: 'teal', initial: 'MM' } }))).toEqual({ colour: expect.stringContaining('#C67139'), initial: 'must be a single character' })
    expect(refused(() => store.updatePerson('mum', { set: { name: 'Sarah' } }))).toEqual({ name: 'is not a preference that can be changed here' })
    expect(peopleEvents).toEqual([])
    expect(configEvents).toEqual([])
  })

  it('does not emit when the colour saved is the one in force', () => {
    const { store, peopleEvents } = people()

    store.updatePerson('mum', { set: { colour: '#C67139' } })

    expect(peopleEvents).toEqual([])
  })

  it('throws UnknownPersonError for someone who is not in the config', () => {
    const { store } = people()

    expect(() => store.updatePerson('nan', { set: { colour: '#C67139' } })).toThrow(UnknownPersonError)
  })
})
