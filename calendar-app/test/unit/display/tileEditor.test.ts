import { describe, expect, it } from 'vitest'
import { tileBodySchema } from '../../../shared/tiles'
import type { SavedTile } from '../../../shared/tiles'
import {
  conditionSummary,
  emptyTileDraft,
  newConditionDraft,
  previewShowsNow,
  previewTile,
  sameTileDraft,
  tileDraftErrors,
  tileDraftOf,
  tileInputOf,
  tileSummary,
} from '../../../app/utils/tileEditor'

// The tile editor's form (Settings › Tiles, issue 73): what it sends, what is
// wrong with it, the preview card and the list's words.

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
      size: 'xl',
      decimals: 0,
      unit: '',
      states: { on: 'Running', off: 'Stopped' },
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

    expect(tileInputOf(draft)).toEqual({ label: 'Outside', entity_id: 'sensor.outside', size: 'm', conditions: [], displays: null })
  })

  it('sends a condition\'s own fields only, and the weekdays in order', () => {
    const condition = { ...newConditionDraft('time'), after: '07:00', weekdays: ['sun', 'mon'], is: 'on' }
    const draft = { ...emptyTileDraft(), label: 'A', entityId: 'sensor.a', conditions: [condition] }

    expect(tileInputOf(draft).conditions).toEqual([{ type: 'time', after: '07:00', weekdays: ['mon', 'sun'] }])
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
  it('draws the tile with the reading, its words and its size', () => {
    const draft = tileDraftOf(saved({ icon: '🧺', colour: '#C67139', size: 'l', states: { on: 'Running' } }))
    const card = previewTile(draft, { state: 'on', unit: null, attributes: {}, stale: false })

    expect(card).toMatchObject({ label: 'Outside', icon: '🧺', colour: '#C67139', scale: 1.25, value: { text: 'Running', known: true } })
    expect(previewTile(draft, null).value.text).toBe('–')
  })

  it('draws what it can of a form that is not valid yet', () => {
    const card = previewTile({ ...emptyTileDraft(), colour: 'nope', tinted: true }, null)
    expect(card).toMatchObject({ label: 'Label', icon: null, colour: null })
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
    expect(tileSummary(saved({ attribute: 'temperature', size: 'xl', conditions: [{ type: 'numeric', below: 5 }] }), names)).toEqual(['sensor.outside · temperature', 'Size XL', '1 condition', 'Every display'])
    expect(tileSummary(saved({ displays: ['hallway', 'garage'] }), names)).toEqual(['sensor.outside', 'Size M', 'Always shows', 'Hallway, garage'])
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
