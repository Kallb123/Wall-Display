import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { MonitorError } from '../../../server/monitor/errors'
import { createMonitorService } from '../../../server/monitor/service'
import type { MonitorServiceOptions } from '../../../server/monitor/service'

// The service under fake timers, with a fake Home Assistant for the reads and the
// calls, and a stub for the log: no network.

const SECOND = 1000
const INTERVAL = 30 * SECOND
const START = new Date('2026-11-14T12:00:00Z')
const ENTITY = 'media_player.kitchen_monitor'
const OTHER_ENTITY = 'media_player.hall_monitor'

/** A media player's state object. */
function player(state: string, attributes: Record<string, unknown> = {}, entityId = ENTITY) {
  return { entity_id: entityId, state, attributes }
}
const OFF = player('off')
const ON_WALL = player('on', { source: 'HDMI' })
const ON_YOUTUBE = player('on', { source: 'TV', app_name: 'YouTube' })
const UNAVAILABLE = player('unavailable')

type Display = MonitorServiceOptions['displays'][number]

function display(extra: Partial<Display> = {}): Display {
  return { id: 'kitchen', entity_id: ENTITY, wall_source: 'HDMI', power: false, track_input: true, ...extra }
}

function setup(displays: Display[] = [display()], states: Record<string, unknown> = { [ENTITY]: OFF }, overrides: Partial<MonitorServiceOptions> = {}) {
  const state: Record<string, unknown> = { ...states }
  // A test can hold the first read, by setting `hold` to a promise, to keep an operation running.
  let held = false
  const load = vi.fn(async (entityId: string) => {
    if (state.hold instanceof Promise && !held) {
      held = true
      await state.hold
    }
    const answer = state[entityId]
    return answer instanceof Error ? Promise.reject(answer) : Promise.resolve(answer ?? player('unavailable', {}, entityId))
  })
  /** Every service call, in order, as `service` or `service {data}`. */
  const calls: string[] = []
  const call = vi.fn((service: string, entityId: string, data?: Record<string, unknown>) => {
    calls.push(data ? `${service} ${JSON.stringify(data)}` : service)
    const failure = state[`call:${service}`]
    if (failure instanceof Error) return Promise.reject(failure)
    // A fake monitor: calls change what it says, unless the test says it ignores them.
    if (state.responsive !== false) {
      if (service === 'turn_on') state[entityId] = state.afterTurnOn ?? ON_YOUTUBE
      if (service === 'turn_off') state[entityId] = OFF
      if (service === 'select_source') state[entityId] = player('on', { source: data?.source })
    }
    return Promise.resolve()
  })
  const onInput = vi.fn<(displayId: string, input: 'wall' | 'other' | null, app: string | null) => void>()
  const log = { info: vi.fn(), warn: vi.fn(), error: vi.fn() }
  const service = createMonitorService({
    displays,
    load,
    call: call as MonitorServiceOptions['call'],
    onInput,
    random: () => 0,
    log,
    ...overrides,
  })
  services.push(service)
  return { service, state, load, call, calls, onInput, log }
}

const services: { stop: () => void }[] = []

beforeEach(() => {
  vi.useFakeTimers({ now: START })
})

afterEach(() => {
  for (const service of services.splice(0)) service.stop()
  vi.useRealTimers()
})

describe('showing the wall', () => {
  it('skips a monitor that is off, and says so', async () => {
    const { service, calls, log } = setup()

    await service.showWall('kitchen')

    expect(calls).toEqual([])
    expect(log.info).toHaveBeenCalledWith(expect.stringContaining('the monitor is off'))
  })

  it('skips a monitor that does not answer', async () => {
    const { service, calls } = setup([display()], { [ENTITY]: UNAVAILABLE })

    await service.showWall('kitchen')

    expect(calls).toEqual([])
  })

  it('selects the wall source on a monitor that is on', async () => {
    const { service, calls } = setup([display({ wall_source: 'HDMI1' })], { [ENTITY]: ON_YOUTUBE })

    await service.showWall('kitchen')

    expect(calls).toEqual(['select_source {"source":"HDMI1"}'])
  })

  it('reads the monitor again afterwards, so the input follows', async () => {
    const { service, load, onInput } = setup([display()], { [ENTITY]: ON_YOUTUBE })

    await service.showWall('kitchen')

    expect(load).toHaveBeenCalledTimes(2)
    expect(onInput.mock.calls).toEqual([['kitchen', 'other', 'YouTube'], ['kitchen', 'wall', null]])
  })

  it('does nothing for a display that has no monitor, and does not reject', async () => {
    const { service, calls, load } = setup()

    await expect(service.showWall('attic')).resolves.toBeUndefined()

    expect(calls).toEqual([])
    expect(load).not.toHaveBeenCalled()
    expect(service.has('kitchen')).toBe(true)
    expect(service.has('attic')).toBe(false)
  })

  it('does not reject when the read or the call fails, and says so without the secrets', async () => {
    const down = new MonitorError('fetch', 'HTTP 502 Bad Gateway')
    const { service, state, log } = setup([display()], { [ENTITY]: down })
    await expect(service.showWall('kitchen')).resolves.toBeUndefined()
    expect(log.warn).toHaveBeenCalledWith(expect.stringContaining('HTTP 502 Bad Gateway'))

    state[ENTITY] = ON_YOUTUBE
    state['call:select_source'] = new MonitorError('fetch', 'Home Assistant refused the access token (HTTP 401)')
    await expect(service.showWall('kitchen')).resolves.toBeUndefined()
    expect(log.warn).toHaveBeenCalledWith(expect.stringContaining('select_source failed: Home Assistant refused the access token (HTTP 401)'))
  })
})

describe('the screen coming on', () => {
  it('without power, takes the wall like show wall, and never turns anything on', async () => {
    const off = setup()
    await off.service.setScreen('kitchen', true)
    expect(off.calls).toEqual([])

    const on = setup([display()], { [ENTITY]: ON_YOUTUBE })
    await on.service.setScreen('kitchen', true)
    expect(on.calls).toEqual(['select_source {"source":"HDMI"}'])
  })

  it('with power, turns an off monitor on, waits until it says so, then selects the wall', async () => {
    const { service, state, calls } = setup([display({ power: true })], { [ENTITY]: OFF, responsive: false })

    const done = service.setScreen('kitchen', true)
    await vi.advanceTimersByTimeAsync(0)
    expect(calls).toEqual(['turn_on'])

    // Not up yet: nothing more is sent.
    await vi.advanceTimersByTimeAsync(5 * SECOND)
    expect(calls).toEqual(['turn_on'])

    state[ENTITY] = ON_YOUTUBE
    await vi.advanceTimersByTimeAsync(SECOND)
    await done

    expect(calls).toEqual(['turn_on', 'select_source {"source":"HDMI"}'])
  })

  it('goes on at once when a pushed state says the monitor is on', async () => {
    const { service, calls } = setup([display({ power: true })], { [ENTITY]: OFF, responsive: false })

    const done = service.setScreen('kitchen', true)
    await vi.advanceTimersByTimeAsync(10)
    service.push(ENTITY, ON_YOUTUBE)
    await vi.advanceTimersByTimeAsync(10)
    await done

    expect(calls).toEqual(['turn_on', 'select_source {"source":"HDMI"}'])
  })

  it('warns, and does not select the wall, when the monitor is not on within 20 seconds', async () => {
    const { service, calls, log, load } = setup([display({ power: true })], { [ENTITY]: OFF, responsive: false })

    const done = service.setScreen('kitchen', true)
    await vi.advanceTimersByTimeAsync(19 * SECOND)
    expect(log.warn).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(2 * SECOND)
    await done

    expect(calls).toEqual(['turn_on'])
    expect(log.warn).toHaveBeenCalledWith(expect.stringContaining('did not turn on within 20 s'))
    // It stopped asking.
    const reads = load.mock.calls.length
    await vi.advanceTimersByTimeAsync(10 * SECOND)
    expect(load.mock.calls.length).toBe(reads)
  })

  it('does not turn on a monitor that is already on, only selects the wall', async () => {
    const { service, calls } = setup([display({ power: true })], { [ENTITY]: ON_YOUTUBE })

    await service.setScreen('kitchen', true)

    expect(calls).toEqual(['select_source {"source":"HDMI"}'])
  })

  it('never turns on, or selects, when the state is not known, and warns', async () => {
    const { service, calls, log } = setup([display({ power: true })], { [ENTITY]: UNAVAILABLE })

    await service.setScreen('kitchen', true)

    expect(calls).toEqual([])
    expect(log.warn).toHaveBeenCalledWith(expect.stringContaining('is unavailable'))
  })

  it('does nothing, and warns, when the state cannot be read', async () => {
    const { service, calls, log } = setup([display({ power: true })], { [ENTITY]: new MonitorError('fetch', 'the request timed out') })

    await service.setScreen('kitchen', true)

    expect(calls).toEqual([])
    expect(log.warn).toHaveBeenCalledWith(expect.stringContaining('the request timed out'))
  })
})

describe('the screen going off', () => {
  it('without power, does nothing, not even reading', async () => {
    const { service, calls, load } = setup([display()], { [ENTITY]: ON_WALL })

    await service.setScreen('kitchen', false)

    expect(calls).toEqual([])
    expect(load).not.toHaveBeenCalled()
  })

  it('with power, turns off a monitor that is on', async () => {
    const { service, calls } = setup([display({ power: true })], { [ENTITY]: ON_YOUTUBE })

    await service.setScreen('kitchen', false)

    expect(calls).toEqual(['turn_off'])
  })

  it.each([['off', OFF], ['unavailable', UNAVAILABLE]])('with power, does not turn off a monitor that is %s', async (_name, entity) => {
    const { service, calls } = setup([display({ power: true })], { [ENTITY]: entity })

    await service.setScreen('kitchen', false)

    expect(calls).toEqual([])
  })
})

describe('one operation at a time, latest wins', () => {
  it('lets the running operation finish, and runs only the latest of those that wait', async () => {
    let release!: () => void
    const hold = new Promise<void>((resolve) => { release = resolve })
    const { service, calls, load } = setup([display({ power: true })], { [ENTITY]: ON_YOUTUBE, hold })

    const first = service.setScreen('kitchen', false)
    const second = service.setScreen('kitchen', true)
    const third = service.setScreen('kitchen', false)
    const fourth = service.setScreen('kitchen', true)
    await vi.advanceTimersByTimeAsync(0)
    expect(load).toHaveBeenCalledTimes(1)

    release()
    await vi.advanceTimersByTimeAsync(5 * SECOND)
    await Promise.all([first, second, third, fourth])

    // The first turned the monitor off. The second and third were replaced, so the fourth alone turned it on again.
    expect(calls).toEqual(['turn_off', 'turn_on', 'select_source {"source":"HDMI"}'])
  })

  it('does not start a turn off in the middle of a turn on that is waiting', async () => {
    const { service, state, calls } = setup([display({ power: true })], { [ENTITY]: OFF, responsive: false })

    const on = service.setScreen('kitchen', true)
    await vi.advanceTimersByTimeAsync(0)
    const off = service.setScreen('kitchen', false)
    await vi.advanceTimersByTimeAsync(3 * SECOND)
    expect(calls).toEqual(['turn_on'])

    state[ENTITY] = ON_YOUTUBE
    state.responsive = true
    await vi.advanceTimersByTimeAsync(2 * SECOND)
    await Promise.all([on, off])

    expect(calls).toEqual(['turn_on', 'select_source {"source":"HDMI"}', 'turn_off'])
  })

  it('releases the callers of a replaced operation when the one that replaced it is done', async () => {
    const { service, state, calls } = setup([display({ power: true })], { [ENTITY]: OFF, responsive: false })

    const first = service.setScreen('kitchen', true)
    await vi.advanceTimersByTimeAsync(0)
    const replaced = service.setScreen('kitchen', false)
    const latest = service.setScreen('kitchen', false)
    state[ENTITY] = ON_YOUTUBE
    await vi.advanceTimersByTimeAsync(2 * SECOND)
    state.responsive = true

    await Promise.all([first, replaced, latest])

    expect(calls.filter(call => call === 'turn_off')).toHaveLength(1)
  })
})

describe('watching the input', () => {
  it('polls after a jittered first wait, tells the app what it reads, and again only on a change', async () => {
    const { service, state, load, onInput } = setup([display()], { [ENTITY]: ON_YOUTUBE }, { random: () => 0.5 })

    service.start()
    await vi.advanceTimersByTimeAsync(4 * SECOND)
    expect(load).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(2 * SECOND)
    expect(load).toHaveBeenCalledTimes(1)
    expect(onInput.mock.calls).toEqual([['kitchen', 'other', 'YouTube']])

    // The same again: nothing.
    await vi.advanceTimersByTimeAsync(INTERVAL)
    expect(load).toHaveBeenCalledTimes(2)
    expect(onInput).toHaveBeenCalledTimes(1)

    state[ENTITY] = ON_WALL
    await vi.advanceTimersByTimeAsync(INTERVAL)
    expect(onInput.mock.calls.at(-1)).toEqual(['kitchen', 'wall', null])

    // Another app is a change too.
    state[ENTITY] = player('on', { source: 'TV', app_name: 'Netflix' })
    await vi.advanceTimersByTimeAsync(INTERVAL)
    expect(onInput.mock.calls.at(-1)).toEqual(['kitchen', 'other', 'Netflix'])
    expect(onInput).toHaveBeenCalledTimes(3)
  })

  it('tells the app the first time even when nothing is known', async () => {
    const { service, onInput } = setup([display()], { [ENTITY]: OFF })

    service.start()
    await vi.advanceTimersByTimeAsync(0)

    expect(onInput.mock.calls).toEqual([['kitchen', null, null]])
  })

  it('does not poll, or tell the app anything, for a monitor with track_input off', async () => {
    const { service, load, onInput, calls } = setup([display({ track_input: false, power: true })], { [ENTITY]: ON_YOUTUBE })

    service.start()
    await vi.advanceTimersByTimeAsync(5 * INTERVAL)
    expect(load).not.toHaveBeenCalled()

    service.push(ENTITY, ON_WALL)
    await service.setScreen('kitchen', true)
    await service.refresh()

    expect(calls).toEqual(['select_source {"source":"HDMI"}'])
    expect(onInput).not.toHaveBeenCalled()
  })

  it('backs off while Home Assistant fails, keeps the last reading, and logs a repeated failure once', async () => {
    const { service, state, load, onInput, log } = setup([display()], { [ENTITY]: ON_YOUTUBE })
    service.start()
    await vi.advanceTimersByTimeAsync(0)
    expect(service.status()[0]).toMatchObject({ power: 'on', input: 'other', app: 'YouTube', last_error: null })

    state[ENTITY] = new MonitorError('fetch', 'HTTP 502 Bad Gateway')
    await vi.advanceTimersByTimeAsync(INTERVAL)
    expect(load).toHaveBeenCalledTimes(2)
    // The next wait is twice as long.
    await vi.advanceTimersByTimeAsync(2 * INTERVAL - SECOND)
    expect(load).toHaveBeenCalledTimes(2)
    await vi.advanceTimersByTimeAsync(SECOND)
    expect(load).toHaveBeenCalledTimes(3)
    await vi.advanceTimersByTimeAsync(4 * INTERVAL)
    expect(load).toHaveBeenCalledTimes(4)

    expect(log.warn).toHaveBeenCalledTimes(1)
    expect(log.warn.mock.calls[0]![0]).toContain('HTTP 502 Bad Gateway')
    expect(service.status()[0]).toMatchObject({ input: 'other', app: 'YouTube', last_error: 'HTTP 502 Bad Gateway' })
    expect(onInput).toHaveBeenCalledTimes(1)

    state[ENTITY] = ON_WALL
    await vi.advanceTimersByTimeAsync(8 * INTERVAL)
    expect(log.info).toHaveBeenCalledWith(expect.stringContaining('working again after 3 failed attempts'))
    expect(service.status()[0]).toMatchObject({ input: 'wall', last_error: null })
    expect(onInput.mock.calls.at(-1)).toEqual(['kitchen', 'wall', null])
  })

  it('applies a pushed state at once, and ignores entities that are not its own', async () => {
    const { service, onInput } = setup([display()], { [ENTITY]: OFF })

    service.push(OTHER_ENTITY, ON_WALL)
    expect(onInput).not.toHaveBeenCalled()

    service.push(ENTITY, ON_YOUTUBE)
    expect(onInput.mock.calls).toEqual([['kitchen', 'other', 'YouTube']])
    service.push(ENTITY, ON_YOUTUBE)
    expect(onInput).toHaveBeenCalledTimes(1)
    // An entity that was removed.
    service.push(ENTITY, null)
    expect(onInput.mock.calls.at(-1)).toEqual(['kitchen', null, null])
  })

  it('does not let a poll that started before a push undo it', async () => {
    let release: (() => void) | undefined
    const load = vi.fn(() => new Promise<unknown>((resolve) => { release = () => resolve(ON_YOUTUBE) }))
    const { service, onInput } = setup([display()], {}, { load })
    service.start()
    await vi.advanceTimersByTimeAsync(0)

    service.push(ENTITY, ON_WALL)
    release!()
    await vi.advanceTimersByTimeAsync(0)

    expect(onInput.mock.calls).toEqual([['kitchen', 'wall', null]])
  })

  it('keeps each display\'s monitor apart', async () => {
    const { service, onInput } = setup(
      [display(), display({ id: 'hall', entity_id: OTHER_ENTITY, wall_source: 'HDMI2' })],
      { [ENTITY]: ON_WALL, [OTHER_ENTITY]: player('on', { source: 'HDMI' }, OTHER_ENTITY) },
    )

    service.start()
    await vi.advanceTimersByTimeAsync(0)

    expect(onInput.mock.calls).toEqual([['kitchen', 'wall', null], ['hall', 'other', null]])
    expect(service.status().map(status => status.display_id)).toEqual(['kitchen', 'hall'])
  })

  it('stops: nothing is polled, pushed or called afterwards', async () => {
    const { service, load, onInput, calls } = setup([display({ power: true })], { [ENTITY]: ON_YOUTUBE })
    service.start()
    await vi.advanceTimersByTimeAsync(0)
    service.stop()
    load.mockClear()
    onInput.mockClear()

    await vi.advanceTimersByTimeAsync(5 * INTERVAL)
    service.push(ENTITY, ON_WALL)
    await service.setScreen('kitchen', false)
    await service.showWall('kitchen')

    expect(load).not.toHaveBeenCalled()
    expect(onInput).not.toHaveBeenCalled()
    expect(calls).toEqual([])
  })

  it('refreshes every entity now, and never rejects', async () => {
    const { service, state, load } = setup([display()], { [ENTITY]: new MonitorError('fetch', 'HTTP 500') })

    await expect(service.refresh()).resolves.toBeUndefined()
    expect(load).toHaveBeenCalledTimes(1)
    state[ENTITY] = ON_WALL
    await service.refresh()
    expect(service.status()[0]).toMatchObject({ power: 'on', input: 'wall' })
  })

  it('keeps the URL and the token out of the status', async () => {
    const { service } = setup([display()], { [ENTITY]: new MonitorError('fetch', 'the request timed out') })
    await service.refresh()

    expect(Object.keys(service.status()[0]!).sort()).toEqual(['app', 'display_id', 'entity_id', 'input', 'last_error', 'last_success_at', 'power'])
  })
})
