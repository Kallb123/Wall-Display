import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { tileBodySchema } from '../../../shared/tiles'
import type { WallTiles } from '../../../shared/tiles'
import { TilesError } from '../../../server/tiles/errors'
import { createTilesService } from '../../../server/tiles/service'
import type { ServiceTile, TilesServiceOptions } from '../../../server/tiles/service'

// The tiles service (issue 73) under fake timers, with a stub for the fetch and for the log: no network.

const SECOND = 1000
const MINUTE = 60 * SECOND
const INTERVAL = 60 * SECOND
const STALE = 15 * MINUTE
const START = new Date('2026-12-15T12:00:00Z')

const OUTSIDE = 'sensor.outside'
const DOOR = 'binary_sensor.door'
const KITCHEN = 'media_player.kitchen'

const tile = ({ id, ...input }: Record<string, unknown> & { id: string }, displays?: string[]): ServiceTile => ({ id, ...tileBodySchema.parse({ ...input, displays: displays ?? null }) })

const TILES: ServiceTile[] = [
  tile({ id: 'outside', label: 'Outside', entity_id: OUTSIDE, conditions: [{ type: 'state', entity_id: DOOR, is: ['on'] }] }),
  tile({ id: 'playing', label: 'Kitchen', entity_id: KITCHEN, attribute: 'media_title' }, ['kitchen']),
]

const state = (entityId: string, value: string, attributes: Record<string, unknown> = {}) => ({ entity_id: entityId, state: value, attributes })

type Answers = Record<string, unknown>

function setup(answers: Answers = {}, overrides: Partial<TilesServiceOptions> = {}) {
  const current: Answers = { ...answers }
  const load = vi.fn((entityId: string) => {
    const answer = current[entityId]
    return answer instanceof Error ? Promise.reject(answer) : Promise.resolve(answer ?? state(entityId, 'unknown'))
  })
  const onChange = vi.fn<(displayId: string, tiles: WallTiles) => void>()
  const log = { info: vi.fn(), warn: vi.fn(), error: vi.fn() }
  const service = createTilesService({
    tiles: TILES,
    displayIds: ['kitchen', 'hallway'],
    load,
    intervalMs: INTERVAL,
    staleMs: STALE,
    onChange,
    random: () => 0,
    log,
    ...overrides,
  })
  const answer = (entityId: string, value: unknown) => { current[entityId] = value }
  const sentTo = (displayId: string) => onChange.mock.calls.filter(([id]) => id === displayId).map(([, tiles]) => tiles)
  return { service, load, onChange, log, answer, sentTo }
}

beforeEach(() => {
  vi.useFakeTimers()
  vi.setSystemTime(START)
})

afterEach(() => {
  vi.useRealTimers()
})

describe('what a display is sent', () => {
  it('has each display\'s own tiles, without their displays, and no readings before a poll', () => {
    const { service } = setup()

    expect(service.get('kitchen').tiles.map(t => t.id)).toEqual(['outside', 'playing'])
    expect(service.get('hallway').tiles.map(t => t.id)).toEqual(['outside'])
    expect(service.get('kitchen').tiles[1]).not.toHaveProperty('displays')
    expect(service.get('kitchen').readings).toEqual({})
    expect(service.get('garage')).toEqual({ tiles: [], readings: {} })
  })

  it('reads every entity a tile or a condition names, once each', async () => {
    const { service, load } = setup()
    service.start()
    await vi.advanceTimersByTimeAsync(0)

    expect(load.mock.calls.map(([id]) => id).sort()).toEqual([DOOR, KITCHEN, OUTSIDE].sort())
    service.stop()
  })

  it('sends the readings of only the entities a display\'s tiles read, cut down to what they use', async () => {
    const { service, sentTo } = setup({
      [OUTSIDE]: state(OUTSIDE, '4.2', { unit_of_measurement: '°C', friendly_name: 'Outside' }),
      [DOOR]: state(DOOR, 'on'),
      [KITCHEN]: state(KITCHEN, 'playing', { media_title: 'Song', entity_picture: '/api/media_player_proxy/x?token=secret' }),
    })
    service.start()
    await vi.advanceTimersByTimeAsync(0)

    expect(service.get('hallway').readings).toEqual({
      [OUTSIDE]: { state: '4.2', unit: '°C', attributes: {}, stale: false },
      [DOOR]: { state: 'on', unit: null, attributes: {}, stale: false },
    })
    expect(service.get('kitchen').readings[KITCHEN]).toEqual({ state: 'playing', unit: null, attributes: { media_title: 'Song' }, stale: false })
    expect(JSON.stringify(sentTo('kitchen'))).not.toContain('token')
    expect(sentTo('kitchen').at(-1)).toEqual(service.get('kitchen'))
    service.stop()
  })

  it('sends a display nothing when what it would get has not changed', async () => {
    const { service, onChange, answer } = setup({ [OUTSIDE]: state(OUTSIDE, '4'), [DOOR]: state(DOOR, 'on'), [KITCHEN]: state(KITCHEN, 'idle') })
    service.start()
    await vi.advanceTimersByTimeAsync(0)
    const calls = onChange.mock.calls.length

    await vi.advanceTimersByTimeAsync(INTERVAL)
    expect(onChange.mock.calls.length).toBe(calls)

    // The kitchen alone reads the media player.
    answer(KITCHEN, state(KITCHEN, 'playing'))
    await vi.advanceTimersByTimeAsync(INTERVAL)
    expect(onChange.mock.calls.slice(calls).map(([id]) => id)).toEqual(['kitchen'])
    service.stop()
  })
})

describe('pushed states', () => {
  it('applies a state from the WebSocket at once, and ignores entities it does not read', async () => {
    const { service, onChange } = setup()
    service.push(DOOR, state(DOOR, 'off'))

    expect(service.get('hallway').readings[DOOR]?.state).toBe('off')
    expect(onChange).toHaveBeenCalledTimes(2)
    service.push('sensor.other', state('sensor.other', '1'))
    expect(onChange).toHaveBeenCalledTimes(2)
  })

  it('is not undone by a poll that started before it', async () => {
    let release!: (value: unknown) => void
    const { service } = setup({}, { load: entityId => entityId === DOOR ? new Promise((resolve) => { release = resolve }) : Promise.resolve(state(entityId, '1')) })
    service.start()
    await vi.advanceTimersByTimeAsync(0)
    service.push(DOOR, state(DOOR, 'on'))
    release(state(DOOR, 'off'))
    await vi.advanceTimersByTimeAsync(0)

    expect(service.get('hallway').readings[DOOR]?.state).toBe('on')
    service.stop()
  })

  it('drops the reading of an entity that was removed', () => {
    const { service } = setup()
    service.push(DOOR, state(DOOR, 'on'))
    service.push(DOOR, null)

    expect(service.get('hallway').readings).not.toHaveProperty(DOOR)
  })
})

describe('when Home Assistant fails', () => {
  it('keeps the last good reading, backs off, and logs the failure once', async () => {
    const { service, answer, log, load } = setup({ [OUTSIDE]: state(OUTSIDE, '4'), [DOOR]: state(DOOR, 'on'), [KITCHEN]: state(KITCHEN, 'idle') })
    service.start()
    await vi.advanceTimersByTimeAsync(0)
    answer(OUTSIDE, new TilesError('fetch', 'HTTP 502 Bad Gateway'))

    await vi.advanceTimersByTimeAsync(INTERVAL)
    expect(service.get('hallway').readings[OUTSIDE]?.state).toBe('4')
    expect(service.status().last_error).toBe('HTTP 502 Bad Gateway')
    expect(log.warn).toHaveBeenCalledTimes(1)
    expect(log.warn.mock.calls[0]![0]).toContain('[tiles] sensor.outside: HTTP 502 Bad Gateway')

    // The next try is after twice the interval, and logs nothing new.
    load.mockClear()
    await vi.advanceTimersByTimeAsync(INTERVAL)
    expect(load.mock.calls.filter(([id]) => id === OUTSIDE)).toHaveLength(0)
    await vi.advanceTimersByTimeAsync(INTERVAL)
    expect(load.mock.calls.filter(([id]) => id === OUTSIDE)).toHaveLength(1)
    expect(log.warn).toHaveBeenCalledTimes(1)

    answer(OUTSIDE, state(OUTSIDE, '5'))
    await vi.advanceTimersByTimeAsync(4 * INTERVAL)
    expect(service.get('hallway').readings[OUTSIDE]?.state).toBe('5')
    expect(log.info).toHaveBeenCalledWith('[tiles] sensor.outside: working again after 2 failed attempts')
    expect(service.status().last_error).toBeNull()
    service.stop()
  })

  it('marks a reading stale once it has not been refreshed for staleMs, and fresh again on the next one', async () => {
    const { service, answer, sentTo } = setup({ [OUTSIDE]: state(OUTSIDE, '4'), [DOOR]: state(DOOR, 'on'), [KITCHEN]: state(KITCHEN, 'idle') })
    service.start()
    await vi.advanceTimersByTimeAsync(0)
    answer(OUTSIDE, new TilesError('fetch', 'timed out'))

    await vi.advanceTimersByTimeAsync(STALE - SECOND)
    expect(service.get('hallway').readings[OUTSIDE]?.stale).toBe(false)
    await vi.advanceTimersByTimeAsync(SECOND)
    expect(service.get('hallway').readings[OUTSIDE]).toEqual({ state: '4', unit: null, attributes: {}, stale: true })
    expect(sentTo('hallway').at(-1)?.readings[OUTSIDE]?.stale).toBe(true)
    // The others were read again in time.
    expect(service.get('hallway').readings[DOOR]?.stale).toBe(false)

    service.push(OUTSIDE, state(OUTSIDE, '3'))
    expect(service.get('hallway').readings[OUTSIDE]).toEqual({ state: '3', unit: null, attributes: {}, stale: false })
    service.stop()
  })
})

describe('the rest of the service', () => {
  it('polls every entity on refresh, before start too, and answers once all have', async () => {
    const { service, load } = setup()
    await service.refresh()

    expect(load).toHaveBeenCalledTimes(3)
    expect(service.status().last_success_at).toBe(START.toISOString())
    expect(service.status().entities.map(entity => entity.entity_id)).toEqual([OUTSIDE, DOOR, KITCHEN])
  })

  it('does nothing after stop', async () => {
    const { service, load, onChange } = setup()
    service.start()
    service.stop()
    await vi.advanceTimersByTimeAsync(10 * MINUTE)
    service.push(DOOR, state(DOOR, 'on'))
    await service.refresh()

    expect(load).not.toHaveBeenCalled()
    expect(onChange).not.toHaveBeenCalled()
  })

  it('keeps going when telling the app fails', async () => {
    const { service, log } = setup({}, { onChange: () => { throw new Error('hub down') } })
    service.push(DOOR, state(DOOR, 'on'))

    expect(log.error).toHaveBeenCalledWith('[tiles] telling the app about the change failed: hub down')
    expect(service.get('hallway').readings[DOOR]?.state).toBe('on')
  })
})

describe('when the tiles change', () => {
  const OVEN = 'sensor.oven'

  it('keeps the readings of entities still read, reads new ones at once, and forgets the rest', async () => {
    const { service, load, sentTo, answer } = setup({ [OUTSIDE]: state(OUTSIDE, '4') })
    service.start()
    await vi.advanceTimersByTimeAsync(0)
    load.mockClear()

    answer(OVEN, state(OVEN, '180'))
    service.update([TILES[0]!, tile({ id: 'oven', label: 'Oven', entity_id: OVEN })])
    // Sent at once, with the tiles, before the new entity has answered.
    expect(sentTo('hallway').at(-1)!.tiles.map(t => t.id)).toEqual(['outside', 'oven'])
    await vi.advanceTimersByTimeAsync(0)

    expect(load.mock.calls.map(([id]) => id)).toEqual([OVEN])
    expect(service.entities()).toEqual([OUTSIDE, DOOR, OVEN])
    expect(service.get('hallway').readings[OUTSIDE]?.state).toBe('4')
    expect(service.get('hallway').readings[OVEN]?.state).toBe('180')
    expect(service.get('kitchen').readings).not.toHaveProperty(KITCHEN)

    // The entity no tile reads any more is not polled again.
    load.mockClear()
    await vi.advanceTimersByTimeAsync(INTERVAL)
    expect(load.mock.calls.map(([id]) => id).sort()).toEqual([DOOR, OUTSIDE, OVEN].sort())
  })

  it('reads an entity again when a tile starts reading one more of its attributes', async () => {
    const { service, load, answer } = setup()
    answer(KITCHEN, state(KITCHEN, 'playing', { media_title: 'Song', media_artist: 'Band' }))
    service.start()
    await vi.advanceTimersByTimeAsync(0)
    expect(service.get('kitchen').readings[KITCHEN]?.attributes).toEqual({ media_title: 'Song' })
    load.mockClear()

    service.update([TILES[0]!, tile({ id: 'playing', label: 'Kitchen', entity_id: KITCHEN, attribute: 'media_artist' }, ['kitchen'])])
    await vi.advanceTimersByTimeAsync(0)

    expect(load.mock.calls.map(([id]) => id)).toEqual([KITCHEN])
    expect(service.get('kitchen').readings[KITCHEN]?.attributes).toEqual({ media_artist: 'Band' })
  })

  it('moves a tile between displays, and an answer for a dropped entity changes nothing', async () => {
    let finish: (value: unknown) => void = () => {}
    const { service, sentTo } = setup({}, { load: (entityId: string) => entityId === KITCHEN ? new Promise((resolve) => { finish = resolve }) : Promise.resolve(state(entityId, 'on')) })
    service.start()
    await vi.advanceTimersByTimeAsync(0)

    service.update([tile({ id: 'outside', label: 'Outside', entity_id: OUTSIDE }, ['kitchen'])])
    finish(state(KITCHEN, 'playing'))
    await vi.advanceTimersByTimeAsync(0)

    expect(service.get('hallway')).toEqual({ tiles: [], readings: {} })
    expect(sentTo('hallway').at(-1)).toEqual({ tiles: [], readings: {} })
    expect(service.get('kitchen').tiles.map(t => t.id)).toEqual(['outside'])
    expect(service.status().entities.map(entity => entity.entity_id)).toEqual([OUTSIDE])
  })

  it('takes no tiles at all', async () => {
    const { service, load } = setup({}, { tiles: [] })
    service.start()
    await vi.advanceTimersByTimeAsync(10 * MINUTE)

    expect(load).not.toHaveBeenCalled()
    expect(service.entities()).toEqual([])
    expect(service.get('kitchen')).toEqual({ tiles: [], readings: {} })
  })
})
