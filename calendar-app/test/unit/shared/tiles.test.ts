import { describe, expect, it } from 'vitest'
import {
  NO_VALUE, TILE_ICONS, conditionHolds, formatNumber, formatTimeLeft, isTileIcon, readingOf, tileAttributes, tileConditionSchema, tileDetail, tileEntities, tileSchema, tileUnderline, tileValue, tileValueAt, tileVisible,
  timeConditionHolds, wallTilesSchema,
} from '../../../shared/tiles'
import type { EntityReading, TileInput, WallTiles } from '../../../shared/tiles'

// Home Assistant entity tiles (issue 73): the schema, the conditions and how a value reads.

const ZONE = 'Europe/London'

/** A tile with its defaults filled in. */
const tile = (input: Partial<TileInput> = {}) => tileSchema.parse({ id: 'outside', label: 'Outside', entity_id: 'sensor.outside', ...input })

const reading = (state: string, extra: Partial<EntityReading> = {}): EntityReading => ({ state, unit: null, attributes: {}, stale: false, ...extra })

/** The first problem the schema finds, as `path: message`. */
function problem(value: unknown): string | undefined {
  const result = tileSchema.safeParse({ id: 'outside', label: 'Outside', entity_id: 'sensor.outside', ...(value as object) })
  if (result.success) return undefined
  const issue = result.error.issues[0]!
  return `${issue.path.join('.')}: ${issue.message}`
}

/** 2026-12-15 is a Tuesday; London is on GMT then, so wall time is UTC. */
const at = (time: string, day = '2026-12-15') => new Date(`${day}T${time}:00Z`)

describe('tileSchema', () => {
  it('fills in an empty list of conditions', () => {
    expect(tile()).toEqual({ id: 'outside', label: 'Outside', entity_id: 'sensor.outside', conditions: [] })
  })

  it('takes everything a tile can have', () => {
    const full = tile({
      attribute: 'temperature',
      icon: 'thermometer',
      colour: '#6F9CCB',
      decimals: 1,
      unit: '°C',
      states: { on: 'Running' },
      conditions: [{ type: 'numeric', below: 1 }, { type: 'time', after: '16:00', before: '23:00', weekdays: ['mon', 'fri'] }],
    })
    expect(full.colour).toBe('#6F9CCB')
    expect(full.conditions).toHaveLength(2)
  })

  it('takes an emoji or a named icon, and nothing else', () => {
    expect(problem({ icon: '🗑️' })).toBeUndefined()
    expect(problem({ icon: 'washing-machine' })).toBeUndefined()
    expect(problem({ icon: 'mdi:trash-can' })).toMatch(/^icon: must be a single emoji or one of battery, bell/)
    expect(problem({ icon: '🗑️🗑️' })).toMatch(/^icon: must be a single emoji/)
    expect(isTileIcon('trash')).toBe(true)
    expect(isTileIcon('🗑️')).toBe(false)
    expect(new Set(TILE_ICONS).size).toBe(TILE_ICONS.length)
  })

  it('checks the colour, the decimals and the label, and leaves the size to the layout', () => {
    expect(problem({ colour: 'blue' })).toBe('colour: must be a colour like "#C67139"')
    expect(problem({ size: 'm' })).toMatch(/size/)
    expect(problem({ decimals: 5 })).toMatch(/^decimals:/)
    expect(problem({ label: '   ' })).toBe('label: must not be empty')
    expect(problem({ entity_id: 'outside' })).toBe('entity_id: must be an entity id like "sensor.outside_temperature"')
  })

  it('refuses a field it does not know', () => {
    expect(problem({ hide_when: ['off'] })).toMatch(/hide_when/)
  })

  it('wants something to check in each condition', () => {
    expect(problem({ conditions: [{ type: 'state' }] })).toBe('conditions.0: must have "is" or "not" (or both): the states to show on, or to hide on')
    expect(problem({ conditions: [{ type: 'numeric' }] })).toBe('conditions.0: must have "above" or "below" (or both)')
    expect(problem({ conditions: [{ type: 'time' }] })).toBe('conditions.0: must have "after", "before" or "weekdays"')
    expect(problem({ conditions: [{ type: 'numeric', above: 5, below: 1 }] })).toBe('conditions.0.above: "above" must be less than "below"')
    expect(problem({ conditions: [{ type: 'time', after: '10:00', before: '10:00' }] })).toBe('conditions.0.before: "after" and "before" must differ')
    expect(problem({ conditions: [{ type: 'time', after: '25:00' }] })).toBe('conditions.0.after: must be a 24-hour time like "22:30"')
    expect(problem({ conditions: [{ type: 'time', weekdays: ['monday'] }] })).toMatch(/^conditions\.0\.weekdays\.0: must be one of mon, tue/)
    expect(problem({ conditions: [{ type: 'sun' }] })).toBe('conditions.0.type: type must be "state", "numeric" or "time"')
  })

  it('takes a bare number or true/false in a state list as its text', () => {
    expect(tileConditionSchema.parse({ type: 'state', is: [0, true, 'on'] })).toEqual({ type: 'state', is: ['0', 'true', 'on'] })
  })

  it('allows at most eight conditions', () => {
    const conditions = Array.from({ length: 9 }, () => ({ type: 'numeric', above: 1 }))
    expect(problem({ conditions })).toBe('conditions: must have at most 8 conditions')
  })
})

describe('the entities and attributes the tiles read', () => {
  it('lists a tile\'s own entity, then those its conditions name, once each', () => {
    const t = tile({ conditions: [{ type: 'state', entity_id: 'binary_sensor.door', is: ['on'] }, { type: 'numeric', above: 1 }, { type: 'state', entity_id: 'binary_sensor.door', not: ['off'] }, { type: 'time', after: '10:00' }] })
    expect(tileEntities(t)).toEqual(['sensor.outside', 'binary_sensor.door'])
  })

  it('collects the attributes each entity is read for', () => {
    const wanted = tileAttributes([
      tile({ entity_id: 'media_player.kitchen', attribute: 'media_title', conditions: [{ type: 'state', is: ['playing'] }, { type: 'numeric', attribute: 'volume_level', above: 0 }] }),
      tile({ id: 'door', conditions: [{ type: 'state', entity_id: 'binary_sensor.door', attribute: 'device_class', is: ['door'] }] }),
    ])
    expect([...wanted.entries()].map(([id, set]) => [id, [...set]])).toEqual([
      ['media_player.kitchen', ['media_title', 'volume_level']],
      ['sensor.outside', []],
      ['binary_sensor.door', ['device_class']],
    ])
  })
})

describe('readingOf', () => {
  it('keeps the state, the unit and only the attributes asked for', () => {
    const raw = { entity_id: 'media_player.kitchen', state: 'playing', attributes: { media_title: 'Song', entity_picture: '/api/x?token=secret', unit_of_measurement: 'dB', volume_level: 0.4, list: [1] } }
    expect(readingOf(raw, new Set(['media_title', 'volume_level', 'list', 'missing']))).toEqual({ state: 'playing', unit: 'dB', attributes: { media_title: 'Song', volume_level: 0.4 }, stale: false })
  })

  it('has no unit for an empty one, and no reading for something that is not a state', () => {
    expect(readingOf({ state: '3', attributes: { unit_of_measurement: '' } }, new Set())?.unit).toBeNull()
    expect(readingOf({ state: '3' }, new Set())).toEqual({ state: '3', unit: null, attributes: {}, stale: false })
    expect(readingOf(null, new Set())).toBeNull()
    expect(readingOf({ attributes: {} }, new Set())).toBeNull()
  })
})

describe('timeConditionHolds', () => {
  it('holds from after up to before, not at before', () => {
    const range = { after: '07:00', before: '09:00' }
    expect(timeConditionHolds(range, at('06:59'), ZONE)).toBe(false)
    expect(timeConditionHolds(range, at('07:00'), ZONE)).toBe(true)
    expect(timeConditionHolds(range, at('08:59'), ZONE)).toBe(true)
    expect(timeConditionHolds(range, at('09:00'), ZONE)).toBe(false)
  })

  it('runs over midnight when after is later than before', () => {
    const night = { after: '22:00', before: '06:00' }
    expect(timeConditionHolds(night, at('23:30'), ZONE)).toBe(true)
    expect(timeConditionHolds(night, at('03:00'), ZONE)).toBe(true)
    expect(timeConditionHolds(night, at('12:00'), ZONE)).toBe(false)
  })

  it('starts at midnight with no after, and ends at midnight with no before', () => {
    expect(timeConditionHolds({ before: '06:00' }, at('00:00'), ZONE)).toBe(true)
    expect(timeConditionHolds({ before: '06:00' }, at('06:00'), ZONE)).toBe(false)
    expect(timeConditionHolds({ after: '18:00' }, at('23:59'), ZONE)).toBe(true)
    expect(timeConditionHolds({ after: '18:00' }, at('17:59'), ZONE)).toBe(false)
  })

  it('holds only on its weekdays, in the wall\'s zone', () => {
    expect(timeConditionHolds({ weekdays: ['tue'] }, at('12:00'), ZONE)).toBe(true)
    expect(timeConditionHolds({ weekdays: ['mon', 'wed'] }, at('12:00'), ZONE)).toBe(false)
    // 23:30 UTC on Tuesday is already Wednesday in Auckland.
    expect(timeConditionHolds({ weekdays: ['wed'] }, at('23:30'), 'Pacific/Auckland')).toBe(true)
    expect(timeConditionHolds({ weekdays: ['tue'], after: '18:00' }, at('19:00'), ZONE)).toBe(true)
    expect(timeConditionHolds({ weekdays: ['tue'], after: '18:00' }, at('19:00', '2026-12-16'), ZONE)).toBe(false)
  })

  it('reads the wall\'s clock, not UTC', () => {
    // 2026-07-01 is in British Summer Time: 07:30 UTC is 08:30 on the wall.
    expect(timeConditionHolds({ after: '08:00', before: '09:00' }, at('07:30', '2026-07-01'), ZONE)).toBe(true)
  })
})

describe('conditionHolds and tileVisible', () => {
  const now = at('12:00')

  it('shows a tile with no conditions, whatever its state', () => {
    expect(tileVisible(tile(), {}, now, ZONE)).toBe(true)
  })

  it('checks a state against is and not', () => {
    const washing = tile({ conditions: [{ type: 'state', not: ['off', 'idle'] }] })
    expect(tileVisible(washing, { 'sensor.outside': reading('running') }, now, ZONE)).toBe(true)
    expect(tileVisible(washing, { 'sensor.outside': reading('idle') }, now, ZONE)).toBe(false)
    const playing = tile({ conditions: [{ type: 'state', is: ['playing'] }] })
    expect(tileVisible(playing, { 'sensor.outside': reading('playing') }, now, ZONE)).toBe(true)
    expect(tileVisible(playing, { 'sensor.outside': reading('Playing') }, now, ZONE)).toBe(false)
  })

  it('treats an entity not read yet as in no list', () => {
    expect(tileVisible(tile({ conditions: [{ type: 'state', is: ['on'] }] }), {}, now, ZONE)).toBe(false)
    expect(tileVisible(tile({ conditions: [{ type: 'state', not: ['off'] }] }), {}, now, ZONE)).toBe(true)
  })

  it('checks a number against above and below, strictly', () => {
    const frost = tile({ conditions: [{ type: 'numeric', above: -10, below: 1 }] })
    expect(tileVisible(frost, { 'sensor.outside': reading('0.5') }, now, ZONE)).toBe(true)
    expect(tileVisible(frost, { 'sensor.outside': reading('1') }, now, ZONE)).toBe(false)
    expect(tileVisible(frost, { 'sensor.outside': reading('-10') }, now, ZONE)).toBe(false)
    expect(tileVisible(frost, { 'sensor.outside': reading('unavailable') }, now, ZONE)).toBe(false)
    expect(tileVisible(frost, { 'sensor.outside': reading('') }, now, ZONE)).toBe(false)
    expect(tileVisible(frost, {}, now, ZONE)).toBe(false)
  })

  it('reads another entity, or an attribute, when the condition names one', () => {
    const door = tile({ conditions: [{ type: 'state', entity_id: 'binary_sensor.door', is: ['on'] }] })
    expect(tileVisible(door, { 'sensor.outside': reading('5'), 'binary_sensor.door': reading('on') }, now, ZONE)).toBe(true)
    expect(tileVisible(door, { 'sensor.outside': reading('on'), 'binary_sensor.door': reading('off') }, now, ZONE)).toBe(false)
    const loud = tile({ conditions: [{ type: 'numeric', attribute: 'volume_level', above: 0.5 }] })
    expect(tileVisible(loud, { 'sensor.outside': reading('playing', { attributes: { volume_level: 0.7 } }) }, now, ZONE)).toBe(true)
    expect(tileVisible(loud, { 'sensor.outside': reading('playing', { attributes: { volume_level: null } }) }, now, ZONE)).toBe(false)
  })

  it('shows only while every condition holds', () => {
    const frostTonight = tile({ conditions: [{ type: 'numeric', below: 1 }, { type: 'time', after: '16:00', before: '23:00' }] })
    const cold = { 'sensor.outside': reading('-2') }
    expect(tileVisible(frostTonight, cold, at('17:00'), ZONE)).toBe(true)
    expect(tileVisible(frostTonight, cold, at('12:00'), ZONE)).toBe(false)
    expect(tileVisible(frostTonight, { 'sensor.outside': reading('4') }, at('17:00'), ZONE)).toBe(false)
  })

  it('checks one condition on its own', () => {
    expect(conditionHolds({ type: 'time', after: '11:00' }, tile(), {}, now, ZONE)).toBe(true)
  })
})

describe('tileValue', () => {
  it('shows the state with the entity\'s unit', () => {
    expect(tileValue(tile(), { 'sensor.outside': reading('21.43', { unit: '°C' }) })).toEqual({ text: '21.43', unit: '°C', stale: false, known: true })
  })

  it('rounds a number to the decimals, with a true minus and no minus zero', () => {
    expect(tileValue(tile({ decimals: 1 }), { 'sensor.outside': reading('21.46', { unit: '°C' }) }).text).toBe('21.5')
    expect(tileValue(tile({ decimals: 0 }), { 'sensor.outside': reading('-3.6') }).text).toBe('−4')
    expect(formatNumber(-0.04, 1)).toBe('0.0')
    expect(formatNumber(2, 2)).toBe('2.00')
  })

  it('takes its own unit over the entity\'s, and none for an empty one', () => {
    expect(tileValue(tile({ unit: 'kWh' }), { 'sensor.outside': reading('3', { unit: 'Wh' }) }).unit).toBe('kWh')
    expect(tileValue(tile({ unit: '' }), { 'sensor.outside': reading('3', { unit: 'Wh' }) }).unit).toBeNull()
  })

  it('shows a friendly word for a state it maps, with no unit', () => {
    const washing = tile({ states: { on: 'Running', off: 'Idle' } })
    expect(tileValue(washing, { 'sensor.outside': reading('on', { unit: 'W' }) })).toEqual({ text: 'Running', unit: null, stale: false, known: true })
    expect(tileValue(washing, { 'sensor.outside': reading('paused') }).text).toBe('paused')
    // A map can name the states that have no value too.
    expect(tileValue(tile({ states: { unavailable: 'Offline' } }), { 'sensor.outside': reading('unavailable') }).text).toBe('Offline')
    // And only its own keys, not what every object has.
    expect(tileValue(washing, { 'sensor.outside': reading('constructor') }).text).toBe('constructor')
  })

  it('shows a dash for no value', () => {
    for (const state of ['unavailable', 'unknown', '']) {
      expect(tileValue(tile(), { 'sensor.outside': reading(state, { unit: '°C' }) })).toEqual({ text: NO_VALUE, unit: null, stale: false, known: false })
    }
    expect(tileValue(tile(), {})).toEqual({ text: NO_VALUE, unit: null, stale: false, known: false })
  })

  it('shows text as it is, without the entity\'s unit', () => {
    expect(tileValue(tile(), { 'sensor.outside': reading('Tuesday', { unit: 'days' }) })).toEqual({ text: 'Tuesday', unit: null, stale: false, known: true })
    expect(tileValue(tile({ unit: 'bins' }), { 'sensor.outside': reading('Tuesday') }).unit).toBe('bins')
  })

  it('shows an attribute, without the entity\'s unit unless it sets one', () => {
    const playing = tile({ attribute: 'media_title' })
    expect(tileValue(playing, { 'sensor.outside': reading('playing', { unit: 'dB', attributes: { media_title: 'Song' } }) })).toEqual({ text: 'Song', unit: null, stale: false, known: true })
    expect(tileValue(playing, { 'sensor.outside': reading('idle') }).text).toBe(NO_VALUE)
    expect(tileValue(tile({ attribute: 'temperature', decimals: 0, unit: '°' }), { 'sensor.outside': reading('sunny', { attributes: { temperature: 12.6 } }) })).toMatchObject({ text: '13', unit: '°' })
  })

  it('says when a reading is stale', () => {
    expect(tileValue(tile(), { 'sensor.outside': reading('5', { stale: true }) }).stale).toBe(true)
  })
})

describe('wallTilesSchema', () => {
  it('parses what the server sends', () => {
    const tiles: WallTiles = { tiles: [tile()], readings: { 'sensor.outside': reading('5') } }
    expect(wallTilesSchema.parse(JSON.parse(JSON.stringify(tiles)))).toEqual(tiles)
  })

  it('turns away a tile with a field the display does not know, such as displays', () => {
    expect(wallTilesSchema.safeParse({ tiles: [{ ...tile(), displays: ['kitchen'] }], readings: {} }).success).toBe(false)
  })
})

describe('a second line', () => {
  const song = (input: Partial<TileInput> = {}) => tile({ entity_id: 'media_player.kitchen', attribute: 'media_title', detail: { attribute: 'media_artist' }, ...input })

  it('shows an attribute of the tile\'s own entity, or another entity\'s state with its unit', () => {
    const readings = { 'media_player.kitchen': reading('playing', { attributes: { media_title: 'Here Comes the Sun', media_artist: 'The Beatles' } }), 'sensor.outside': reading('5', { unit: '°C', stale: true }) }
    expect(tileDetail(song(), readings)).toEqual({ text: 'The Beatles', stale: false })
    expect(tileDetail(song({ detail: { entity_id: 'sensor.outside' } }), readings)).toEqual({ text: '5 °C', stale: true })
  })

  it('is not drawn with nothing to say, or on a tile that has none', () => {
    for (const attributes of [{}, { media_artist: null }, { media_artist: ' ' }]) expect(tileDetail(song(), { 'media_player.kitchen': reading('playing', { attributes }) })).toBeNull()
    expect(tileDetail(song(), {})).toBeNull()
    expect(tileDetail(tile(), { 'sensor.outside': reading('5') })).toBeNull()
  })

  it('has the server read its entity and attribute', () => {
    expect([...tileAttributes([song()])].map(([id, set]) => [id, [...set]])).toEqual([['media_player.kitchen', ['media_title', 'media_artist']]])
    expect(tileEntities(song({ detail: { entity_id: 'sensor.outside' } }))).toEqual(['media_player.kitchen', 'sensor.outside'])
  })

  it('needs something to show', () => {
    expect(problem({ detail: {} })).toBe('detail: must have "attribute" or "entity_id" (or both)')
  })
})

describe('text styles', () => {
  it('take a size, a weight and dimming for each part', () => {
    expect(problem({ text_styles: { label: { size: 'xxs', dimmed: true }, value: { weight: 'bold' }, unit: { weight: 'regular' }, detail: { size: 'xxl' } } })).toBeUndefined()
    expect(problem({ text_styles: { label: { size: 'huge' } } })).toBe('text_styles.label.size: must be one of xxs, xs, s, m, l, xl, xxl')
    expect(problem({ text_styles: { value: { weight: 'black' } } })).toBe('text_styles.value.weight: must be regular or bold')
    expect(problem({ text_styles: { icon: {} } })).toBeDefined()
  })
})

describe('an underline', () => {
  const solar = (input: Partial<NonNullable<TileInput['underline']>> = {}) => tile({ entity_id: 'sensor.solar_energy', underline: { entity_id: 'sensor.solar_power', min: 0, max: 4000, ...input } })
  const fill = (state: string, t = solar()) => tileUnderline(t, { 'sensor.solar_power': reading(state) })?.fill

  it('is filled by how far the number is from the minimum to the maximum, and no further', () => {
    expect(['0', '1000', '4000', '-20', '5000'].map(state => fill(state))).toEqual([0, 0.25, 1, 0, 1])
    expect(fill('-5', solar({ min: -10, max: 10 }))).toBe(0.25)
  })

  it('is not drawn without a number, or on a tile that has none', () => {
    for (const state of ['unavailable', 'unknown', '']) expect(fill(state)).toBeUndefined()
    expect(tileUnderline(solar(), {})).toBeNull()
    expect(tileUnderline(tile(), { 'sensor.outside': reading('5') })).toBeNull()
  })

  it('follows the tile\'s own entity when it names none, or an attribute', () => {
    const own = tile({ underline: { attribute: 'battery', min: 0, max: 100 } })
    expect(tileUnderline(own, { 'sensor.outside': reading('5', { attributes: { battery: 40 }, stale: true }) })).toEqual({ fill: 0.4, stale: true })
  })

  it('has the server read its entity and attribute', () => {
    const t = solar({ attribute: 'now' })
    expect(tileEntities(t)).toEqual(['sensor.solar_energy', 'sensor.solar_power'])
    expect([...tileAttributes([t])].map(([id, set]) => [id, [...set]])).toEqual([['sensor.solar_energy', []], ['sensor.solar_power', ['now']]])
  })

  it('needs both bounds, the right way round', () => {
    expect(problem({ underline: { min: 0 } })).toBe('underline.max: must be a number')
    expect(problem({ underline: { min: 5, max: 5 } })).toBe('underline.max: must be more than the minimum')
  })
})

describe('a countdown', () => {
  const now = at('12:00')
  const washing = (input: Partial<TileInput> = {}) => tile({ entity_id: 'sensor.washer', countdown: {}, ...input })
  const says = (t: ReturnType<typeof tile>, value: EntityReading | undefined, when = now) => {
    const readings: WallTiles['readings'] = value ? { [t.entity_id]: value } : {}
    return tileVisible(t, readings, when, ZONE) ? tileValueAt(t, readings, when).text : null
  }

  it('reads whole minutes, rounded up', () => {
    expect([1, 60_000, 60_001, 3_600_000, 3_900_000].map(formatTimeLeft)).toEqual(['1 min', '1 min', '2 min', '1 h', '1 h 5 min'])
  })

  it('follows a timer helper: running, paused, and gone when idle', () => {
    const timer = washing({ entity_id: 'timer.washing' })
    const running = reading('active', { attributes: { finishes_at: '2026-12-15T12:42:00+00:00' } })
    expect(says(timer, running)).toBe('42 min')
    expect(says(timer, running, at('12:41'))).toBe('1 min')
    expect(says(timer, running, at('12:42'))).toBeNull()
    expect(says(timer, reading('paused'))).toBe('Paused')
    expect(says(timer, reading('idle'))).toBeNull()
    expect(says(timer, undefined)).toBeNull()
  })

  it('takes the time as the finish, or as the start when it has a length', () => {
    expect(says(washing(), reading('2026-12-15T13:05:00+00:00'))).toBe('1 h 5 min')
    const started = washing({ countdown: { minutes: 90 } })
    expect(says(started, reading('2026-12-15T12:30:00+01:00'))).toBe('1 h')
    expect(says(started, reading('2026-12-15T10:30:00+00:00'))).toBeNull()
    // Set to start later: not running yet.
    expect(says(started, reading('2026-12-15T14:00:00+00:00'))).toBeNull()
  })

  it('reads an attribute, and an input_datetime by its timestamp', () => {
    expect(says(washing({ attribute: 'end' }), reading('on', { attributes: { end: '2026-12-15T12:10:00Z' } }))).toBe('10 min')
    const helper = washing({ entity_id: 'input_datetime.washer', countdown: { minutes: 60 } })
    expect(says(helper, reading('2026-12-15 11:50:00', { attributes: { timestamp: at('11:50').getTime() / 1000 } }))).toBe('50 min')
    // A time with no date.
    expect(says(helper, reading('11:50:00', { attributes: { timestamp: 42_600 } }))).toBeNull()
  })

  it('shows nothing for a value that is not a time, and still keeps to its conditions', () => {
    for (const state of ['unavailable', 'on', '42', '2026-12-15T13:00:00']) expect(says(washing(), reading(state))).toBeNull()
    const evening = washing({ conditions: [{ type: 'time', after: '18:00' }] })
    expect(says(evening, reading('2026-12-15T13:00:00Z'))).toBeNull()
  })

  it('has the server read the attribute it goes by', () => {
    const wanted = tileAttributes([washing({ entity_id: 'timer.washing' }), washing({ entity_id: 'input_datetime.washer' }), washing(), washing({ entity_id: 'sensor.dryer', attribute: 'end' })])
    expect([...wanted.values()].map(set => [...set])).toEqual([['finishes_at'], ['timestamp'], [], ['end']])
  })

  it('takes a sensible length only', () => {
    expect(problem({ countdown: { minutes: 0 } })).toMatch(/^countdown\.minutes:/)
    expect(problem({ countdown: { hours: 1 } })).toMatch(/^countdown:/)
  })
})
