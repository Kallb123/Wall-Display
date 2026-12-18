import { afterEach, describe, expect, it, vi } from 'vitest'
import { followConfig } from '../../../server/config/follow'
import type { FollowOptions } from '../../../server/config/follow'
import type { AppConfig } from '../../../server/config/schema'
import { createEventBus } from '../../../server/events/bus'

// followConfig with a fake bus and a config that is just an object the test
// changes. `inputs` reads `a` and `b`; `c` is something the service ignores.

interface Fake { a: string | null, b: number, c: number }

function setup(overrides: Partial<FollowOptions<{ a: string, b: number }, { a: string, b: number }>> = {}, initial: Fake = { a: 'one', b: 1, c: 1 }) {
  const bus = createEventBus()
  let fake = initial
  const events: string[] = []
  const log = { info: vi.fn(), error: vi.fn() }
  const follower = followConfig<{ a: string, b: number }, { a: string, b: number }>({
    name: 'thing',
    bus,
    config: () => fake as unknown as AppConfig,
    inputs: config => (config as unknown as Fake).a === null ? null : { a: (config as unknown as Fake).a!, b: (config as unknown as Fake).b },
    off: 'a is not set',
    start: (input) => {
      events.push(`start ${input.a}/${input.b}`)
      return input
    },
    stop: (running) => {
      events.push(`stop ${running.a}/${running.b}`)
    },
    log,
    ...overrides,
  })
  const change = (next: Partial<Fake>) => {
    fake = { ...fake, ...next }
    bus.emit('config.updated', { sections: ['displays'] })
  }
  return { follower, change, events, log, bus }
}

const settle = () => new Promise(resolve => setTimeout(resolve, 0))

afterEach(async () => {
  // Followers are kept by name: stop the one each test made, as a close hook would.
  await setup().follower.stop()
})

describe('followConfig', () => {
  it('starts the service at once, and not again for a change it does not read', async () => {
    const { change, events } = setup()
    expect(events).toEqual(['start one/1'])

    change({ c: 2 })
    await settle()

    expect(events).toEqual(['start one/1'])
  })

  it('stops the old service and starts a new one when an input changes, and logs one line', async () => {
    const { change, events, log } = setup({ restarting: 'reconnecting' })

    change({ b: 2 })
    await settle()

    expect(events).toEqual(['start one/1', 'stop one/1', 'start one/2'])
    expect(log.info.mock.calls).toEqual([['[thing] the config changed: reconnecting']])
  })

  it('waits for an async stop before it starts the next one', async () => {
    const order: string[] = []
    let release!: () => void
    const { change } = setup({
      start: (input) => { order.push(`start ${input.b}`); return input },
      stop: () => new Promise<void>((resolve) => { release = () => { order.push('stopped'); resolve() } }),
    })

    change({ b: 2 })
    await settle()
    expect(order).toEqual(['start 1'])

    release()
    await settle()
    expect(order).toEqual(['start 1', 'stopped', 'start 2'])
  })

  it('serialises saves that come fast: one restart for what is wanted last', async () => {
    const { change, events } = setup({ stop: async (running) => { await settle(); events.push(`stop ${running.b}`) } })

    change({ b: 2 })
    change({ b: 3 })
    await vi.waitFor(() => expect(events.at(-1)).toBe('start one/3'))
    await settle()

    expect(events).toEqual(['start one/1', 'stop 1', 'start one/3'])
  })

  it('does nothing when a save goes there and back before the restart runs', async () => {
    const { change, events } = setup()

    change({ b: 2 })
    change({ b: 1 })
    await settle()

    expect(events).toEqual(['start one/1'])
  })

  it('stops and says so when a change turns the service off, and starts it when it is turned on', async () => {
    const turnedOff = vi.fn()
    const { change, events, log } = setup({ turnedOff })

    change({ a: null })
    await settle()
    expect(events).toEqual(['start one/1', 'stop one/1'])
    expect(turnedOff).toHaveBeenCalledTimes(1)

    change({ a: 'two' })
    await settle()
    expect(events).toEqual(['start one/1', 'stop one/1', 'start two/1'])
    expect(log.info.mock.calls.map(([line]) => line)).toEqual(['[thing] the config changed: turning off', '[thing] the config changed: starting'])
  })

  it('logs that it is off at boot, and says nothing for changes to a service that stays off', async () => {
    const turnedOff = vi.fn()
    const { change, events, log } = setup({ turnedOff }, { a: null, b: 1, c: 1 })
    expect(log.info.mock.calls).toEqual([['[thing] off: a is not set']])

    change({ b: 5 })
    await settle()

    expect(events).toEqual([])
    expect(turnedOff).not.toHaveBeenCalled()
    expect(log.info).toHaveBeenCalledTimes(1)
  })

  it('logs a start that fails after a change instead of throwing it into the bus, and tries again on the next change', async () => {
    let fail = true
    const events: string[] = []
    const { change, log } = setup({
      start: (input) => {
        if (fail && input.b === 2) throw new Error('broker address is bad')
        events.push(`start ${input.b}`)
        return input
      },
    })

    change({ b: 2 })
    await settle()
    expect(log.error).toHaveBeenCalledWith('[thing] could not start after the config changed: broker address is bad')

    fail = false
    change({ b: 3 })
    await settle()
    expect(events).toContain('start 3')
  })

  it('lets a start that throws at boot reach the caller', () => {
    expect(() => setup({ start: () => { throw new Error('boom') } })).toThrow('boom')
  })

  it('stop() ends the subscription, drops a restart that has not begun, and stops the service once', async () => {
    const { follower, change, events, bus } = setup()
    change({ b: 2 })

    await follower.stop()
    expect(events).toEqual(['start one/1', 'stop one/1'])

    change({ b: 3 })
    bus.emit('config.updated', { sections: ['mqtt'] })
    await settle()
    await follower.stop()
    expect(events).toEqual(['start one/1', 'stop one/1'])
  })

  it('stops the follower a hot reload left behind when a new one for the same service is made', async () => {
    const first = setup()
    const second = setup()

    // Making the second stopped the first: the bus is shared by name only, so the first's own bus hears nothing, and its service was stopped.
    await settle()
    expect(first.events).toEqual(['start one/1', 'stop one/1'])
    expect(second.events).toEqual(['start one/1'])
  })
})
