import { describe, expect, it } from 'vitest'
import { tileBodySchema } from '../../../shared/tiles'
import type { SavedTile } from '../../../shared/tiles'
import {
  conditionSummary,
  detailReadOf,
  emptyTileDraft,
  newConditionDraft,
  previewShowsNow,
  previewTile,
  readingsOfChecks,
  sameTileDraft,
  tileDraftErrors,
  tileDraftOf,
  tileInputOf,
  tileSummary,
} from '../../../app/utils/tileEditor'

// The tile editor's form (Settings › Tiles, issue 73): what it sends, what is
// wrong with it, the preview card and the list's words.

const NOW = new Date('2026-12-16T09:41:00Z')
const STAMP = '2026-12-01T10:00:00.000Z'
const saved = (changes: Partial<SavedTile> = {}): SavedTile => ({
  ...tileBodySchema.parse({ label: 'Outside', entity_id: 'sensor.outside' }),
  id: 'outside',
  created_at: STAMP,
  updated_at: STAMP,
  ...changes,
})

describe('the form', () => {
  it('sends back a saved tile as it is', () => {
    const tile = saved({
      attribute: 'temperature',
      icon: 'thermometer',
      colour: '#3F7FBF',
      decimals: 0,
      unit: '',
      states: { on: 'Running', off: 'Stopped' },
      text_styles: { label: { size: 's', dimmed: true }, unit: { weight: 'bold' } },
      detail: { entity_id: 'sensor.garden', attribute: 'humidity' },
      underline: { entity_id: 'sensor.solar_power', attribute: 'now', min: -5, max: 4000 },
      conditions: [
        { type: 'state', entity_id: 'binary_sensor.door', is: ['on'], not: ['unavailable'] },
        { type: 'numeric', attribute: 'temperature', above: -5, below: 5.5 },
        { type: 'time', after: '22:00', before: '06:00', weekdays: ['fri', 'sat'] },
      ],
      displays: ['kitchen'],
    })
    const { id: _id, created_at: _created, updated_at: _updated, ...body } = tile

    expect(tileBodySchema.parse(tileInputOf(tileDraftOf(tile)))).toEqual(body)
    expect(sameTileDraft(tileDraftOf(tile), tileDraftOf(tile))).toBe(true)
  })

  it('leaves out what is empty, so it takes its default', () => {
    const draft = { ...emptyTileDraft(), label: ' Outside ', entityId: 'sensor.outside ', decimals: ' ', states: [{ key: 1, from: '', to: '' }] }

    expect(tileInputOf(draft)).toEqual({ label: 'Outside', entity_id: 'sensor.outside', conditions: [], displays: null })
  })

  it('sends a condition\'s own fields only, and the weekdays in order', () => {
    const condition = { ...newConditionDraft('time'), after: '07:00', weekdays: ['sun', 'mon'], is: 'on' }
    const draft = { ...emptyTileDraft(), label: 'A', entityId: 'sensor.a', conditions: [condition] }

    expect(tileInputOf(draft).conditions).toEqual([{ type: 'time', after: '07:00', weekdays: ['mon', 'sun'] }])
  })

  it('keeps a countdown, and leaves out what it does not use', () => {
    const tile = saved({ entity_id: 'sensor.washer_started', countdown: { minutes: 90 } })
    const draft = tileDraftOf(tile)
    expect(tileInputOf(draft).countdown).toEqual({ minutes: 90 })
    expect(tileInputOf({ ...draft, countdownMinutes: '' }).countdown).toEqual({})
    expect(tileInputOf({ ...draft, countdown: false }).countdown).toBeUndefined()

    const leftovers = tileInputOf({ ...draft, decimals: '1', ownUnit: true, unit: 'x', states: [{ key: 1, from: 'on', to: 'Running' }] })
    expect(leftovers).toEqual({ label: 'Outside', entity_id: 'sensor.washer_started', countdown: { minutes: 90 }, conditions: [], displays: null })
    expect(tileDraftErrors({ ...draft, countdownMinutes: '0' })['countdown.minutes']).toBeDefined()
  })

  it('sends an underline only while it is switched on, and says what it needs', () => {
    const draft = { ...tileDraftOf(saved()), underlineMax: '4000' }
    expect(tileInputOf(draft).underline).toBeUndefined()
    expect(tileInputOf({ ...draft, underline: true }).underline).toEqual({ min: 0, max: 4000 })
    expect(tileDraftErrors({ ...draft, underline: true, underlineMax: '' })['underline.max']).toBe('must be a number')
  })

  it('sends only the text styles that differ from the design', () => {
    const draft = tileDraftOf(saved())
    expect(tileInputOf(draft).text_styles).toBeUndefined()
    draft.textStyles.value = { size: 'xl', weight: '', dimmed: false }
    draft.textStyles.detail = { size: 'm', weight: 'regular', dimmed: true }
    expect(tileInputOf(draft).text_styles).toEqual({ value: { size: 'xl' }, detail: { weight: 'regular', dimmed: true } })
    expect(previewTile(draft, {}, NOW).textStyles).toEqual(tileInputOf(draft).text_styles)
  })

  it('finds what is wrong, by field, in the server\'s words', () => {
    const draft = {
      ...emptyTileDraft(),
      entityId: 'outside',
      decimals: '1.5',
      conditions: [{ ...newConditionDraft('numeric'), above: 'warm' }, newConditionDraft('state')],
      states: [{ key: 1, from: 'on', to: 'Running' }, { key: 2, from: 'on', to: 'Again' }],
      allDisplays: false,
    }
    const errors = tileDraftErrors(draft)

    expect(errors.label).toBe('must not be empty')
    expect(errors.entity_id).toContain('must be an entity id')
    expect(errors.decimals).toBeDefined()
    expect(errors['conditions.0.above']).toBeDefined()
    expect(errors['conditions.1']).toContain('must have "is" or "not"')
    expect(errors.states).toBe('lists a state twice')
    expect(errors.displays).toBeDefined()
    expect(tileDraftErrors(tileDraftOf(saved()))).toEqual({})
  })
})

describe('the preview', () => {
  it('draws the tile with the reading and its words', () => {
    const draft = tileDraftOf(saved({ icon: '🧺', colour: '#C67139', states: { on: 'Running' } }))
    const card = previewTile(draft, { 'sensor.outside': { state: 'on', unit: null, attributes: {}, stale: false } }, NOW)

    expect(card).toMatchObject({ label: 'Outside', icon: '🧺', colour: '#C67139', value: { text: 'Running', known: true } })
    expect(previewTile(draft, {}, NOW).value.text).toBe('–')
  })

  it('draws what it can of a form that is not valid yet', () => {
    const card = previewTile({ ...emptyTileDraft(), colour: 'nope', tinted: true }, {}, NOW)
    expect(card).toMatchObject({ label: 'Label', icon: null, colour: null })
  })

  it('draws the second line, and reads the tile\'s own entity for it unless it names another', () => {
    const draft = { ...tileDraftOf(saved()), detailAttribute: 'humidity' }
    const readings = { 'sensor.outside': { state: '12', unit: null, attributes: { humidity: 80 }, stale: false } }
    expect(previewTile(draft, readings, NOW).detail).toEqual({ text: '80', stale: false })
    expect(detailReadOf(draft)).toEqual({ entityId: 'sensor.outside', attribute: 'humidity' })
    expect(detailReadOf({ ...draft, detailEntityId: 'sensor.b', detailAttribute: '' })).toEqual({ entityId: 'sensor.b', attribute: '' })
    expect(detailReadOf(tileDraftOf(saved()))).toBeNull()
  })

  it('fills the underline from its own reading, once its bounds are valid', () => {
    const draft = tileDraftOf(saved({ underline: { entity_id: 'sensor.solar_power', min: 0, max: 4000 } }))
    const check = (entity_id: string, state: string, attributes = {}) => ({ entity_id, name: null, reading: { state, unit: null, attributes, stale: false }, attributes: [] })
    const readings = readingsOfChecks([check('sensor.outside', '12'), check('sensor.solar_power', '1000')])

    expect(previewTile(draft, readings, NOW)).toMatchObject({ value: { text: '12' }, underline: { fill: 0.25, stale: false } })
    expect(previewTile({ ...draft, underlineMax: '' }, readings, NOW).underline).toBeNull()
    // The same entity read twice, each time for another attribute.
    expect(readingsOfChecks([check('sensor.a', '1', { b: 2 }), null, check('sensor.a', '1', { c: 3 })])['sensor.a']!.attributes).toEqual({ b: 2, c: 3 })
  })

  it('counts down, and says when there is nothing to count', () => {
    const draft = tileDraftOf(saved({ entity_id: 'timer.washing', countdown: {} }))
    const check = (state: string, attributes = {}) => ({ entity_id: 'timer.washing', name: null, reading: { state, unit: null, attributes, stale: false }, attributes: [] })
    const running = check('active', { finishes_at: '2026-12-16T10:23:00+00:00' })

    expect(previewTile(draft, readingsOfChecks([running]), NOW).value.text).toBe('42 min')
    expect(previewShowsNow(draft, running, NOW, 'Europe/London')).toEqual({ shows: true, failing: null })
    expect(previewShowsNow(draft, check('idle'), NOW, 'Europe/London')).toEqual({ shows: false, failing: null })
    expect(previewShowsNow(draft, null, NOW, 'Europe/London')).toEqual({ shows: true, failing: null })
  })

  it('says whether the conditions hold now, as far as it can tell', () => {
    const now = new Date('2026-12-16T09:41:00Z')
    const check = { entity_id: 'sensor.outside', name: null, reading: { state: '3', unit: '°C', attributes: {}, stale: false }, attributes: [] }
    const draft = (conditions: SavedTile['conditions']) => tileDraftOf(saved({ conditions }))

    expect(previewShowsNow(draft([{ type: 'numeric', below: 5 }]), check, now, 'Europe/London')).toEqual({ shows: true, failing: null })
    expect(previewShowsNow(draft([{ type: 'numeric', below: 5 }, { type: 'numeric', above: 4 }]), check, now, 'Europe/London')).toEqual({ shows: false, failing: 1 })
    expect(previewShowsNow(draft([{ type: 'time', after: '18:00' }]), null, now, 'Europe/London')).toEqual({ shows: false, failing: 0 })
    // Another entity's condition, and the tile's own before a reading, are taken to hold.
    expect(previewShowsNow(draft([{ type: 'state', entity_id: 'binary_sensor.door', is: ['on'] }, { type: 'numeric', above: 10 }]), null, now, 'Europe/London')).toEqual({ shows: true, failing: null })
    expect(previewShowsNow({ ...emptyTileDraft() }, null, now, 'Europe/London')).toBeNull()
  })
})

describe('the list\'s words', () => {
  it('sums a tile up', () => {
    const names = new Map([['hallway', 'Hallway']])
    expect(tileSummary(saved({ attribute: 'temperature', conditions: [{ type: 'numeric', below: 5 }] }), names)).toEqual(['sensor.outside · temperature', '1 condition', 'Every display'])
    expect(tileSummary(saved({ displays: ['hallway', 'garage'] }), names)).toEqual(['sensor.outside', 'Always shows', 'Hallway, garage'])
    expect(tileSummary(saved({ underline: { entity_id: 'sensor.solar_power', min: 0, max: 1 } }), names)).toEqual(['sensor.outside', 'Underline: sensor.solar_power', 'Always shows', 'Every display'])
    expect(tileSummary(saved({ entity_id: 'timer.washing', countdown: {} }), names)).toEqual(['timer.washing', 'Time left', 'Shows while it runs', 'Every display'])
  })

  it('says each condition in a few words', () => {
    const tile = { entity_id: 'sensor.outside' }
    expect(conditionSummary({ type: 'numeric', below: 5 }, tile)).toBe('Below 5')
    expect(conditionSummary({ type: 'numeric', above: 1, below: 5, attribute: 'temp' }, tile)).toBe('temp above 1 and below 5')
    expect(conditionSummary({ type: 'state', not: ['idle', 'off'] }, tile)).toBe('Is not idle or off')
    expect(conditionSummary({ type: 'state', entity_id: 'binary_sensor.door', is: ['on'] }, tile)).toBe('binary_sensor.door is on')
    expect(conditionSummary({ type: 'time', after: '22:00', before: '06:00' }, tile)).toBe('22:00–06:00')
    expect(conditionSummary({ type: 'time', weekdays: ['sat', 'sun'] }, tile)).toBe('All day on Sat, Sun')
  })
})
