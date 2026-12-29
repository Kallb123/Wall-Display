import { describe, expect, it } from 'vitest'
import { applyCalendarCreate, applyCalendarRemove, applyCalendarUpdate, calendarSettings } from '../../../server/settings/calendars'
import { SettingsRefusedError, UnknownItemError } from '../../../server/settings/refusal'
import type { SettingsChange } from '../../../server/settings/refusal'
import { saveChange } from '../../../server/settings/save'
import { storeWith } from '../config/storeHelpers'
import { rawConfig } from './helpers'

// Calendars: reading them without a secret, and the writes against the
// config's own checks. The ICS address is the thing to watch: write-only, kept
// as a reference to a saved secret.

const ADDRESS = 'https://calendar.google.com/calendar/ical/secret-token-123/basic.ics'
const OTHER = 'https://example.org/secret-token-456/other.ics'

const config = () => rawConfig({
  people: [{ id: 'mum', name: 'Mum', colour: '#C67139' }, { id: 'theo', name: 'Theo', colour: '#5F94C4' }],
  groups: [{ id: 'kids', name: 'Kids', people: ['theo'] }],
  calendars: [
    { id: 'family', name: 'Family', person: 'mum', icon: '🏠', rules: [{ match: 'swim', people: ['theo'], days: 'weekends' }, { match: 'ballet', icon: '🩰' }], source: { type: 'ics', url: { $secret: 'family_ics_url' } } },
    { id: 'bins', person: 'mum', detect_people: 'anywhere', detect_in: ['title'], strip_names: true, source: { type: 'ics', url: 'file:./bins.ics', poll_seconds: 600 } },
  ],
}, {})

function setup(raw = config(), secrets: Record<string, string> = { family_ics_url: ADDRESS }) {
  const context = storeWith(raw, secrets)
  const save = (build: (raw: ReturnType<typeof context.store.raw>) => SettingsChange) => saveChange(context.store, build)
  const status = (env: Record<string, string | undefined> = {}) => calendarSettings(context.store.config(), context.store.raw(), env)
  return { ...context, save, status }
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

const body = (extra: Record<string, unknown> = {}) => ({ name: 'Work', person: 'mum', source: { type: 'ics', url: OTHER }, ...extra })

describe('calendarSettings', () => {
  it('gives each calendar with the defaults filled in, and the address only as its state and host', () => {
    const { status } = setup()

    const { calendars, homeassistant } = status()

    expect(homeassistant).toBe(false)
    expect(calendars[0]).toEqual({
      id: 'family',
      name: 'Family',
      person: 'mum',
      icon: '🏠',
      detect_people: true,
      detect_in: ['title', 'description'],
      strip_names: false,
      rules: [{ match: 'swim', people: ['theo'], days: ['sat', 'sun'] }, { match: 'ballet', icon: '🩰' }],
      source: { type: 'ics', url: 'saved', host: 'calendar.google.com', poll_seconds: 120 },
    })
    expect(calendars[1]).toEqual({
      id: 'bins',
      person: 'mum',
      detect_people: 'anywhere',
      detect_in: ['title'],
      strip_names: true,
      rules: [],
      source: { type: 'ics', url: 'saved', host: null, poll_seconds: 600 },
    })
    expect(JSON.stringify(calendars)).not.toContain('secret-token')
    expect(JSON.stringify(calendars)).not.toContain('file:')
  })

  it('says an address set in the environment is, and shows a Home Assistant calendar by its entity', () => {
    const { status } = setup(rawConfig({
      homeassistant: { url: 'http://ha.local:8123', token: 'abc-token' },
      calendars: [{ id: 'a', person: 'mum', source: { type: 'ics', url: { $secret: 'a_url' } } }, { id: 'b', person: 'mum', source: { type: 'homeassistant', entity_id: 'calendar.bins' } }],
    }), { a_url: ADDRESS })

    const { calendars, homeassistant } = status({ WALLCAL_SECRET_A_URL: OTHER })

    expect(homeassistant).toBe(true)
    expect(calendars[0]!.source).toMatchObject({ type: 'ics', url: 'environment', host: 'calendar.google.com' })
    expect(calendars[1]!.source).toEqual({ type: 'homeassistant', entity_id: 'calendar.bins', poll_seconds: 300 })
  })
})

describe('applyCalendarCreate', () => {
  it('adds a calendar at the end, with the address saved as a secret named after it', () => {
    const { save, store, status, configEvents } = setup()

    save(raw => applyCalendarCreate(raw, body({ id: 'work', icon: '💼', rules: [{ match: 'standup', people: ['theo'] }] })))

    expect(store.config().calendars.at(-1)).toMatchObject({ id: 'work', name: 'Work', person: 'mum', icon: '💼', detect_people: true, source: { type: 'ics', url: OTHER, poll_seconds: 120 } })
    expect(store.raw().calendars).toHaveLength(3)
    expect((store.raw().calendars as { source: unknown }[])[2]!.source).toEqual({ type: 'ics', url: { $secret: 'calendar_work_url' } })
    expect(store.secretNames()).toContain('calendar_work_url')
    expect(status().calendars.at(-1)!.source).toEqual({ type: 'ics', url: 'saved', host: 'example.org', poll_seconds: 120 })
    expect(JSON.stringify(status())).not.toContain('secret-token')
    expect(configEvents).toEqual([{ sections: ['calendars'] }])
  })

  it('keeps a background for its events, a colour or transparent, and refuses anything else', () => {
    const { save, store, status } = setup()

    save(raw => applyCalendarCreate(raw, body({ id: 'work', colour: 'transparent' })))
    expect(store.config().calendars.at(-1)!.colour).toBe('transparent')
    expect(status().calendars.at(-1)!.colour).toBe('transparent')
    save(raw => applyCalendarUpdate(raw, 'work', { ...body({ colour: '#6BA368' }), source: { type: 'ics' } }))
    expect(status().calendars.at(-1)!.colour).toBe('#6BA368')
    expect(refusal(() => save(raw => applyCalendarUpdate(raw, 'work', body({ colour: 'green' })))).fields.colour).toContain('transparent')
  })

  it('keeps a casing for its titles and its rules\', and refuses anything else', () => {
    const { save, store, status } = setup()

    save(raw => applyCalendarCreate(raw, body({ id: 'work', casing: 'uppercase', rules: [{ match: 'gym', casing: 'title' }] })))
    expect(store.config().calendars.at(-1)).toMatchObject({ casing: 'uppercase', rules: [{ match: 'gym', casing: 'title' }] })
    expect(status().calendars.at(-1)).toMatchObject({ casing: 'uppercase', rules: [{ match: 'gym', casing: 'title' }] })
    expect(refusal(() => save(raw => applyCalendarUpdate(raw, 'work', body({ casing: 'shouting' })))).fields.casing).toContain('lowercase, uppercase, title')
  })

  it('makes the secret name unique, and takes hyphens out of it', () => {
    const { save, store } = setup(config(), { family_ics_url: ADDRESS, calendar_dad_work_url: 'x' })

    save(raw => applyCalendarCreate(raw, body({ id: 'dad-work', source: { type: 'ics', url: OTHER } })))

    expect((store.raw().calendars as { source: { url: unknown } }[])[2]!.source.url).toEqual({ $secret: 'calendar_dad_work_url' })
  })

  it('writes a rule with only an icon with no people, and a Home Assistant source when Home Assistant is set up', () => {
    const { save, store } = setup(rawConfig({ homeassistant: { url: 'http://ha.local:8123', token: 'abc-token' } }))

    save(raw => applyCalendarCreate(raw, { id: 'bins', person: 'mum', rules: [{ match: 'recycling', icon: '♻️' }], source: { type: 'homeassistant', entity_id: 'calendar.bins', poll_seconds: 60 } }))

    expect(store.raw().calendars).toEqual([{ id: 'bins', person: 'mum', rules: [{ match: 'recycling', icon: '♻️' }], source: { type: 'homeassistant', entity_id: 'calendar.bins', poll_seconds: 60 } }])
  })

  it('refuses a body that is wrong, naming each field by its path in the body', () => {
    const { save, configEvents } = setup()

    expect(refusal(() => save(raw => applyCalendarCreate(raw, {
      id: 'Work!',
      name: '',
      person: 'mum',
      icon: 'x',
      detect_people: 'sometimes',
      detect_in: [],
      rules: [{ match: 'ok', people: ['mum'] }, { match: '(' }, { match: 'x', people: ['mum'], from: '09:00' }, { people: ['mum'] }, { match: 'x', icon: '🏠', days: ['funday'] }],
      source: { type: 'ics', url: OTHER, poll_seconds: 5 },
      tint: 'red',
    })))).toEqual({
      fields: {
        id: expect.stringContaining('lowercase letters'),
        name: 'must not be empty',
        icon: expect.stringContaining('single emoji'),
        detect_people: 'must be true, false or "anywhere"',
        detect_in: expect.stringContaining('"title", "description" or both'),
        'rules[1]': 'must set people, an icon, a casing, or a mix of them',
        'rules[1].match': expect.stringContaining('invalid regular expression'),
        'rules[2].to': 'is missing: a rule with from needs to as well',
        'rules[3]': expect.stringContaining('must set match'),
        'rules[4].days': expect.any(String),
        'source.poll_seconds': expect.any(String),
        tint: 'is not a setting here',
      },
      problems: [],
    })
    expect(configEvents).toEqual([])
  })

  it('needs a source, of a type it knows, with its own keys', () => {
    const { save } = setup()

    expect(refusal(() => save(raw => applyCalendarCreate(raw, { id: 'a', person: 'mum' }))).fields).toEqual({ source: 'type must be "ics" or "homeassistant"' })
    expect(refusal(() => save(raw => applyCalendarCreate(raw, { id: 'a', person: 'mum', source: { type: 'caldav' } }))).fields).toEqual({ 'source.type': 'type must be "ics" or "homeassistant"' })
    expect(refusal(() => save(raw => applyCalendarCreate(raw, { id: 'a', person: 'mum', source: { type: 'homeassistant', url: OTHER } }))).fields).toEqual({ 'source.entity_id': 'is required', 'source.url': 'is not a setting here' })
    expect(refusal(() => save(raw => applyCalendarCreate(raw, { id: 'a', person: 'mum', source: { type: 'homeassistant', entity_id: 'sensor.x' } }))).fields).toEqual({ 'source.entity_id': expect.stringContaining('calendar entity id') })
  })

  it('needs an address for a new ICS calendar, and checks its form with the config, against source.url', () => {
    const { save } = setup()

    expect(refusal(() => save(raw => applyCalendarCreate(raw, { id: 'a', person: 'mum', source: { type: 'ics' } }))).fields).toEqual({ 'source.url': 'is needed, as none is saved yet' })
    const bad = refusal(() => save(raw => applyCalendarCreate(raw, { id: 'a', person: 'mum', source: { type: 'ics', url: 'ftp://secret-token-789.example.com/x.ics' } })))
    expect(bad.fields['source.url']).toContain('must be an http:// or https:// URL')
    expect(JSON.stringify(bad)).not.toContain('secret-token-789')
  })

  it('refuses a used id, an unknown person or group in the body, and a Home Assistant source with no Home Assistant, by field', () => {
    const { save } = setup()

    expect(refusal(() => save(raw => applyCalendarCreate(raw, body({ id: 'family' })))).fields).toEqual({ id: 'is already the id of the Family calendar' })
    expect(refusal(() => save(raw => applyCalendarCreate(raw, body({ id: 'work', person: 'ghost', rules: [{ match: 'a', people: ['theo', 'kids', 'phantom'] }] })))).fields).toEqual({
      person: expect.stringContaining('unknown person "ghost"'),
      'rules[0].people[2]': expect.stringContaining('unknown person "phantom"'),
    })
    expect(refusal(() => save(raw => applyCalendarCreate(raw, { id: 'garbage', person: 'mum', source: { type: 'homeassistant', entity_id: 'calendar.bins' } }))).fields).toEqual({ 'source.type': expect.stringContaining('no "homeassistant" block') })
  })
})

describe('applyCalendarUpdate', () => {
  it('replaces the calendar, keeping its id and place, and an address left out keeps the saved one and its secret name', () => {
    const { save, store } = setup()

    save(raw => applyCalendarUpdate(raw, 'family', { name: 'The family', person: 'theo', source: { type: 'ics', poll_seconds: 300 } }))

    expect(store.config().calendars[0]).toMatchObject({ id: 'family', name: 'The family', person: 'theo', rules: [], source: { type: 'ics', url: ADDRESS, poll_seconds: 300 } })
    expect(store.config().calendars[0]!.icon).toBeUndefined()
    expect((store.raw().calendars as { source: unknown }[])[0]!.source).toEqual({ type: 'ics', url: { $secret: 'family_ics_url' }, poll_seconds: 300 })
    expect(store.config().calendars).toHaveLength(2)
  })

  it('saves a new address under the name the calendar already refers to, and says the calendars section changed', () => {
    const { save, store, configEvents } = setup()

    save(raw => applyCalendarUpdate(raw, 'family', { person: 'mum', source: { type: 'ics', url: OTHER } }))

    expect(store.config().calendars[0]!.source).toMatchObject({ url: OTHER })
    expect(store.secretNames()).toEqual(['calendar_bins_url', 'family_ics_url'])
    expect(configEvents).toEqual([{ sections: ['calendars'] }])
  })

  it('gives a calendar that shares its secret with another one of its own', () => {
    const shared = rawConfig({ calendars: [{ id: 'a', person: 'mum', source: { type: 'ics', url: { $secret: 'one' } } }, { id: 'b', person: 'mum', source: { type: 'ics', url: { $secret: 'one' } } }] })
    const { save, store } = setup(shared, { one: ADDRESS })

    save(raw => applyCalendarUpdate(raw, 'b', { person: 'mum', source: { type: 'ics', url: OTHER } }))

    expect(store.config().calendars.map(calendar => (calendar.source as { url: string }).url)).toEqual([ADDRESS, OTHER])
    expect(store.secretNames()).toEqual(['calendar_b_url', 'one'])
  })

  it('moves a calendar to Home Assistant and forgets its address, and needs an address when it moves back', () => {
    const { save, store } = setup(rawConfig({ homeassistant: { url: 'http://ha.local:8123', token: 'abc-token' }, calendars: [{ id: 'a', person: 'mum', source: { type: 'ics', url: ADDRESS } }] }), {})

    save(raw => applyCalendarUpdate(raw, 'a', { person: 'mum', source: { type: 'homeassistant', entity_id: 'calendar.a' } }))
    expect(store.secretNames()).toEqual(['homeassistant_token'])

    expect(refusal(() => save(raw => applyCalendarUpdate(raw, 'a', { person: 'mum', source: { type: 'ics' } }))).fields).toEqual({ 'source.url': 'is needed, as none is saved yet' })
  })

  it('refuses by the body\'s paths, and says nothing of an unknown calendar but 404', () => {
    const { save, configEvents } = setup()

    expect(refusal(() => save(raw => applyCalendarUpdate(raw, 'bins', { person: 'ghost', rules: [{ match: 'a', people: ['nobody'] }], source: { type: 'ics' } }))).fields).toEqual({
      person: expect.stringContaining('unknown person "ghost"'),
      'rules[0].people[0]': expect.stringContaining('unknown person "nobody"'),
    })
    expect(() => applyCalendarUpdate(setup().store.raw(), 'nope', body())).toThrow(UnknownItemError)
    expect(configEvents).toEqual([])
  })

  it('does not take an id in the body: it is never changed', () => {
    const { save } = setup()

    expect(refusal(() => save(raw => applyCalendarUpdate(raw, 'family', { id: 'other', person: 'mum', source: { type: 'ics' } }))).fields).toEqual({ id: 'is not a setting here' })
  })
})

describe('applyCalendarRemove', () => {
  it('removes the calendar and forgets its address', () => {
    const { save, store, configEvents } = setup()

    save(raw => applyCalendarRemove(raw, 'family'))

    expect(store.config().calendars.map(calendar => calendar.id)).toEqual(['bins'])
    expect(store.secretNames()).toEqual(['calendar_bins_url'])
    expect(configEvents).toEqual([{ sections: ['calendars'] }])
    expect(() => applyCalendarRemove(store.raw(), 'family')).toThrow(UnknownItemError)
  })
})
