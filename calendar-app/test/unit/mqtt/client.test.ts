import { EventEmitter } from 'node:events'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { IClientOptions } from 'mqtt'
import type { DisplayState } from '../../../shared/display'
import type { LayoutSummary } from '../../../shared/layouts'
import type { Schedule } from '../../../shared/schedules'
import type { ButtonConfig, MqttConfig } from '../../../server/config/schema'
import { defaultDisplayState, expireState, reduceCommand } from '../../../server/control/commands'
import type { ControlCommand } from '../../../server/control/commands'
import { UnknownSharedPhotoError } from '../../../server/control/service'
import { createEventBus } from '../../../server/events/bus'
import type { EventBus } from '../../../server/events/bus'
import { createMqttBridge, MAX_RECONNECT_MS, PI_SETTINGS_WAIT_MS, RECHECK_MS, reconnectDelayMs, STABLE_MS, STOP_WAIT_MS } from '../../../server/mqtt/client'
import type { MqttBridge, MqttLink } from '../../../server/mqtt/client'
import { discoveryMessages } from '../../../server/mqtt/discovery'
import { COMMAND_TOPICS, lastSyncPayload, LAYOUT_SET_TOPIC, LAYOUT_STATE_TOPIC, MONITOR_INPUT_TOPIC, PI_BUTTON_TOPIC, PI_CAMERA_SET_TOPIC, PI_CAMERA_STATE_TOPIC, PI_KIOSK_SET_TOPIC, PI_ILLUMINANCE_TOPIC, PI_PRESENCE_DETAIL_TOPIC, PI_PRESENCE_TOPIC, PI_SCREEN_BACKEND_TOPIC, PI_SCREEN_INPUT_TOPIC, PI_SCREEN_ROUTE_TOPIC, PI_SCREEN_TOPIC, SHARED_SET_TOPIC, SHARED_STATE_TOPIC, specialDayAttributesPayload, specialDayPayload, STATE_TOPICS } from '../../../server/mqtt/topics'
import { PREMADE_LAYOUTS } from '../../../shared/premade-layouts'

// The bridge with a fake MQTT client and fake timers: no network. The fake
// records what is published and subscribed, and the test plays the broker by
// emitting `connect`, `close` and `message`. broker.test.ts runs the real
// client against a real broker.

const SECOND = 1000
const START = new Date('2026-10-28T12:00:00Z')
const PASSWORD = 'hunter2-secret'
const CONFIG: MqttConfig = { url: 'mqtt://broker.local:1883', username: 'wallcal', password: PASSWORD, client_id: 'wallcal', discovery: true, discovery_prefix: 'homeassistant' }

interface Published {
  topic: string
  payload: string
  qos: number
  retain: boolean
}

class FakeClient extends EventEmitter implements MqttLink {
  connected = false
  published: Published[] = []
  subscribed: { topics: string[], qos: number }[] = []
  reconnects = 0
  ends: boolean[] = []
  stream = { destroy: vi.fn() }
  /** Whether the broker answers: acknowledges publishes and finishes `end`. */
  answering = true
  /** An error for the next publish's callback. */
  failNextPublish: Error | undefined
  /** What the broker grants for a subscribe, if not everything. */
  grant: ((topics: string[]) => { topic: string, qos: number }[]) | undefined

  constructor(readonly url: string, readonly options: IClientOptions) {
    super()
  }

  publish(topic: string, payload: string, options: { qos: 0 | 1 | 2, retain: boolean }, callback?: (error?: Error | null) => void) {
    this.published.push({ topic, payload, ...options })
    const error = this.failNextPublish
    this.failNextPublish = undefined
    if (error) callback?.(error)
    else if (this.answering) callback?.()
  }

  subscribe(topics: string[], options: { qos: 0 | 1 | 2 }, callback?: (error: Error | null, granted?: { topic: string, qos: number }[]) => void) {
    this.subscribed.push({ topics, qos: options.qos })
    callback?.(null, this.grant ? this.grant(topics) : topics.map(topic => ({ topic, qos: options.qos })))
  }

  reconnect() {
    this.reconnects++
  }

  end(force: boolean, callback?: () => void) {
    this.ends.push(force)
    this.connected = false
    if (this.answering) callback?.()
  }

  /** The broker accepts the connection. */
  up() {
    this.connected = true
    this.emit('connect')
  }

  /** The connection fails or drops. */
  down() {
    this.connected = false
    this.emit('close')
  }

  message(topic: string, payload: string, retain = false) {
    this.emit('message', topic, Buffer.from(payload), { retain })
  }

  /** What was published on `topic`, in order. */
  payloadsOn(topic: string): string[] {
    return this.published.filter(message => message.topic === topic).map(message => message.payload)
  }

  /** Forgets what was published so far, so a test sees only what follows. */
  clear() {
    this.published = []
  }
}

/** What a connection subscribes to besides Home Assistant's birth topic: the command topics and the Pi agent's button, presence (with its detail and camera switch), light sensor and monitor input. */
const OWN_TOPICS = [...COMMAND_TOPICS, LAYOUT_SET_TOPIC, 'schedule/set', 'schedule/paused/set', 'schedule/next/set', SHARED_SET_TOPIC, PI_BUTTON_TOPIC, PI_PRESENCE_TOPIC, PI_PRESENCE_DETAIL_TOPIC, PI_CAMERA_STATE_TOPIC, PI_ILLUMINANCE_TOPIC, PI_SCREEN_INPUT_TOPIC, PI_SCREEN_BACKEND_TOPIC, 'pi/settings/state', 'pi/settings/result', 'pi/camera/snapshot'].map(suffix => `wallcal/hallway/${suffix}`)

/** The schedule state topics, published after `STATE_TOPICS`. */
const SCHEDULE_STATES = ['schedule/state', 'schedule/paused/state', 'schedule/step/state', 'schedule/override/state']

/** The options of the Layout select when there are no layouts of the user's own. */
const PREMADE_NAMES = PREMADE_LAYOUTS.map(layout => layout.name)

const bridges: MqttBridge[] = []

/** The bridge doesn't read the resolution the event carries: it asks `specialDay` again. So an empty one will do. */
function emitSpecialDays(bus: EventBus): void {
  bus.emit('special_days.updated', { specialDays: { today: '2026-10-28', from: '2026-08-28', to: '2026-12-31', tiles: [], current: null, takeover: null } })
}


function setup(options: { displays?: string[], monitors?: Record<string, { track_input: boolean, power: boolean }>, config?: MqttConfig, button?: ButtonConfig, presence?: { report: (displayId: string, present: boolean | null) => void }, brightness?: { report: (displayId: string, lux: number) => void }, random?: () => number, lastSync?: () => Date | null, specialDay?: () => { name: string | null, person: string | null } | undefined, layouts?: LayoutSummary[], library?: Schedule[], chosen?: Record<string, string | null>, overrideDays?: (schedule: Schedule) => Record<string, string[]>, presenceIgnored?: (state: DisplayState, now: Date) => Date | null } = {}) {
  const displays = options.displays ?? ['hallway']
  const bus = createEventBus()
  const log = { info: vi.fn(), warn: vi.fn(), error: vi.fn() }
  const states = new Map(displays.map(id => [id, defaultDisplayState()]))
  const clients = new Map<string, FakeClient>()
  // The custom layouts, which a test changes in place and announces with `layouts.updated`.
  const library: LayoutSummary[] = options.layouts ?? []
  // The schedule library and each display's choice, which a test changes in place and announces with `schedules.updated` or `settings.updated`.
  const scheduleLibrary: Schedule[] = options.library ?? []
  const chosen: Record<string, string | null> = options.chosen ?? {}

  const control = {
    getState: vi.fn((displayId: string): DisplayState => {
      const state = states.get(displayId)
      if (!state) throw new Error(`Unknown display "${displayId}"`)
      return state
    }),
    weekStartOf: vi.fn((): 'monday' | 'sunday' => 'monday'),
    applyCommand: vi.fn((displayId: string, command: ControlCommand): DisplayState => {
      const next = reduceCommand(control.getState(displayId), command, { now: new Date(), timeZone: 'Europe/London', monthReturnMinutes: 15, weekStart: 'monday', photosConfigured: false, layouts: library })
      states.set(displayId, next)
      bus.emit('state.updated', { displayId, state: next })
      return next
    }),
  }
  const connect = vi.fn((url: string, clientOptions: IClientOptions) => {
    const client = new FakeClient(url, clientOptions)
    // The will's topic is wallcal/<display id>/availability.
    clients.set(clientOptions.will!.topic.split('/')[1]!, client)
    return client
  })

  const bridge = createMqttBridge({
    config: options.config ?? CONFIG,
    // The name is the id with a capital: hallway is "Hallway".
    displays: displays.map(id => ({ id, name: id.charAt(0).toUpperCase() + id.slice(1), monitor: options.monitors?.[id] })),
    lastSync: options.lastSync,
    specialDay: options.specialDay,
    layouts: () => library,
    schedules: () => scheduleLibrary,
    schedule: displayId => chosen[displayId] ?? null,
    overrideDays: options.overrideDays,
    presenceIgnored: options.presenceIgnored,
    timeZone: 'Europe/London',
    button: options.button,
    presence: options.presence,
    brightness: options.brightness,
    control,
    bus,
    connect,
    random: options.random ?? (() => 0.5),
    log,
  })
  bridges.push(bridge)

  const client = (id = 'hallway') => clients.get(id)!
  /** Every logged line, to look for what must never be there. */
  const logged = () => JSON.stringify([log.info.mock.calls, log.warn.mock.calls, log.error.mock.calls])
  return { bridge, bus, control, connect, log, client, logged, states, library, scheduleLibrary, chosen }
}

beforeEach(() => {
  vi.useFakeTimers({ now: START })
})

afterEach(async () => {
  await Promise.all(bridges.splice(0).map(bridge => bridge.stop()))
  vi.useRealTimers()
})

describe('reconnectDelayMs', () => {
  it('doubles from a second up to a minute', () => {
    expect([1, 2, 3, 4, 5, 6, 7, 20].map(failures => reconnectDelayMs(failures, 0.5) / SECOND)).toEqual([1, 2, 4, 8, 16, 32, 60, 60])
  })

  it('spreads each wait by 20 % either way, and never past the cap', () => {
    expect([reconnectDelayMs(1, 0), reconnectDelayMs(1, 1)]).toEqual([800, 1200])
    expect([reconnectDelayMs(4, 0), reconnectDelayMs(4, 1)]).toEqual([6400, 9600])
    expect([reconnectDelayMs(10, 0), reconnectDelayMs(10, 1)]).toEqual([48_000, MAX_RECONNECT_MS])
  })

  it('treats no failures like one', () => {
    expect(reconnectDelayMs(0, 0.5)).toBe(1000)
  })
})

describe('connecting', () => {
  it('opens one connection per display, named after the client id and the display, and sets the last will', () => {
    const { connect, client } = setup({ displays: ['hallway', 'kitchen'] })

    expect(connect).toHaveBeenCalledTimes(2)
    expect(client('hallway').url).toBe('mqtt://broker.local:1883')
    expect(client('hallway').options).toMatchObject({
      clientId: 'wallcal-hallway',
      username: 'wallcal',
      password: PASSWORD,
      clean: true,
      reconnectPeriod: 0,
      will: { topic: 'wallcal/hallway/availability', payload: 'offline', qos: 1, retain: true },
    })
    expect(client('kitchen').options).toMatchObject({
      clientId: 'wallcal-kitchen',
      will: { topic: 'wallcal/kitchen/availability', payload: 'offline', qos: 1, retain: true },
    })
  })

  it('sends no credentials when the config has none', () => {
    const { client } = setup({ config: { url: 'mqtts://broker.local', client_id: 'house', discovery: true, discovery_prefix: 'homeassistant' } })

    expect(client().options).toMatchObject({ clientId: 'house-hallway' })
    expect(client().options).not.toHaveProperty('username')
    expect(client().options).not.toHaveProperty('password')
  })

  it('reports each display as connecting, then connected', () => {
    const { bridge, client } = setup({ displays: ['hallway', 'kitchen'] })
    expect(bridge.status()).toEqual([
      { displayId: 'hallway', state: 'connecting', lastError: null, screenBackend: null },
      { displayId: 'kitchen', state: 'connecting', lastError: null, screenBackend: null },
    ])

    client('kitchen').up()

    expect(bridge.status().map(({ displayId, state }) => `${displayId} ${state}`)).toEqual(['hallway connecting', 'kitchen connected'])
  })

  it('says online first, then subscribes to every command topic and the button, presence and illuminance topics at QoS 1, then publishes all of the state and the Pi agent\'s screen request, retained at QoS 1', () => {
    const { client, log } = setup({ config: { ...CONFIG, discovery: false } })

    client().up()

    const [first, ...rest] = client().published
    expect(first).toEqual({ topic: 'wallcal/hallway/availability', payload: 'online', qos: 1, retain: true })
    expect(client().subscribed).toEqual([{ topics: OWN_TOPICS, qos: 1 }])
    expect(rest.map(message => message.topic)).toEqual([...STATE_TOPICS, ...SCHEDULE_STATES, PI_SCREEN_TOPIC, PI_SCREEN_ROUTE_TOPIC, 'pi/camera/ignored', LAYOUT_STATE_TOPIC, MONITOR_INPUT_TOPIC, SHARED_STATE_TOPIC, 'pi/screen/schedule'].map(suffix => `wallcal/hallway/${suffix}`))
    expect(rest.every(message => message.qos === 1 && message.retain)).toBe(true)
    expect(Object.fromEntries(rest.map(message => [message.topic.replace('wallcal/hallway/', ''), message.payload]))).toEqual({
      'view/state': 'month',
      'month/state': '2026-10',
      'week/state': '2026-10-26',
      'screen/state': 'on',
      'photo_source/state': 'immich',
      'brightness/state': '100',
      'auto_presence/state': 'ON',
      'auto_brightness/state': 'ON',
      'overlay/state': '',
      'pi/screen/set': 'on',
      'pi/screen/route': 'agent',
      'pi/camera/ignored': '{"until":null,"light_used":true}',
      'layout/state': 'Month',
      'monitor_input/state': 'unknown',
      'shared/state': 'OFF',
      'schedule/state': '',
      'schedule/paused/state': 'OFF',
      'schedule/step/state': '',
      'schedule/override/state': '',
      'pi/screen/schedule': JSON.stringify({ windows: [], generated_at: START.toISOString() }),
    })
    expect(log.info).toHaveBeenCalledWith('[mqtt] hallway: connected to mqtt://broker.local:1883')
  })

  it('says online, then the discovery configs, then the state, in that order', () => {
    const { client } = setup()

    client().up()

    const topics = client().published.map(message => message.topic)
    const configs = discoveryMessages({ prefix: 'homeassistant', display: { id: 'hallway', name: 'Hallway' }, displayCount: 1, layouts: PREMADE_NAMES }).map(message => message.topic)
    expect(topics).toEqual([
      'wallcal/hallway/availability',
      ...configs,
      ...[...STATE_TOPICS, ...SCHEDULE_STATES, PI_SCREEN_TOPIC, PI_SCREEN_ROUTE_TOPIC, 'pi/camera/ignored', LAYOUT_STATE_TOPIC, MONITOR_INPUT_TOPIC, SHARED_STATE_TOPIC, 'pi/screen/schedule'].map(suffix => `wallcal/hallway/${suffix}`),
    ])
  })

  it('does not wait for a broker: a bridge with nothing answering has only started connecting', () => {
    const { bridge, client, log } = setup()

    expect(client().published).toEqual([])
    expect(bridge.status()[0]!.state).toBe('connecting')
    expect(log.warn).not.toHaveBeenCalled()
  })

  it('warns about a subscription the broker refuses', () => {
    const { client, log } = setup()
    client().grant = topics => topics.map(topic => ({ topic, qos: topic.endsWith('/refresh') ? 128 : 1 }))

    client().up()

    expect(log.warn).toHaveBeenCalledWith('[mqtt] hallway: the broker refused the subscription to wallcal/hallway/refresh')
  })
})

describe('publishing the state', () => {
  it('publishes only the topics that changed', () => {
    const { client, control } = setup()
    client().up()
    client().clear()

    control.applyCommand('hallway', { type: 'set_view', view: 'agenda' })
    expect(client().published.map(({ topic, payload }) => [topic, payload])).toEqual([['wallcal/hallway/view/state', 'agenda'], ['wallcal/hallway/layout/state', 'Agenda']])

    client().clear()
    control.applyCommand('hallway', { type: 'set_brightness', brightness: 40 })
    control.applyCommand('hallway', { type: 'set_auto_presence', auto_presence: false })
    expect(client().published.map(({ topic, payload }) => [topic, payload])).toEqual([
      ['wallcal/hallway/brightness/state', '40'],
      ['wallcal/hallway/auto_presence/state', 'OFF'],
    ])
  })

  it('publishes nothing when the state did not change', () => {
    const { client, bus, states } = setup()
    client().up()
    client().clear()

    bus.emit('state.updated', { displayId: 'hallway', state: states.get('hallway')! })

    expect(client().published).toEqual([])
  })

  it('follows a display\'s own changes only', () => {
    const { client, control } = setup({ displays: ['hallway', 'kitchen'] })
    client('hallway').up()
    client('kitchen').up()
    client('hallway').clear()
    client('kitchen').clear()

    control.applyCommand('kitchen', { type: 'set_screen', screen: 'off' })

    expect(client('hallway').published).toEqual([])
    expect(client('kitchen').payloadsOn('wallcal/kitchen/screen/state')).toEqual(['off'])
  })

  it('publishes nothing while the connection is down, and everything once it is back', () => {
    const { client, control } = setup()
    client().up()
    client().down()
    client().clear()

    control.applyCommand('hallway', { type: 'set_view', view: 'photo' })
    expect(client().published).toEqual([])

    vi.advanceTimersByTime(SECOND)
    client().up()
    expect(client().payloadsOn('wallcal/hallway/availability')).toEqual(['online'])
    // Everything, not just the change: the broker may have lost it, and a new connection can't know.
    expect(client().published.filter(message => message.topic.endsWith('/state')).map(message => message.topic)).toEqual([...STATE_TOPICS, ...SCHEDULE_STATES, LAYOUT_STATE_TOPIC, MONITOR_INPUT_TOPIC, SHARED_STATE_TOPIC].map(suffix => `wallcal/hallway/${suffix}`))
    expect(client().payloadsOn('wallcal/hallway/view/state')).toEqual(['photo'])
  })

  it('sends a payload again that the broker never took', () => {
    const { client, control, log } = setup()
    client().up()
    client().clear()

    client().failNextPublish = new Error('Connection closed')
    control.applyCommand('hallway', { type: 'set_screen', screen: 'off' })
    expect(log.warn).toHaveBeenCalledWith('[mqtt] hallway: could not publish screen/state: Connection closed')

    // The next check finds the topic still different from what the broker has.
    vi.advanceTimersByTime(RECHECK_MS)
    expect(client().payloadsOn('wallcal/hallway/screen/state')).toEqual(['off', 'off'])
    vi.advanceTimersByTime(RECHECK_MS)
    expect(client().payloadsOn('wallcal/hallway/screen/state')).toEqual(['off', 'off'])
  })

  it('keeps going if the state cannot be read', () => {
    const { client, control, log, bus, states } = setup()
    client().up()
    client().clear()
    control.getState.mockImplementationOnce(() => { throw new Error('database closed') })

    bus.emit('state.updated', { displayId: 'hallway', state: states.get('hallway')! })

    expect(log.error).toHaveBeenCalledWith('[mqtt] hallway: could not read the state: database closed')
    expect(client().published).toEqual([])
  })

  it('publishes the overlay\'s text on overlay/state, and nothing when it is cleared', () => {
    const { client, control } = setup()
    client().up()
    client().clear()

    client().message('wallcal/hallway/overlay/set', '{"text":"Bins out tonight","icon":"trash","ttl":3600}')
    // The icon and the time left are not part of it, so a change to either alone publishes nothing.
    client().message('wallcal/hallway/overlay/set', '{"text":"Bins out tonight"}')
    client().message('wallcal/hallway/overlay/set', '')

    expect(control.applyCommand).toHaveBeenCalledTimes(3)
    expect(client().payloadsOn('wallcal/hallway/overlay/state')).toEqual(['Bins out tonight', ''])
    expect(client().published.filter(message => message.topic === 'wallcal/hallway/overlay/state').every(message => message.qos === 1 && message.retain)).toBe(true)
  })

  it('publishes an empty overlay/state when the overlay runs out', () => {
    const { client, control, bus, states } = setup()
    client().up()
    control.applyCommand('hallway', { type: 'set_overlay', overlay: { text: 'Back at 6', ttl: 600 } })
    expect(client().payloadsOn('wallcal/hallway/overlay/state')).toEqual(['', 'Back at 6'])

    // What the control service does when the timer fires.
    vi.advanceTimersByTime(600 * SECOND)
    const expired = expireState(states.get('hallway')!, { now: new Date(), timeZone: 'Europe/London', monthReturnMinutes: 15, weekStart: 'monday', photosConfigured: false, layouts: [] })
    states.set('hallway', expired)
    bus.emit('state.updated', { displayId: 'hallway', state: expired })

    expect(client().payloadsOn('wallcal/hallway/overlay/state')).toEqual(['', 'Back at 6', ''])
  })

  it('republishes month/state when the month rolls over, and only that', () => {
    vi.setSystemTime(new Date('2026-10-31T23:59:30Z'))
    const { client } = setup()
    client().up()
    expect(client().payloadsOn('wallcal/hallway/month/state')).toEqual(['2026-10'])
    client().clear()

    vi.advanceTimersByTime(RECHECK_MS)

    expect(client().published.map(({ topic, payload }) => [topic, payload])).toEqual([['wallcal/hallway/month/state', '2026-11']])
    client().clear()
    vi.advanceTimersByTime(RECHECK_MS)
    expect(client().published).toEqual([])
  })

  it('tells the Pi agent until when its camera is ignored, within a minute of the quiet hours starting and ending', () => {
    // Quiet for the ten minutes from 12:00:30, with nothing else happening.
    const from = START.getTime() + 30 * SECOND
    const end = new Date(from + 600 * SECOND)
    const { client } = setup({ presenceIgnored: (_, now) => now.getTime() >= from && now < end ? end : null })
    client().up()
    client().clear()

    vi.advanceTimersByTime(RECHECK_MS)
    expect(client().published).toEqual([{ topic: 'wallcal/hallway/pi/camera/ignored', payload: JSON.stringify({ until: end.toISOString(), light_used: true }), qos: 1, retain: true }])
    client().clear()
    vi.advanceTimersByTime(9 * RECHECK_MS)
    expect(client().published).toEqual([])
    vi.advanceTimersByTime(RECHECK_MS)
    expect(client().payloadsOn('wallcal/hallway/pi/camera/ignored')).toEqual(['{"until":null,"light_used":true}'])
  })

  it('republishes week/state when the week rolls over, and only that', () => {
    // 23:59:30 on Sunday 1 November: the week turns at midnight, the month does not.
    vi.setSystemTime(new Date('2026-11-01T23:59:30Z'))
    const { client } = setup()
    client().up()
    expect(client().payloadsOn('wallcal/hallway/week/state')).toEqual(['2026-10-26'])
    client().clear()

    vi.advanceTimersByTime(RECHECK_MS)

    expect(client().published.map(({ topic, payload }) => [topic, payload])).toEqual([['wallcal/hallway/week/state', '2026-11-02']])
  })

  it('follows the display\'s week start for week/state when it changes', () => {
    // Wednesday 28 October 2026.
    const { client, control } = setup()
    client().up()
    expect(client().payloadsOn('wallcal/hallway/week/state')).toEqual(['2026-10-26'])
    control.weekStartOf.mockReturnValue('sunday')
    client().clear()

    vi.advanceTimersByTime(RECHECK_MS)

    expect(client().published.map(({ topic, payload }) => [topic, payload])).toEqual([['wallcal/hallway/week/state', '2026-10-25']])
  })

  it('leaves a week that is pinned where it is when the calendar moves on', () => {
    vi.setSystemTime(new Date('2026-11-01T23:59:30Z'))
    const { client, control } = setup()
    client().up()
    control.applyCommand('hallway', { type: 'set_view', view: 'week' })
    control.applyCommand('hallway', { type: 'set_week', week: '2027-02-01' })
    client().clear()

    vi.advanceTimersByTime(RECHECK_MS)

    expect(client().published).toEqual([])
  })

  it('leaves a month that is pinned where it is when the calendar moves on', () => {
    vi.setSystemTime(new Date('2026-10-31T23:59:30Z'))
    const { client, control } = setup()
    client().up()
    control.applyCommand('hallway', { type: 'set_month', month: '2027-02' })
    client().clear()

    vi.advanceTimersByTime(RECHECK_MS)

    expect(client().published).toEqual([])
  })
})

describe('commands', () => {
  it('applies a command from a command topic to that display', () => {
    const { client, control } = setup({ displays: ['hallway', 'kitchen'] })
    client('kitchen').up()

    client('kitchen').message('wallcal/kitchen/view/set', 'agenda')
    client('kitchen').message('wallcal/kitchen/brightness/set', '50.0')
    client('kitchen').message('wallcal/kitchen/overlay/set', '{"text":"Bins out tonight","ttl":600}')

    expect(control.applyCommand.mock.calls).toEqual([
      ['kitchen', { type: 'set_view', view: 'agenda' }],
      ['kitchen', { type: 'set_brightness', brightness: 50 }],
      ['kitchen', { type: 'set_overlay', overlay: { text: 'Bins out tonight', ttl: 600 } }],
    ])
    expect(client('kitchen').payloadsOn('wallcal/kitchen/view/state')).toEqual(['month', 'agenda'])
  })

  it('warns about a payload it cannot use, naming the display and topic, and applies nothing', () => {
    const { client, control, log } = setup()
    client().up()

    client().message('wallcal/hallway/brightness/set', '101')
    client().message('wallcal/hallway/view/set', 'Month')

    expect(control.applyCommand).not.toHaveBeenCalled()
    expect(log.warn).toHaveBeenCalledTimes(2)
    expect(log.warn.mock.calls[0]![0]).toMatch(/^\[mqtt\] hallway: ignored a message: brightness\/set: .*101/)
    expect(log.warn.mock.calls[1]![0]).toMatch(/^\[mqtt\] hallway: ignored a message: view\/set: .*"Month"/)
  })

  it('ignores a retained message on a command topic, with a warning', () => {
    const { client, control, log } = setup()
    client().up()

    client().message('wallcal/hallway/view/set', 'agenda', true)

    expect(control.applyCommand).not.toHaveBeenCalled()
    expect(log.warn).toHaveBeenCalledTimes(1)
    expect(log.warn.mock.calls[0]![0]).toContain('ignored the retained message on wallcal/hallway/view/set')
  })

  it('ignores topics that are not its command topics, and other displays\' topics', () => {
    const { client, control, log } = setup()
    client().up()

    client().message('wallcal/hallway/view/state', 'agenda')
    client().message('wallcal/hallway/pi/screen/set', 'off')
    client().message('wallcal/kitchen/view/set', 'agenda')
    client().message('other/hallway/view/set', 'agenda')

    expect(control.applyCommand).not.toHaveBeenCalled()
    expect(log.warn).not.toHaveBeenCalled()
  })

  it('logs a command the control refuses, and carries on', () => {
    const { client, control, log } = setup()
    client().up()
    control.applyCommand.mockImplementationOnce(() => { throw new Error('database is locked') })

    expect(() => client().message('wallcal/hallway/screen/set', 'off')).not.toThrow()
    client().message('wallcal/hallway/screen/set', 'off')

    expect(log.error).toHaveBeenCalledWith('[mqtt] hallway: could not apply the command from screen/set: database is locked')
    expect(control.applyCommand).toHaveBeenCalledTimes(2)
  })
})

describe('the Pi agent\'s button', () => {
  const BUTTON = 'wallcal/hallway/pi/button'

  it('subscribes to the display\'s button topic, in the same call as the command topics', () => {
    const { client } = setup({ config: { ...CONFIG, discovery: false } })

    client().up()

    expect(client().subscribed).toHaveLength(1)
    expect(client().subscribed[0]!.topics).toContain(BUTTON)
    expect(client().subscribed[0]!.qos).toBe(1)
  })

  it('does what the default mapping says for each gesture: next view, toggle the photo, and nothing for the long press', () => {
    const { client, control, log } = setup()
    client().up()

    client().message(BUTTON, 'single')
    client().message(BUTTON, 'double')
    client().message(BUTTON, 'long')

    expect(control.applyCommand.mock.calls).toEqual([
      ['hallway', { type: 'next_view' }],
      ['hallway', { type: 'toggle_photo' }],
    ])
    expect(client().payloadsOn('wallcal/hallway/view/state')).toEqual(['month', 'agenda', 'photo'])
    expect(log.warn).not.toHaveBeenCalled()
  })

  it('follows the mapping from the config', () => {
    const { client, control } = setup({ button: { single: 'refresh', double: 'next_photo', long: 'this_month' } })
    client().up()

    client().message(BUTTON, 'single')
    client().message(BUTTON, 'double')
    client().message(BUTTON, 'long')

    expect(control.applyCommand.mock.calls).toEqual([
      ['hallway', { type: 'refresh' }],
      ['hallway', { type: 'photo_next' }],
      ['hallway', { type: 'set_month', month: 'current' }],
    ])
  })

  it('turns the screen to the opposite of what it is now for toggle_screen', () => {
    const { client, control } = setup({ button: { single: 'next_view', double: 'toggle_photo', long: 'toggle_screen' } })
    client().up()

    client().message(BUTTON, 'long')
    client().message(BUTTON, 'long')

    expect(control.applyCommand.mock.calls).toEqual([
      ['hallway', { type: 'set_screen', screen: 'off' }],
      ['hallway', { type: 'set_screen', screen: 'on' }],
    ])
    expect(client().payloadsOn('wallcal/hallway/screen/state')).toEqual(['on', 'off', 'on'])
    expect(client().payloadsOn('wallcal/hallway/pi/screen/set')).toEqual(['on', 'off', 'on'])
  })

  it('applies nothing for ha or none, and does not log them', () => {
    const { client, control, log } = setup({ button: { single: 'ha', double: 'none', long: 'ha' } })
    client().up()

    client().message(BUTTON, 'single')
    client().message(BUTTON, 'double')
    client().message(BUTTON, 'long')

    expect(control.applyCommand).not.toHaveBeenCalled()
    expect(log.warn).not.toHaveBeenCalled()
    expect(log.error).not.toHaveBeenCalled()
  })

  it('ignores a retained press, with a warning', () => {
    const { client, control, log } = setup()
    client().up()

    client().message(BUTTON, 'single', true)

    expect(control.applyCommand).not.toHaveBeenCalled()
    expect(log.warn).toHaveBeenCalledTimes(1)
    expect(log.warn.mock.calls[0]![0]).toContain('ignored the retained message on wallcal/hallway/pi/button')
  })

  it('warns about a payload that is not a gesture, quoting it, and applies nothing', () => {
    const { client, control, log } = setup()
    client().up()

    client().message(BUTTON, 'Single')
    client().message(BUTTON, 'triple')
    client().message(BUTTON, '')
    client().message(BUTTON, `long${'x'.repeat(100)}\n`)

    expect(control.applyCommand).not.toHaveBeenCalled()
    expect(log.warn.mock.calls.map(call => call[0])).toEqual([
      '[mqtt] hallway: ignored a message: pi/button: must be single, double or long (got "Single")',
      '[mqtt] hallway: ignored a message: pi/button: must be single, double or long (got "triple")',
      '[mqtt] hallway: ignored a message: pi/button: must be single, double or long (got "")',
      `[mqtt] hallway: ignored a message: pi/button: must be single, double or long (got "long${'x'.repeat(56)}…")`,
    ])
  })

  it('acts only on its own display\'s button', () => {
    const { client, control, log } = setup({ displays: ['hallway', 'kitchen'] })
    client('hallway').up()
    client('kitchen').up()

    client('hallway').message('wallcal/kitchen/pi/button', 'single')
    client('hallway').message('wallcal/kitchen/pi/button', 'nonsense')
    client('kitchen').message('wallcal/kitchen/pi/button', 'single')

    expect(control.applyCommand.mock.calls).toEqual([['kitchen', { type: 'next_view' }]])
    expect(log.warn).not.toHaveBeenCalled()
  })

  it('logs a press it cannot apply, and carries on', () => {
    const { client, control, log } = setup()
    client().up()
    control.applyCommand.mockImplementationOnce(() => { throw new Error('database is locked') })

    expect(() => client().message(BUTTON, 'single')).not.toThrow()
    client().message(BUTTON, 'single')

    expect(log.error).toHaveBeenCalledWith('[mqtt] hallway: could not apply the single press of the button: database is locked')
    expect(control.applyCommand).toHaveBeenCalledTimes(2)
  })

  it('logs a state it cannot read, and applies nothing', () => {
    const { client, control, log } = setup({ button: { single: 'toggle_screen', double: 'toggle_photo', long: 'ha' } })
    client().up()
    control.getState.mockImplementationOnce(() => { throw new Error('no such display') })

    expect(() => client().message(BUTTON, 'single')).not.toThrow()

    expect(log.error).toHaveBeenCalledWith('[mqtt] hallway: could not apply the single press of the button: no such display')
    expect(control.applyCommand).not.toHaveBeenCalled()
  })
})

const DETAIL = JSON.stringify({
  state: 'ON',
  mode: 'confirm',
  reason: 'radar at 2.1 m, confirmed by camera: 1 person',
  failed: false,
  inputs: {
    radar: { present: true, healthy: true, blind: false, ghosts: 0, distance_m: 2.1 },
    camera: { present: true, healthy: true, blind: false, ghosts: 0, people: 1, motion: 0.25 },
  },
})

describe('what the Pi agent says about presence, for the API', () => {
  const PRESENCE = 'wallcal/hallway/pi/presence'
  const DETAIL_TOPIC = `wallcal/hallway/${PI_PRESENCE_DETAIL_TOPIC}`
  const CAMERA_STATE = `wallcal/hallway/${PI_CAMERA_STATE_TOPIC}`
  const CAMERA_SET = `wallcal/hallway/${PI_CAMERA_SET_TOPIC}`
  const NOTHING = { present: null, camera: null, detail: null }

  it('subscribes to the detail and the camera state, in the same call as the other topics', () => {
    const { client } = setup({ config: { ...CONFIG, discovery: false } })

    client().up()

    expect(client().subscribed).toHaveLength(1)
    expect(client().subscribed[0]!.topics).toEqual(expect.arrayContaining([DETAIL_TOPIC, CAMERA_STATE]))
  })

  it('knows nothing for a display it has not heard from, and for one it does not have', () => {
    const { bridge, client } = setup()
    client().up()

    expect(bridge.presence('hallway')).toEqual(NOTHING)
    expect(bridge.presence('nowhere')).toEqual(NOTHING)
  })

  it('keeps the presence, the camera and the detail, with the detail\'s age counted from when it arrived', () => {
    const report = vi.fn()
    const { bridge, client } = setup({ presence: { report } })
    client().up()

    client().message(PRESENCE, 'ON', true)
    client().message(CAMERA_STATE, 'OFF', true)
    client().message(DETAIL_TOPIC, DETAIL)
    vi.advanceTimersByTime(12_900)

    expect(report).toHaveBeenCalledWith('hallway', true)
    const status = bridge.presence('hallway')
    expect(status.present).toBe(true)
    expect(status.camera).toBe('off')
    expect(status.detail).toMatchObject({ state: 'ON', mode: 'confirm', failed: false, age_seconds: 12 })
    expect(status.detail!.inputs.map(input => input.id)).toEqual(['radar', 'camera'])
    expect(status.detail!.inputs[0]).toMatchObject({ id: 'radar', present: true, distance_m: 2.1 })
  })

  it('follows each message, an empty presence or camera state clearing what it said', () => {
    const { bridge, client, log } = setup()
    client().up()
    client().message(PRESENCE, 'ON', true)
    client().message(CAMERA_STATE, 'ON', true)

    client().message(PRESENCE, 'OFF', true)
    client().message(CAMERA_STATE, 'OFF', true)
    expect(bridge.presence('hallway')).toMatchObject({ present: false, camera: 'off' })

    client().message(PRESENCE, '', true)
    client().message(CAMERA_STATE, '', true)
    expect(bridge.presence('hallway')).toEqual(NOTHING)
    expect(log.warn).not.toHaveBeenCalled()
  })

  it('warns about a detail or camera state that is not valid, and keeps what it had', () => {
    const { bridge, client, log } = setup()
    client().up()
    client().message(CAMERA_STATE, 'ON', true)
    client().message(DETAIL_TOPIC, DETAIL)

    client().message(DETAIL_TOPIC, 'not json')
    client().message(DETAIL_TOPIC, JSON.stringify({ ...JSON.parse(DETAIL), extra: 1 }))
    client().message(CAMERA_STATE, 'on', true)

    expect(log.warn.mock.calls.map(call => call[0])).toEqual([
      '[mqtt] hallway: ignored a message: pi/presence/detail: must be a JSON object as the contract describes (got "not json")',
      expect.stringContaining('ignored a message: pi/presence/detail: must be a JSON object'),
      '[mqtt] hallway: ignored a message: pi/camera/state: must be ON or OFF (got "on")',
    ])
    expect(bridge.presence('hallway').camera).toBe('on')
    expect(bridge.presence('hallway').detail).toMatchObject({ state: 'ON', reason: 'radar at 2.1 m, confirmed by camera: 1 person' })
  })

  it('ignores a retained detail with a warning, as it is old news', () => {
    const { bridge, client, log } = setup()
    client().up()

    client().message(DETAIL_TOPIC, DETAIL, true)

    expect(bridge.presence('hallway').detail).toBeNull()
    expect(log.warn).toHaveBeenCalledTimes(1)
    expect(log.warn.mock.calls[0]![0]).toContain('ignored the retained message on wallcal/hallway/pi/presence/detail')
  })

  it('keeps the detail and the camera when the connection drops and comes back', () => {
    const { bridge, client } = setup()
    client().up()
    client().message(CAMERA_STATE, 'ON', true)
    client().message(DETAIL_TOPIC, DETAIL)

    client().down()
    vi.advanceTimersByTime(MAX_RECONNECT_MS)
    client().up()

    expect(bridge.presence('hallway')).toMatchObject({ camera: 'on', detail: { state: 'ON' } })
  })

  it('keeps each display\'s own, and ignores another display\'s topics', () => {
    const { bridge, client } = setup({ displays: ['hallway', 'kitchen'] })
    client('hallway').up()
    client('kitchen').up()

    client('hallway').message('wallcal/kitchen/pi/camera/state', 'ON', true)
    client('kitchen').message('wallcal/kitchen/pi/camera/state', 'OFF', true)

    expect(bridge.presence('hallway').camera).toBeNull()
    expect(bridge.presence('kitchen').camera).toBe('off')
  })

  it('sends ON or OFF on pi/camera/set at QoS 1, not retained, while the display is connected', () => {
    const { bridge, client, log } = setup()
    client().up()
    client().clear()

    expect(bridge.setCamera('hallway', false)).toBe(true)
    expect(bridge.setCamera('hallway', true)).toBe(true)

    expect(client().published).toEqual([
      { topic: CAMERA_SET, payload: 'OFF', qos: 1, retain: false },
      { topic: CAMERA_SET, payload: 'ON', qos: 1, retain: false },
    ])
    expect(log.info).toHaveBeenCalledWith('[mqtt] hallway: asked the Pi agent to switch the camera off')
  })

  it('sends nothing when the display is not connected, is not one of its own, or the bridge has stopped', async () => {
    const { bridge, client } = setup()
    expect(bridge.isConnected('hallway')).toBe(false)
    expect(bridge.setCamera('hallway', true)).toBe(false)
    client().up()
    expect(bridge.isConnected('hallway')).toBe(true)
    expect(bridge.isConnected('nowhere')).toBe(false)
    expect(bridge.setCamera('nowhere', true)).toBe(false)
    client().down()
    expect(bridge.setCamera('hallway', true)).toBe(false)
    client().connected = true
    client().emit('connect')
    client().clear()

    await bridge.stop()

    expect(bridge.setCamera('hallway', true)).toBe(false)
    expect(client().published.filter(message => message.topic === CAMERA_SET)).toEqual([])
  })

  it('switches the camera when the bus says so, and warns when it cannot', () => {
    const { bus, client, log } = setup()
    bus.emit('presence_camera.set', { displayId: 'hallway', on: true })
    expect(log.warn).toHaveBeenCalledWith('[mqtt] hallway: could not switch the camera on: MQTT is not connected')

    client().up()
    client().clear()
    bus.emit('presence_camera.set', { displayId: 'hallway', on: false })

    expect(client().published).toEqual([{ topic: CAMERA_SET, payload: 'OFF', qos: 1, retain: false }])
    expect(log.warn).toHaveBeenCalledTimes(1)
  })

  it('stops listening to the bus when it stops', async () => {
    const { bridge, bus, client, log } = setup()
    client().up()
    client().clear()

    await bridge.stop()
    log.warn.mockClear()
    bus.emit('presence_camera.set', { displayId: 'hallway', on: true })

    expect(client().published.filter(message => message.topic === CAMERA_SET)).toEqual([])
    expect(log.warn).not.toHaveBeenCalled()
  })
})

describe('the Pi\'s console', () => {
  const KIOSK_SET = `wallcal/hallway/${PI_KIOSK_SET_TOPIC}`

  it('sends console or kiosk on pi/kiosk/set at QoS 1, not retained, while the display is connected', () => {
    const { bridge, client, log } = setup()
    client().up()
    client().clear()

    expect(bridge.setKiosk('hallway', 'console')).toBe(true)
    expect(bridge.setKiosk('hallway', 'kiosk')).toBe(true)

    expect(client().published).toEqual([
      { topic: KIOSK_SET, payload: 'console', qos: 1, retain: false },
      { topic: KIOSK_SET, payload: 'kiosk', qos: 1, retain: false },
    ])
    expect(log.info).toHaveBeenCalledWith('[mqtt] hallway: asked the Pi for the console')
  })

  it('sends nothing when the display is not connected, is not one of its own, or the bridge has stopped', async () => {
    const { bridge, client } = setup()
    expect(bridge.setKiosk('hallway', 'console')).toBe(false)
    client().up()
    expect(bridge.setKiosk('nowhere', 'console')).toBe(false)
    client().down()
    expect(bridge.setKiosk('hallway', 'console')).toBe(false)
    client().connected = true
    client().emit('connect')
    client().clear()

    await bridge.stop()

    expect(bridge.setKiosk('hallway', 'console')).toBe(false)
    expect(client().published.filter(message => message.topic === KIOSK_SET)).toEqual([])
  })

  it('asks when the bus says so, warns when it cannot, and stops listening when it stops', async () => {
    const { bridge, bus, client, log } = setup()
    bus.emit('kiosk.set', { displayId: 'hallway', mode: 'console' })
    expect(log.warn).toHaveBeenCalledWith('[mqtt] hallway: could not ask the Pi for the console: MQTT is not connected')

    client().up()
    client().clear()
    bus.emit('kiosk.set', { displayId: 'hallway', mode: 'kiosk' })
    expect(client().published).toEqual([{ topic: KIOSK_SET, payload: 'kiosk', qos: 1, retain: false }])
    expect(log.warn).toHaveBeenCalledTimes(1)

    client().clear()
    await bridge.stop()
    log.warn.mockClear()
    bus.emit('kiosk.set', { displayId: 'hallway', mode: 'console' })
    expect(client().published.filter(message => message.topic === KIOSK_SET)).toEqual([])
    expect(log.warn).not.toHaveBeenCalled()
  })
})

describe('showing the wall', () => {
  const SCREEN_SET = `wallcal/hallway/${PI_SCREEN_TOPIC}`
  const INPUT = `wallcal/hallway/${PI_SCREEN_INPUT_TOPIC}`
  const MONITOR_STATE = 'wallcal/hallway/monitor_input/state'

  it('sends WALL on pi/screen/set, not retained, when asked', () => {
    const { bridge, client, log } = setup()
    client().up()
    client().clear()

    expect(bridge.showWall('hallway')).toBe(true)

    expect(client().published).toEqual([{ topic: SCREEN_SET, payload: 'WALL', qos: 1, retain: false }])
    expect(log.info).toHaveBeenCalledWith('[mqtt] hallway: asked the Pi agent to switch the monitor to the wall')
  })

  it('does not touch the retained on or off, and leaves the dedupe of it alone', () => {
    const { bridge, bus, client, control, states } = setup()
    client().up()
    expect(client().payloadsOn(SCREEN_SET)).toEqual(['on'])
    client().clear()

    bridge.showWall('hallway')
    // The screen state has not changed, and a state publish must not send `on` again, nor skip a later change.
    bus.emit('state.updated', { displayId: 'hallway', state: states.get('hallway')! })
    expect(client().payloadsOn(SCREEN_SET)).toEqual(['WALL'])

    client().clear()
    control.applyCommand('hallway', { type: 'set_screen', screen: 'off' })
    expect(client().published.filter(message => message.topic === SCREEN_SET)).toEqual([{ topic: SCREEN_SET, payload: 'off', qos: 1, retain: true }])
  })

  it('says it could not, and sends nothing, when the connection is not up, the display is not one of its own or it has stopped', async () => {
    const { bridge, client } = setup()
    expect(bridge.showWall('hallway')).toBe(false)
    expect(bridge.showWall('attic')).toBe(false)

    client().up()
    client().down()
    expect(bridge.showWall('hallway')).toBe(false)
    client().connected = true
    client().emit('connect')
    client().clear()

    await bridge.stop()

    expect(bridge.showWall('hallway')).toBe(false)
    expect(client().payloadsOn(SCREEN_SET)).toEqual([])
  })

  it('shows the wall when the bus says so, and warns when it cannot', () => {
    const { bus, client, log } = setup()
    bus.emit('wall.show', { displayId: 'hallway' })
    expect(log.warn).toHaveBeenCalledWith('[mqtt] hallway: could not switch the monitor to the wall: MQTT is not connected')

    client().up()
    client().clear()
    bus.emit('wall.show', { displayId: 'hallway' })

    expect(client().published).toEqual([{ topic: SCREEN_SET, payload: 'WALL', qos: 1, retain: false }])
    expect(log.warn).toHaveBeenCalledTimes(1)
  })

  it('leaves wall.show to Home Assistant for a display with a monitor block, without a warning', () => {
    const { bus, client, log } = setup({ displays: ['hallway', 'kitchen'], monitors: { kitchen: { track_input: true, power: false } } })
    client('hallway').up()
    client('kitchen').up()
    client('hallway').clear()
    client('kitchen').clear()

    bus.emit('wall.show', { displayId: 'kitchen' })
    expect(client('kitchen').payloadsOn(`wallcal/kitchen/${PI_SCREEN_TOPIC}`)).toEqual([])
    expect(log.warn).not.toHaveBeenCalled()

    // Another display, with no monitor block, still goes through the Pi agent.
    bus.emit('wall.show', { displayId: 'hallway' })
    expect(client('hallway').payloadsOn(SCREEN_SET)).toEqual(['WALL'])
  })

  it('does not warn about a monitored display whose connection is down', () => {
    const { bus, log } = setup({ monitors: { hallway: { track_input: false, power: false } } })

    bus.emit('wall.show', { displayId: 'hallway' })

    expect(log.warn).not.toHaveBeenCalled()
  })

  it('stops listening to the bus when it stops', async () => {
    const { bridge, bus, client, log } = setup()
    client().up()
    client().clear()

    await bridge.stop()
    log.warn.mockClear()
    bus.emit('wall.show', { displayId: 'hallway' })

    expect(client().payloadsOn(SCREEN_SET)).toEqual([])
    expect(log.warn).not.toHaveBeenCalled()
  })

  it('publishes monitor_input/state retained: unknown until the monitor says, then what it says', () => {
    const { client, control } = setup()
    client().up()
    expect(client().published.filter(message => message.topic === MONITOR_STATE)).toEqual([{ topic: MONITOR_STATE, payload: 'unknown', qos: 1, retain: true }])

    client().clear()
    control.applyCommand('hallway', { type: 'monitor_input', input: 'other' })
    expect(client().published).toEqual([{ topic: MONITOR_STATE, payload: 'other', qos: 1, retain: true }])

    client().clear()
    control.applyCommand('hallway', { type: 'monitor_input', input: 'wall' })
    expect(client().payloadsOn(MONITOR_STATE)).toEqual(['wall'])
  })

  it('keeps what the Pi agent says about the input, retained or not', () => {
    const { client, control, log } = setup()
    client().up()

    client().message(INPUT, 'other', true)
    expect(control.applyCommand).toHaveBeenLastCalledWith('hallway', { type: 'monitor_input', input: 'other', app: null })
    expect(control.getState('hallway')).toMatchObject({ monitor_input: 'other', monitor_app: null })

    client().message(INPUT, 'wall')
    expect(control.getState('hallway').monitor_input).toBe('wall')
    expect(log.warn).not.toHaveBeenCalled()
  })

  it('takes an empty retained message as the input being cleared, without a warning', () => {
    const { client, control, log } = setup()
    client().up()
    client().message(INPUT, 'other', true)

    client().message(INPUT, '', true)

    expect(control.getState('hallway').monitor_input).toBeNull()
    expect(log.warn).not.toHaveBeenCalled()
  })

  it.each(['WALL', 'unknown', 'hdmi2', 'wall '])('warns about the payload %j and keeps the last input', (payload) => {
    const { client, control, log } = setup()
    client().up()
    client().message(INPUT, 'other', true)
    control.applyCommand.mockClear()

    client().message(INPUT, payload, true)

    expect(control.applyCommand).not.toHaveBeenCalled()
    expect(control.getState('hallway').monitor_input).toBe('other')
    expect(log.warn).toHaveBeenCalledTimes(1)
    expect(log.warn.mock.calls[0]![0]).toContain('pi/screen/input: must be wall or other')
  })

  it('ignores pi/screen/input for a display whose monitor tracks the input, and says so once, not as a warning', () => {
    const { client, control, log } = setup({ monitors: { hallway: { track_input: true, power: false } } })
    client().up()

    client().message(INPUT, 'other', true)
    client().message(INPUT, 'wall')
    client().message(INPUT, 'nonsense')

    expect(control.applyCommand).not.toHaveBeenCalled()
    expect(control.getState('hallway').monitor_input).toBeNull()
    expect(log.warn).not.toHaveBeenCalled()
    expect(log.info.mock.calls.filter(([line]) => String(line).includes('ignoring pi/screen/input'))).toHaveLength(1)
  })

  it('still takes pi/screen/input for a monitor that does not track the input', () => {
    const { client, control } = setup({ monitors: { hallway: { track_input: false, power: false } } })
    client().up()

    client().message(INPUT, 'other', true)

    expect(control.getState('hallway').monitor_input).toBe('other')
  })

  it('does not apply another display\'s input', () => {
    const { client, control } = setup({ displays: ['hallway', 'kitchen'] })
    client('hallway').up()
    client('kitchen').up()

    client('kitchen').message('wallcal/kitchen/pi/screen/input', 'other', true)

    expect(control.getState('kitchen').monitor_input).toBe('other')
    expect(control.getState('hallway').monitor_input).toBeNull()
  })

  it('takes show_wall as a command from Home Assistant\'s button, whatever the payload', () => {
    const { client, control } = setup()
    client().up()

    client().message('wallcal/hallway/show_wall', '')
    client().message('wallcal/hallway/show_wall', 'PRESS')

    expect(control.applyCommand.mock.calls).toEqual([['hallway', { type: 'show_wall' }], ['hallway', { type: 'show_wall' }]])
  })
})

describe('the Pi agent\'s presence', () => {
  const PRESENCE = 'wallcal/hallway/pi/presence'

  it('subscribes to the display\'s presence topic, in the same call as the command topics', () => {
    const { client } = setup({ config: { ...CONFIG, discovery: false } })

    client().up()

    expect(client().subscribed).toHaveLength(1)
    expect(client().subscribed[0]!.topics).toContain(PRESENCE)
    expect(client().subscribed[0]!.qos).toBe(1)
  })

  it('reports ON as someone there and OFF as nobody, for the display it came for', () => {
    const report = vi.fn()
    const { client, log } = setup({ presence: { report } })
    client().up()

    client().message(PRESENCE, 'ON')
    client().message(PRESENCE, 'OFF')

    expect(report.mock.calls).toEqual([['hallway', true], ['hallway', false]])
    expect(log.warn).not.toHaveBeenCalled()
  })

  it('takes a retained message, which is how it learns the state at connect', () => {
    const report = vi.fn()
    const { client, log } = setup({ presence: { report } })
    client().up()

    client().message(PRESENCE, 'ON', true)

    expect(report.mock.calls).toEqual([['hallway', true]])
    expect(log.warn).not.toHaveBeenCalled()
  })

  it('reports an empty payload (the retained message cleared) as not known, without a warning', () => {
    const report = vi.fn()
    const { client, log } = setup({ presence: { report } })
    client().up()

    client().message(PRESENCE, '', true)

    expect(report.mock.calls).toEqual([['hallway', null]])
    expect(log.warn).not.toHaveBeenCalled()
  })

  it('warns about any other payload, quoting it, and reports nothing', () => {
    const report = vi.fn()
    const { client, log } = setup({ presence: { report } })
    client().up()

    client().message(PRESENCE, 'on')
    client().message(PRESENCE, 'true')
    client().message(PRESENCE, ' ')
    client().message(PRESENCE, `ON${'x'.repeat(100)}\n`, true)

    expect(report).not.toHaveBeenCalled()
    expect(log.warn.mock.calls.map(call => call[0])).toEqual([
      '[mqtt] hallway: ignored a message: pi/presence: must be ON or OFF (got "on")',
      '[mqtt] hallway: ignored a message: pi/presence: must be ON or OFF (got "true")',
      '[mqtt] hallway: ignored a message: pi/presence: must be ON or OFF (got " ")',
      `[mqtt] hallway: ignored a message: pi/presence: must be ON or OFF (got "ON${'x'.repeat(58)}…")`,
    ])
  })

  it('reports only its own display\'s presence', () => {
    const report = vi.fn()
    const { client, log } = setup({ displays: ['hallway', 'kitchen'], presence: { report } })
    client('hallway').up()
    client('kitchen').up()

    client('hallway').message('wallcal/kitchen/pi/presence', 'ON')
    client('hallway').message('wallcal/kitchen/pi/presence', 'nonsense')
    client('kitchen').message('wallcal/kitchen/pi/presence', 'ON')

    expect(report.mock.calls).toEqual([['kitchen', true]])
    expect(log.warn).not.toHaveBeenCalled()
  })

  it('logs a report that fails, and carries on', () => {
    const report = vi.fn()
    const { client, log } = setup({ presence: { report } })
    client().up()
    report.mockImplementationOnce(() => { throw new Error('database is locked') })

    expect(() => client().message(PRESENCE, 'ON')).not.toThrow()
    client().message(PRESENCE, 'OFF')

    expect(log.error).toHaveBeenCalledWith('[mqtt] hallway: could not act on the presence: database is locked')
    expect(report).toHaveBeenCalledTimes(2)
  })

  it('is read, and ignored, without a policy to tell', () => {
    const { client, control, log } = setup()
    client().up()

    expect(() => client().message(PRESENCE, 'ON')).not.toThrow()

    expect(control.applyCommand).not.toHaveBeenCalled()
    expect(log.warn).not.toHaveBeenCalled()
  })
})

describe('the Pi agent\'s light sensor', () => {
  const ILLUMINANCE = 'wallcal/hallway/pi/illuminance'

  it('subscribes to the display\'s illuminance topic, in the same call as the command topics', () => {
    const { client } = setup({ config: { ...CONFIG, discovery: false } })

    client().up()

    expect(client().subscribed).toHaveLength(1)
    expect(client().subscribed[0]!.topics).toContain(ILLUMINANCE)
    expect(client().subscribed[0]!.qos).toBe(1)
  })

  it('reports each reading as a number of lux, for the display it came for', () => {
    const report = vi.fn()
    const { client, log } = setup({ brightness: { report } })
    client().up()

    client().message(ILLUMINANCE, '0')
    client().message(ILLUMINANCE, '12.5')
    client().message(ILLUMINANCE, '430')

    expect(report.mock.calls).toEqual([['hallway', 0], ['hallway', 12.5], ['hallway', 430]])
    expect(log.warn).not.toHaveBeenCalled()
  })

  it('ignores a retained message, with a warning: a reading is not a state, so a retained one is stale', () => {
    const report = vi.fn()
    const { client, log } = setup({ brightness: { report } })
    client().up()

    client().message(ILLUMINANCE, '12.5', true)

    expect(report).not.toHaveBeenCalled()
    expect(log.warn).toHaveBeenCalledTimes(1)
    expect(log.warn.mock.calls[0]![0]).toContain('ignored the retained message on wallcal/hallway/pi/illuminance')
  })

  it('ignores an empty payload, without a warning', () => {
    const report = vi.fn()
    const { client, log } = setup({ brightness: { report } })
    client().up()

    client().message(ILLUMINANCE, '')

    expect(report).not.toHaveBeenCalled()
    expect(log.warn).not.toHaveBeenCalled()
  })

  it('warns about any other payload, quoting it, and reports nothing', () => {
    const report = vi.fn()
    const { client, log } = setup({ brightness: { report } })
    client().up()

    client().message(ILLUMINANCE, '-1')
    client().message(ILLUMINANCE, 'bright')
    client().message(ILLUMINANCE, '1e3')
    client().message(ILLUMINANCE, ' ')
    client().message(ILLUMINANCE, `1${'9'.repeat(100)}\n`)

    expect(report).not.toHaveBeenCalled()
    expect(log.warn.mock.calls.map(call => call[0])).toEqual([
      '[mqtt] hallway: ignored a message: pi/illuminance: must be a number of lux such as 12.5 (got "-1")',
      '[mqtt] hallway: ignored a message: pi/illuminance: must be a number of lux such as 12.5 (got "bright")',
      '[mqtt] hallway: ignored a message: pi/illuminance: must be a number of lux such as 12.5 (got "1e3")',
      '[mqtt] hallway: ignored a message: pi/illuminance: must be a number of lux such as 12.5 (got " ")',
      `[mqtt] hallway: ignored a message: pi/illuminance: must be a number of lux such as 12.5 (got "1${'9'.repeat(59)}…")`,
    ])
  })

  it('reports only its own display\'s readings', () => {
    const report = vi.fn()
    const { client, log } = setup({ displays: ['hallway', 'kitchen'], brightness: { report } })
    client('hallway').up()
    client('kitchen').up()

    client('hallway').message('wallcal/kitchen/pi/illuminance', '40')
    client('hallway').message('wallcal/kitchen/pi/illuminance', 'nonsense')
    client('kitchen').message('wallcal/kitchen/pi/illuminance', '40')

    expect(report.mock.calls).toEqual([['kitchen', 40]])
    expect(log.warn).not.toHaveBeenCalled()
  })

  it('logs a report that fails, and carries on', () => {
    const report = vi.fn()
    const { client, log } = setup({ brightness: { report } })
    client().up()
    report.mockImplementationOnce(() => { throw new Error('database is locked') })

    expect(() => client().message(ILLUMINANCE, '12.5')).not.toThrow()
    client().message(ILLUMINANCE, '13')

    expect(log.error).toHaveBeenCalledWith('[mqtt] hallway: could not act on the light reading: database is locked')
    expect(report).toHaveBeenCalledTimes(2)
  })

  it('is read, and ignored, without a policy to tell', () => {
    const { client, control, log } = setup()
    client().up()

    expect(() => client().message(ILLUMINANCE, '12.5')).not.toThrow()

    expect(control.applyCommand).not.toHaveBeenCalled()
    expect(log.warn).not.toHaveBeenCalled()
  })
})

describe('Home Assistant discovery', () => {
  const messagesFor = (id: string, name: string, displayCount = 1, prefix = 'homeassistant') => discoveryMessages({ prefix, display: { id, name }, displayCount, layouts: PREMADE_NAMES })
  /** What was published that is a discovery config, not a `wallcal/` topic. */
  const configsIn = (client: FakeClient) => client.published.filter(message => !message.topic.startsWith('wallcal/'))

  it('publishes every config on connect, retained at QoS 1', () => {
    const { client } = setup()

    client().up()

    const expected = messagesFor('hallway', 'Hallway')
    expect(expected.length).toBeGreaterThan(0)
    expect(configsIn(client())).toEqual(expected.map(message => ({ ...message, qos: 1, retain: true })))
  })

  it('publishes them again on a reconnect, for a broker that has forgotten them', () => {
    const { client } = setup()
    client().up()
    client().down()
    vi.advanceTimersByTime(SECOND)
    client().clear()

    client().up()

    expect(configsIn(client())).toEqual(messagesFor('hallway', 'Hallway').map(message => ({ ...message, qos: 1, retain: true })))
  })

  it('publishes each display\'s own configs on its own connection', () => {
    const { client } = setup({ displays: ['hallway', 'kitchen'] })

    client('hallway').up()
    client('kitchen').up()

    expect(configsIn(client('hallway')).map(({ topic, payload }) => ({ topic, payload }))).toEqual(messagesFor('hallway', 'Hallway', 2))
    expect(configsIn(client('kitchen')).map(({ topic, payload }) => ({ topic, payload }))).toEqual(messagesFor('kitchen', 'Kitchen', 2))
  })

  it('names the device "Wall Calendar" for one display, and "Wall Calendar <name>" for two or more', () => {
    const deviceNames = (client: FakeClient) => [...new Set(configsIn(client).filter(message => message.payload !== '').map(message => (JSON.parse(message.payload) as { device: { name: string } }).device.name))]
    const one = setup()
    one.client().up()
    const two = setup({ displays: ['hallway', 'kitchen'] })
    two.client('hallway').up()
    two.client('kitchen').up()

    expect(deviceNames(one.client())).toEqual(['Wall Calendar'])
    expect(deviceNames(two.client('hallway'))).toEqual(['Wall Calendar Hallway'])
    expect(deviceNames(two.client('kitchen'))).toEqual(['Wall Calendar Kitchen'])
  })

  it('uses the discovery prefix from the config', () => {
    const { client } = setup({ config: { ...CONFIG, discovery_prefix: 'ha/discovery' } })

    client().up()

    expect(configsIn(client()).map(({ topic, payload }) => ({ topic, payload }))).toEqual(messagesFor('hallway', 'Hallway', 1, 'ha/discovery'))
    expect(client().subscribed[0]!.topics).toContain('ha/discovery/status')
    expect(client().subscribed[0]!.topics).not.toContain('homeassistant/status')

    client().clear()
    client().message('homeassistant/status', 'online')
    expect(client().published).toEqual([])
    client().message('ha/discovery/status', 'online')
    expect(configsIn(client())).toHaveLength(messagesFor('hallway', 'Hallway').length)
  })

  it('subscribes to Home Assistant\'s birth topic along with the command, button, presence and illuminance topics', () => {
    const { client } = setup()

    client().up()

    expect(client().subscribed).toEqual([{ topics: [...OWN_TOPICS, 'homeassistant/status'], qos: 1 }])
  })

  it('publishes the configs again when Home Assistant says it is online', () => {
    const { client, log } = setup()
    client().up()
    client().clear()
    log.info.mockClear()

    client().message('homeassistant/status', 'online')

    expect(client().published).toEqual(messagesFor('hallway', 'Hallway').map(message => ({ ...message, qos: 1, retain: true })))
    expect(log.info).toHaveBeenCalledTimes(1)
    expect(log.info.mock.calls[0]![0]).toMatch(/^\[mqtt\] hallway: Home Assistant says it is online/)
  })

  it('answers the birth message on every display\'s connection', () => {
    const { client } = setup({ displays: ['hallway', 'kitchen'] })
    client('hallway').up()
    client('kitchen').up()
    client('hallway').clear()
    client('kitchen').clear()

    client('hallway').message('homeassistant/status', 'online')
    client('kitchen').message('homeassistant/status', 'online')

    expect(client('hallway').published.map(({ topic, payload }) => ({ topic, payload }))).toEqual(messagesFor('hallway', 'Hallway', 2))
    expect(client('kitchen').published.map(({ topic, payload }) => ({ topic, payload }))).toEqual(messagesFor('kitchen', 'Kitchen', 2))
  })

  it('ignores a retained birth message, an offline one, and one on another prefix, without a word', () => {
    const { client, log } = setup()
    client().up()
    client().clear()
    log.info.mockClear()

    client().message('homeassistant/status', 'online', true)
    client().message('homeassistant/status', 'offline')
    client().message('homeassistant/status', 'ONLINE')
    client().message('other/status', 'online')
    client().message('homeassistant/light/status', 'online')

    expect(client().published).toEqual([])
    expect(log.info).not.toHaveBeenCalled()
    expect(log.warn).not.toHaveBeenCalled()
    expect(log.error).not.toHaveBeenCalled()
  })

  it('publishes no config and has no birth subscription when discovery is off', () => {
    const { client, log } = setup({ config: { ...CONFIG, discovery: false } })

    client().up()

    expect(configsIn(client())).toEqual([])
    expect(client().subscribed).toEqual([{ topics: OWN_TOPICS, qos: 1 }])

    client().clear()
    client().message('homeassistant/status', 'online')
    expect(client().published).toEqual([])
    expect(log.warn).not.toHaveBeenCalled()
  })

  it('warns about a config the broker did not take, naming its topic', () => {
    const { client, log } = setup()
    client().up()
    const configTopic = messagesFor('hallway', 'Hallway')[0]!.topic
    client().failNextPublish = new Error('Connection closed')
    client().message('homeassistant/status', 'online')

    expect(log.warn).toHaveBeenCalledWith(`[mqtt] hallway: could not publish ${configTopic}: Connection closed`)
  })
})

describe('republishing the discovery configs', () => {
  const messagesFor = (id: string, name: string, displayCount = 1) => discoveryMessages({ prefix: 'homeassistant', display: { id, name }, displayCount, layouts: PREMADE_NAMES })

  it('publishes every config again on each connection that is up, and answers with their display ids', () => {
    const { bridge, client } = setup({ displays: ['hallway', 'kitchen'] })
    client('hallway').up()
    client('kitchen').up()
    client('hallway').clear()
    client('kitchen').clear()

    expect(bridge.republishDiscovery()).toEqual(['hallway', 'kitchen'])

    expect(client('hallway').published).toEqual(messagesFor('hallway', 'Hallway', 2).map(message => ({ ...message, qos: 1, retain: true })))
    expect(client('kitchen').published).toEqual(messagesFor('kitchen', 'Kitchen', 2).map(message => ({ ...message, qos: 1, retain: true })))
  })

  it('leaves out a display whose connection is down or still starting', () => {
    const { bridge, client } = setup({ displays: ['hallway', 'kitchen', 'study'] })
    client('hallway').up()
    client('kitchen').up()
    client('kitchen').down()
    client('hallway').clear()
    client('kitchen').clear()

    expect(bridge.republishDiscovery()).toEqual(['hallway'])

    expect(client('hallway').published).not.toEqual([])
    expect(client('kitchen').published).toEqual([])
    expect(client('study').published).toEqual([])
  })

  it('answers with nothing before any connection is up', () => {
    const { bridge, client } = setup()

    expect(bridge.republishDiscovery()).toEqual([])
    expect(client().published).toEqual([])
  })

  it('publishes nothing and answers with nothing when discovery is off', () => {
    const { bridge, client, log } = setup({ config: { ...CONFIG, discovery: false } })
    client().up()
    client().clear()
    log.info.mockClear()

    expect(bridge.republishDiscovery()).toEqual([])

    expect(client().published).toEqual([])
    expect(log.info).not.toHaveBeenCalled()
  })

  it('logs one line naming the displays, and nothing but the display ids', () => {
    const { bridge, client, log, logged } = setup({ displays: ['hallway', 'kitchen'] })
    client('hallway').up()
    client('kitchen').up()
    log.info.mockClear()

    bridge.republishDiscovery()

    expect(log.info).toHaveBeenCalledTimes(1)
    expect(log.info.mock.calls[0]![0]).toBe('[mqtt] the discovery configs were published again for hallway, kitchen, as asked')
    expect(logged()).not.toContain(PASSWORD)
  })

  it('logs one line when no display is connected', () => {
    const { bridge, log } = setup()
    log.info.mockClear()

    bridge.republishDiscovery()

    expect(log.info).toHaveBeenCalledTimes(1)
    expect(log.info.mock.calls[0]![0]).toContain('no display is connected')
  })

  it('warns about a config the broker did not take, as the other publishes do', () => {
    const { bridge, client, log } = setup()
    client().up()
    client().failNextPublish = new Error('Connection closed')

    bridge.republishDiscovery()

    expect(log.warn).toHaveBeenCalledWith(`[mqtt] hallway: could not publish ${messagesFor('hallway', 'Hallway')[0]!.topic}: Connection closed`)
  })

  it('does nothing once the bridge has stopped', async () => {
    const { bridge, client } = setup()
    client().up()
    await bridge.stop()
    client().clear()

    expect(bridge.republishDiscovery()).toEqual([])
    expect(client().published).toEqual([])
  })
})

describe('the Pi agent\'s screen request', () => {
  const TOPIC = 'wallcal/hallway/pi/screen/set'

  it('publishes the screen state on connect, retained at QoS 1', () => {
    const { client, states } = setup()
    states.set('hallway', { ...defaultDisplayState(), screen: 'off' })

    client().up()

    expect(client().published.filter(message => message.topic === TOPIC)).toEqual([
      { topic: TOPIC, payload: 'off', qos: 1, retain: true },
    ])
  })

  it('publishes it again, once, when the screen is turned on or off', () => {
    const { client, control } = setup()
    client().up()
    client().clear()

    control.applyCommand('hallway', { type: 'set_screen', screen: 'off' })
    expect(client().payloadsOn(TOPIC)).toEqual(['off'])

    control.applyCommand('hallway', { type: 'set_screen', screen: 'on' })
    expect(client().payloadsOn(TOPIC)).toEqual(['off', 'on'])
  })

  it('does not publish it for a change to something else, or when the screen is set to what it was', () => {
    const { client, control } = setup()
    client().up()
    client().clear()

    control.applyCommand('hallway', { type: 'set_view', view: 'agenda' })
    control.applyCommand('hallway', { type: 'set_brightness', brightness: 40 })
    control.applyCommand('hallway', { type: 'set_screen', screen: 'on' })
    vi.advanceTimersByTime(RECHECK_MS)

    expect(client().payloadsOn(TOPIC)).toEqual([])
  })

  it('is sent again after a reconnect, as it is now', () => {
    const { client, control } = setup()
    client().up()
    control.applyCommand('hallway', { type: 'set_screen', screen: 'off' })
    client().down()
    client().clear()

    vi.advanceTimersByTime(SECOND)
    client().up()

    expect(client().payloadsOn(TOPIC)).toEqual(['off'])
  })

  it('sends it again when the broker never took it', () => {
    const { client, control } = setup()
    client().up()
    client().clear()

    // `screen/state` goes out first and would take the failure, so the failure is set up for `pi/screen/set`'s own publish.
    const publish = client().publish.bind(client())
    client().publish = (topic, payload, options, callback) => {
      if (topic === TOPIC) client().failNextPublish = new Error('Connection closed')
      return publish(topic, payload, options, callback)
    }
    control.applyCommand('hallway', { type: 'set_screen', screen: 'off' })
    client().publish = publish
    vi.advanceTimersByTime(RECHECK_MS)

    expect(client().payloadsOn(TOPIC)).toEqual(['off', 'off'])
  })

  it('goes to the display that changed only', () => {
    const { client, control } = setup({ displays: ['hallway', 'kitchen'] })
    client('hallway').up()
    client('kitchen').up()
    client('hallway').clear()
    client('kitchen').clear()

    control.applyCommand('kitchen', { type: 'set_screen', screen: 'off' })

    expect(client('hallway').payloadsOn(TOPIC)).toEqual([])
    expect(client('kitchen').payloadsOn('wallcal/kitchen/pi/screen/set')).toEqual(['off'])
  })
})

describe('last sync', () => {
  const TOPIC = 'wallcal/hallway/last_sync/state'
  const SYNCED = new Date('2026-10-28T11:55:00Z')

  it('publishes when the last sync was, retained at QoS 1, once there has been one', () => {
    const { client } = setup({ lastSync: () => SYNCED })

    client().up()

    expect(client().published.filter(message => message.topic === TOPIC)).toEqual([
      { topic: TOPIC, payload: '2026-10-28T11:55:00.000Z', qos: 1, retain: true },
    ])
    expect(client().payloadsOn(TOPIC)).toEqual([lastSyncPayload(SYNCED)])
  })

  it('publishes nothing on it before the first sync', () => {
    const { client } = setup({ lastSync: () => null })

    client().up()

    expect(client().payloadsOn(TOPIC)).toEqual([])
  })

  it('publishes nothing on it when no getter is given', () => {
    const { client } = setup()

    client().up()

    expect(client().payloadsOn(TOPIC)).toEqual([])
  })

  it('follows each successful sync, and publishes only what changed', () => {
    let syncedAt: Date | null = null
    const { client, bus } = setup({ lastSync: () => syncedAt })
    client().up()
    client().clear()

    syncedAt = SYNCED
    bus.emit('sync.succeeded', { calendarId: 'family' })
    expect(client().published.map(({ topic, payload }) => [topic, payload])).toEqual([[TOPIC, '2026-10-28T11:55:00.000Z']])

    // A second calendar syncing earlier than the newest changes nothing.
    client().clear()
    bus.emit('sync.succeeded', { calendarId: 'bins' })
    expect(client().published).toEqual([])

    syncedAt = new Date('2026-10-28T11:57:00Z')
    bus.emit('sync.succeeded', { calendarId: 'bins' })
    expect(client().published.map(({ topic, payload }) => [topic, payload])).toEqual([[TOPIC, '2026-10-28T11:57:00.000Z']])
  })

  it('goes out on every display\'s connection', () => {
    let syncedAt: Date | null = null
    const { client, bus } = setup({ displays: ['hallway', 'kitchen'], lastSync: () => syncedAt })
    client('hallway').up()
    client('kitchen').up()
    client('hallway').clear()
    client('kitchen').clear()

    syncedAt = SYNCED
    bus.emit('sync.succeeded', { calendarId: 'family' })

    expect(client('hallway').payloadsOn(TOPIC)).toEqual(['2026-10-28T11:55:00.000Z'])
    expect(client('kitchen').payloadsOn('wallcal/kitchen/last_sync/state')).toEqual(['2026-10-28T11:55:00.000Z'])
  })

  it('sends it again after a reconnect', () => {
    const { client } = setup({ lastSync: () => SYNCED })
    client().up()
    client().down()
    vi.advanceTimersByTime(SECOND)

    client().up()

    expect(client().payloadsOn(TOPIC)).toEqual([lastSyncPayload(SYNCED), lastSyncPayload(SYNCED)])
  })

  it('sends it again if the broker never took it', () => {
    let syncedAt: Date | null = null
    const { client, bus, log } = setup({ lastSync: () => syncedAt })
    client().up()
    client().clear()

    syncedAt = SYNCED
    client().failNextPublish = new Error('Connection closed')
    bus.emit('sync.succeeded', { calendarId: 'family' })
    expect(log.warn).toHaveBeenCalledWith('[mqtt] hallway: could not publish last_sync/state: Connection closed')

    // The next check finds the topic still different from what the broker has.
    vi.advanceTimersByTime(RECHECK_MS)
    expect(client().payloadsOn(TOPIC)).toEqual([lastSyncPayload(SYNCED), lastSyncPayload(SYNCED)])
  })

  it('logs a getter that throws and still publishes the display state', () => {
    const { client, log, bus } = setup({
      lastSync: () => { throw new Error('database is locked') },
    })

    client().up()

    expect(log.error).toHaveBeenCalledWith('[mqtt] hallway: could not read the last sync time: database is locked')
    expect(client().payloadsOn(TOPIC)).toEqual([])
    expect(client().published.filter(message => message.topic.endsWith('/state')).map(message => message.topic)).toEqual([...STATE_TOPICS, ...SCHEDULE_STATES, LAYOUT_STATE_TOPIC, MONITOR_INPUT_TOPIC, SHARED_STATE_TOPIC].map(suffix => `wallcal/hallway/${suffix}`))

    expect(() => bus.emit('sync.succeeded', { calendarId: 'family' })).not.toThrow()
    expect(log.error).toHaveBeenCalledTimes(2)
  })

  it('keeps the password out of a getter\'s error', () => {
    const { client, logged } = setup({ lastSync: () => { throw new Error(`failed for ${PASSWORD}`) } })

    client().up()

    expect(logged()).not.toContain(PASSWORD)
    expect(logged()).toContain('***')
  })
})

describe('special day', () => {
  const TOPIC = 'wallcal/hallway/special_day/state'
  const ATTRIBUTES = 'wallcal/hallway/special_day/attributes'
  const today = (name: string | null, person: string | null = null) => ({ name, person })
  it('publishes the name, retained at QoS 1, when a connection comes up', () => {
    const { client } = setup({ specialDay: () => today('Christmas') })

    client().up()

    expect(client().published.filter(message => message.topic === TOPIC)).toEqual([
      { topic: TOPIC, payload: 'Christmas', qos: 1, retain: true },
    ])
    expect(client().payloadsOn(TOPIC)).toEqual([specialDayPayload('Christmas')])
  })

  it('publishes the person\'s name as the sensor\'s attributes, retained at QoS 1, and null for nobody', () => {
    const linked = setup({ specialDay: () => today('Theo\'s birthday', 'Theo') })
    linked.client().up()
    const unlinked = setup({ specialDay: () => today('Christmas') })
    unlinked.client().up()
    const none = setup({ specialDay: () => today(null) })
    none.client().up()

    expect(linked.client().published.filter(message => message.topic === ATTRIBUTES)).toEqual([{ topic: ATTRIBUTES, payload: '{"person":"Theo"}', qos: 1, retain: true }])
    expect(linked.client().payloadsOn(ATTRIBUTES)).toEqual([specialDayAttributesPayload('Theo')])
    expect(unlinked.client().payloadsOn(ATTRIBUTES)).toEqual(['{"person":null}'])
    expect(none.client().payloadsOn(ATTRIBUTES)).toEqual(['{"person":null}'])
  })

  it('publishes a changed person when only the link changed', () => {
    let person: string | null = null
    const { client, bus } = setup({ specialDay: () => today('Birthday', person) })
    client().up()
    client().clear()

    person = 'Isla'
    emitSpecialDays(bus)

    expect(client().published.map(({ topic, payload }) => [topic, payload])).toEqual([[ATTRIBUTES, '{"person":"Isla"}']])
  })

  it('publishes it empty when there is no special day today', () => {
    const { client } = setup({ specialDay: () => today(null) })

    client().up()

    expect(client().payloadsOn(TOPIC)).toEqual([''])
  })

  it('publishes nothing on it while it is not known, or when no getter is given', () => {
    const unknown = setup({ specialDay: () => undefined })
    unknown.client().up()
    const none = setup()
    none.client().up()

    expect(unknown.client().payloadsOn(TOPIC)).toEqual([])
    expect(none.client().payloadsOn(TOPIC)).toEqual([])
    expect(unknown.client().payloadsOn(ATTRIBUTES)).toEqual([])
    expect(none.client().payloadsOn(ATTRIBUTES)).toEqual([])
  })

  it('follows each new resolution, and publishes only what changed', () => {
    let name: string | null | undefined
    const { client, bus } = setup({ specialDay: () => (name === undefined ? undefined : today(name)) })
    client().up()
    client().clear()

    name = 'Christmas'
    emitSpecialDays(bus)
    expect(client().published.map(({ topic, payload }) => [topic, payload])).toEqual([[TOPIC, 'Christmas'], [ATTRIBUTES, '{"person":null}']])

    // The same day again, as when an edit changes only the art.
    client().clear()
    emitSpecialDays(bus)
    expect(client().published).toEqual([])

    // Midnight: the day is over, so the retained name is cleared.
    name = null
    emitSpecialDays(bus)
    expect(client().published.map(({ topic, payload }) => [topic, payload])).toEqual([[TOPIC, '']])
  })

  it('goes out on every display\'s connection', () => {
    let name: string | null = null
    const { client, bus } = setup({ displays: ['hallway', 'kitchen'], specialDay: () => (name === undefined ? undefined : today(name)) })
    client('hallway').up()
    client('kitchen').up()
    client('hallway').clear()
    client('kitchen').clear()

    name = 'Christmas'
    emitSpecialDays(bus)

    expect(client('hallway').payloadsOn(TOPIC)).toEqual(['Christmas'])
    expect(client('kitchen').payloadsOn('wallcal/kitchen/special_day/state')).toEqual(['Christmas'])
  })

  it('sends it again after a reconnect', () => {
    const { client } = setup({ specialDay: () => today('Christmas') })
    client().up()
    client().down()
    vi.advanceTimersByTime(SECOND)

    client().up()

    expect(client().payloadsOn(TOPIC)).toEqual(['Christmas', 'Christmas'])
  })

  it('logs a getter that throws and still publishes the display state', () => {
    const { client, log, bus } = setup({
      specialDay: () => { throw new Error('not ready') },
    })

    client().up()

    expect(log.error).toHaveBeenCalledWith('[mqtt] hallway: could not read today\'s special day: not ready')
    expect(client().payloadsOn(TOPIC)).toEqual([])
    expect(client().published.filter(message => message.topic.endsWith('/state')).map(message => message.topic)).toEqual([...STATE_TOPICS, ...SCHEDULE_STATES, LAYOUT_STATE_TOPIC, MONITOR_INPUT_TOPIC, SHARED_STATE_TOPIC].map(suffix => `wallcal/hallway/${suffix}`))

    expect(() => emitSpecialDays(bus)).not.toThrow()
    expect(log.error).toHaveBeenCalledTimes(2)
  })

  it('keeps the password out of a getter\'s error', () => {
    const { client, logged } = setup({ specialDay: () => { throw new Error(`failed for ${PASSWORD}`) } })

    client().up()

    expect(logged()).not.toContain(PASSWORD)
    expect(logged()).toContain('***')
  })
})

describe('reconnecting', () => {
  it('asks the client to reconnect after 1 s, then 2 s, 4 s and so on while the broker stays away', () => {
    const { client, bridge } = setup()
    const attempt = (waitSeconds: number) => {
      client().down()
      vi.advanceTimersByTime(waitSeconds * SECOND - 1)
      const before = client().reconnects
      vi.advanceTimersByTime(1)
      return client().reconnects - before
    }

    expect([1, 2, 4, 8, 16, 32, 60, 60].map(attempt)).toEqual([1, 1, 1, 1, 1, 1, 1, 1])
    expect(client().reconnects).toBe(8)
    expect(bridge.status()[0]!.state).toBe('connecting')
  })

  it('does not reconnect before the wait is up', () => {
    const { client } = setup()

    client().down()
    vi.advanceTimersByTime(999)

    expect(client().reconnects).toBe(0)
  })

  it('applies the jitter from the random source', () => {
    const { client } = setup({ random: () => 0 })

    client().down()
    vi.advanceTimersByTime(799)
    expect(client().reconnects).toBe(0)
    vi.advanceTimersByTime(1)
    expect(client().reconnects).toBe(1)
  })

  it('starts again from a second after a connection that lasted', () => {
    const { client } = setup()
    client().down()
    vi.advanceTimersByTime(SECOND)
    client().down()
    vi.advanceTimersByTime(2 * SECOND)
    expect(client().reconnects).toBe(2)

    client().up()
    vi.advanceTimersByTime(STABLE_MS)
    client().down()
    vi.advanceTimersByTime(SECOND)

    expect(client().reconnects).toBe(3)
  })

  it('keeps backing off when each connection drops straight away', () => {
    const { client } = setup()
    client().down()
    vi.advanceTimersByTime(SECOND)
    client().up()
    client().down()
    vi.advanceTimersByTime(2 * SECOND - 1)
    expect(client().reconnects).toBe(1)
    vi.advanceTimersByTime(1)
    expect(client().reconnects).toBe(2)
  })

  it('sets one retry for one connection, even if the client reports the close twice', () => {
    const { client } = setup()

    client().down()
    client().down()
    vi.advanceTimersByTime(60 * SECOND)

    expect(client().reconnects).toBe(1)
  })

  it('keeps trying if reconnect() itself throws', () => {
    const { client, log } = setup()
    const reconnect = vi.spyOn(client(), 'reconnect').mockImplementationOnce(() => { throw new Error('boom') })

    client().down()
    vi.advanceTimersByTime(SECOND)
    expect(reconnect).toHaveBeenCalledTimes(1)
    vi.advanceTimersByTime(2 * SECOND)

    expect(reconnect).toHaveBeenCalledTimes(2)
    expect(log.error).not.toHaveBeenCalled()
  })

  it('logs the first failure of a run, then the way back with the number of attempts, and nothing in between', () => {
    const { client, log } = setup()
    client().emit('error', new Error('connect ECONNREFUSED 10.0.0.5:1883'))
    client().down()
    for (const wait of [1, 2, 4]) {
      vi.advanceTimersByTime(wait * SECOND)
      client().emit('error', new Error('connect ECONNREFUSED 10.0.0.5:1883'))
      client().down()
    }
    expect(log.warn.mock.calls).toEqual([['[mqtt] hallway: cannot connect to mqtt://broker.local:1883 (connect ECONNREFUSED 10.0.0.5:1883); trying again in the background']])

    vi.advanceTimersByTime(8 * SECOND)
    client().up()

    expect(log.info).toHaveBeenLastCalledWith('[mqtt] hallway: connected to mqtt://broker.local:1883 (after 4 failed attempt(s))')
    expect(log.warn).toHaveBeenCalledTimes(1)
  })

  it('logs losing an established connection once, and again for a later run of failures', () => {
    const { client, log } = setup()
    client().up()

    client().down()
    vi.advanceTimersByTime(SECOND)
    client().down()
    expect(log.warn.mock.calls).toEqual([['[mqtt] hallway: lost the connection to mqtt://broker.local:1883; trying again in the background']])

    vi.advanceTimersByTime(2 * SECOND)
    client().up()
    client().down()
    expect(log.warn).toHaveBeenCalledTimes(2)
  })
})

describe('errors', () => {
  it('handles every error event: it is kept for status() and does not throw', () => {
    const { bridge, client } = setup()

    expect(() => client().emit('error', new Error('connect ECONNREFUSED 127.0.0.1:1883'))).not.toThrow()

    expect(bridge.status()[0]).toEqual({ displayId: 'hallway', state: 'connecting', lastError: 'connect ECONNREFUSED 127.0.0.1:1883', screenBackend: null })
    client().down()
    expect(bridge.status()[0]).toMatchObject({ state: 'disconnected', lastError: 'connect ECONNREFUSED 127.0.0.1:1883' })
    client().up()
    expect(bridge.status()[0]).toEqual({ displayId: 'hallway', state: 'connected', lastError: null, screenBackend: null })
  })

  it('names an error that has no message by its code', () => {
    const { bridge, client } = setup()

    client().emit('error', Object.assign(new Error(''), { code: 'ECONNREFUSED' }))

    expect(bridge.status()[0]!.lastError).toBe('ECONNREFUSED')
  })

  it('warns about an error on a live connection', () => {
    const { client, log } = setup()
    client().up()

    client().emit('error', new Error('Packet too large'))

    expect(log.warn).toHaveBeenCalledWith('[mqtt] hallway: connection error: Packet too large')
  })

  it('never logs or reports the password, even when an error repeats it', () => {
    const { bridge, client, control, logged } = setup()
    client().emit('error', new Error(`Connection refused: bad password ${PASSWORD}`))
    client().down()
    vi.advanceTimersByTime(SECOND)
    client().up()
    client().emit('error', new Error(`odd error with ${PASSWORD} in it`))
    client().message('wallcal/hallway/brightness/set', 'loud')
    control.applyCommand.mockImplementationOnce(() => { throw new Error(`failed for ${PASSWORD}`) })
    client().message('wallcal/hallway/screen/set', 'off')
    control.getState.mockImplementationOnce(() => { throw new Error(`no state for ${PASSWORD}`) })
    client().message('wallcal/hallway/pi/button', 'single')
    client().message('wallcal/hallway/pi/presence', 'ON')
    client().message('wallcal/hallway/pi/illuminance', '12.5')

    expect(logged()).not.toContain(PASSWORD)
    expect(logged()).toContain('***')
    expect(JSON.stringify(bridge.status())).not.toContain(PASSWORD)
  })

  it('leaves a display without MQTT when the client cannot even be created', () => {
    const log = { info: vi.fn(), warn: vi.fn(), error: vi.fn() }
    const bridge = createMqttBridge({
      config: CONFIG,
      displays: [{ id: 'hallway', name: 'Hallway' }],
      timeZone: 'Europe/London',
      control: { getState: () => defaultDisplayState(), applyCommand: () => defaultDisplayState() },
      bus: createEventBus(),
      connect: () => { throw new Error('bad url') },
      log,
    })
    bridges.push(bridge)

    expect(bridge.status()).toEqual([{ displayId: 'hallway', state: 'disconnected', lastError: 'bad url', screenBackend: null }])
    expect(log.error).toHaveBeenCalledWith('[mqtt] hallway: could not start the connection: bad url')
  })
})

describe('stop', () => {
  it('publishes offline, retained at QoS 1, then ends each connection cleanly', async () => {
    const { bridge, client } = setup({ displays: ['hallway', 'kitchen'] })
    client('hallway').up()
    client('kitchen').up()
    client('hallway').clear()

    await bridge.stop()

    expect(client('hallway').published).toEqual([{ topic: 'wallcal/hallway/availability', payload: 'offline', qos: 1, retain: true }])
    expect(client('hallway').ends).toEqual([false])
    expect(client('kitchen').payloadsOn('wallcal/kitchen/availability')).toEqual(['online', 'offline'])
    expect(client('kitchen').ends).toEqual([false])
    expect(bridge.status().map(({ state }) => state)).toEqual(['disconnected', 'disconnected'])
  })

  it('cancels a pending retry and ends the connection that has none', async () => {
    const { bridge, client } = setup()
    client().down()

    await bridge.stop()
    vi.advanceTimersByTime(60 * SECOND)

    expect(client().reconnects).toBe(0)
    expect(client().published).toEqual([])
    expect(client().ends).toEqual([true])
  })

  it('stops publishing state and checking the month', async () => {
    const { bridge, client, control } = setup()
    client().up()
    await bridge.stop()
    client().clear()

    control.applyCommand('hallway', { type: 'set_view', view: 'agenda' })
    vi.advanceTimersByTime(2 * RECHECK_MS)

    expect(client().published).toEqual([])
  })

  it('stops following syncs', async () => {
    const { bridge, client, bus } = setup({ lastSync: () => new Date('2026-10-28T11:55:00Z') })
    client().up()
    await bridge.stop()
    client().clear()

    bus.emit('sync.succeeded', { calendarId: 'family' })

    expect(client().published).toEqual([])
  })

  it('stops following special day changes', async () => {
    let name: string | null = null
    const { bridge, client, bus } = setup({ specialDay: () => (name === undefined ? undefined : today(name)) })
    client().up()
    await bridge.stop()
    client().clear()

    name = 'Christmas'
    emitSpecialDays(bus)

    expect(client().published).toEqual([])
  })

  it('ignores a close, a connect and an error that arrive after it', async () => {
    const { bridge, client, log } = setup()
    client().up()
    await bridge.stop()
    client().clear()

    client().emit('error', new Error('late'))
    client().down()
    client().up()
    vi.advanceTimersByTime(60 * SECOND)

    expect(client().published).toEqual([])
    expect(client().reconnects).toBe(0)
    expect(log.warn).not.toHaveBeenCalled()
  })

  it('gives up within a few seconds when the broker has stopped answering, and cuts the socket', async () => {
    const { bridge, client } = setup()
    client().up()
    client().answering = false

    let done = false
    const stopping = bridge.stop().then(() => { done = true })
    await vi.advanceTimersByTimeAsync(STOP_WAIT_MS - 1)
    expect(done).toBe(false)
    await vi.advanceTimersByTimeAsync(STOP_WAIT_MS + 1)
    await stopping

    expect(done).toBe(true)
    expect(client().stream.destroy).toHaveBeenCalledTimes(1)
  })

  it('can be called twice', async () => {
    const { bridge, client } = setup()
    client().up()

    await Promise.all([bridge.stop(), bridge.stop()])
    await bridge.stop()

    expect(client().payloadsOn('wallcal/hallway/availability')).toEqual(['online', 'offline'])
  })
})

// The schedule library in Home Assistant (docs/schedules-plan.md §3), and the Pi agent's screen timetable (§4.3).
describe('schedules', () => {
  const MORNINGS: Schedule = { id: 'mornings', name: 'Morning agenda', entries: [{ days: ['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'], from: '07:00', to: '12:30', action: { type: 'playlist', steps: [{ view: 'month', seconds: 60 }, { view: 'custom', layout: 'kitchen', seconds: 60 }] } }], overrides: [{ id: 'christmas', name: 'Christmas Day', dates: { type: 'yearly', month: 12, day: 25 }, mode: 'replace_day', entries: [{ from: '00:00', to: '00:00', action: { type: 'playlist', steps: [{ view: 'agenda', seconds: 60 }] } }] }] }
  // Screen off from 22:00 to 06:00 every night, so with the clock at noon the first window opens at 22:00 the same day.
  const NIGHTS: Schedule = { id: 'nights', name: 'Night owl', entries: [{ days: ['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'], from: '22:00', to: '06:00', action: { type: 'screen_off', wake_on_presence: true } }], overrides: [] }
  const KITCHEN: LayoutSummary = { id: 'kitchen', name: 'Kitchen board', components: ['week'] }
  const SELECT = 'homeassistant/select/wallcal_hallway/schedule/config'
  const SET = 'wallcal/hallway/schedule/set'
  const TIMETABLE = 'wallcal/hallway/pi/screen/schedule'
  const library = [MORNINGS, NIGHTS]
  const run = (overrides: Partial<NonNullable<DisplayState['schedule']>> = {}): DisplayState['schedule'] => ({ id: 'mornings', override: null, entry: 0, window_start: '2026-10-28T07:00:00.000Z', entry_ends_at: '2026-10-28T12:30:00.000Z', kind: 'playlist', step: 0, photo_feed: null, wake_on_presence: false, anchor: null, paused_until: null, paused_by: null, screen_off: false, ...overrides })
  const timetableIn = (client: FakeClient) => client.published.filter(message => message.topic === TIMETABLE).map(message => JSON.parse(message.payload) as { windows: { start: string, end: string, wake_on_presence: boolean }[], generated_at: string })

  it('subscribes to schedule/set, schedule/paused/set and schedule/next/set along with the other command topics, and not to one topic per schedule', () => {
    const { client } = setup({ config: { ...CONFIG, discovery: false } })

    client().up()

    expect(client().subscribed[0]!.topics).toEqual(expect.arrayContaining(['wallcal/hallway/schedule/set', 'wallcal/hallway/schedule/paused/set', 'wallcal/hallway/schedule/next/set']))
    expect(client().subscribed[0]!.topics.some(topic => topic.includes('+'))).toBe(false)
    expect(client().subscribed[0]!.topics).toEqual(OWN_TOPICS)
  })

  describe('the state', () => {
    it('is the name of the schedule the display runs, ON or OFF for paused, and the step, retained at QoS 1', () => {
      const { client, states } = setup({ library, chosen: { hallway: 'mornings' }, layouts: [KITCHEN], config: { ...CONFIG, discovery: false } })
      states.set('hallway', { ...defaultDisplayState(), schedule: run({ step: 1 }) })

      client().up()

      expect(client().payloadsOn('wallcal/hallway/schedule/state')).toEqual(['Morning agenda'])
      expect(client().payloadsOn('wallcal/hallway/schedule/paused/state')).toEqual(['OFF'])
      expect(client().payloadsOn('wallcal/hallway/schedule/step/state')).toEqual(['Kitchen board'])
      expect(client().published.filter(message => message.topic.includes('/schedule/')).every(message => message.qos === 1 && message.retain)).toBe(true)
    })

    it('is empty, OFF and empty for a display that runs no schedule', () => {
      const { client } = setup({ library })

      client().up()

      expect(client().payloadsOn('wallcal/hallway/schedule/state')).toEqual([''])
      expect(client().payloadsOn('wallcal/hallway/schedule/paused/state')).toEqual(['OFF'])
      expect(client().payloadsOn('wallcal/hallway/schedule/step/state')).toEqual([''])
    })

    it('follows the run: the view of each step, Paused while paused, Screen off, and empty in a gap', () => {
      const { client, bus, states } = setup({ library, chosen: { hallway: 'mornings' } })
      client().up()
      const change = (schedule: DisplayState['schedule']) => {
        states.set('hallway', { ...defaultDisplayState(), schedule })
        bus.emit('state.updated', { displayId: 'hallway', state: states.get('hallway')! })
      }

      change(run())
      change(run({ paused_by: 'manual', paused_until: '2026-10-28T12:30:00.000Z' }))
      change(run({ entry: 1, kind: 'screen_off', step: null }))
      change(run({ entry: null, kind: null, step: null, window_start: null }))

      expect(client().payloadsOn('wallcal/hallway/schedule/step/state')).toEqual(['', 'month', 'Paused', 'Screen off', ''])
      expect(client().payloadsOn('wallcal/hallway/schedule/paused/state')).toEqual(['OFF', 'ON', 'OFF'])
    })

    it('publishes the name of the override in charge on schedule/override/state, and empty again when the week is', () => {
      const { client, bus, states } = setup({ library, chosen: { hallway: 'mornings' }, config: { ...CONFIG, discovery: false } })
      client().up()
      const change = (schedule: DisplayState['schedule']) => {
        states.set('hallway', { ...defaultDisplayState(), schedule })
        bus.emit('state.updated', { displayId: 'hallway', state: states.get('hallway')! })
      }

      change(run())
      change(run({ override: 'christmas', entry: 0, step: 0 }))
      change(run({ override: 'christmas', entry: 0, step: 0, paused_by: 'manual' }))
      change(run({ override: 'gone' }))
      change(null)

      expect(client().payloadsOn('wallcal/hallway/schedule/override/state')).toEqual(['', 'Christmas Day', ''])
      expect(client().published.filter(message => message.topic.endsWith('/schedule/override/state')).every(message => message.qos === 1 && message.retain)).toBe(true)
    })

    it('publishes the name of the override on connect, so a restart does not leave the sensor empty', () => {
      const { client, states } = setup({ library, chosen: { hallway: 'mornings' }, config: { ...CONFIG, discovery: false } })
      states.set('hallway', { ...defaultDisplayState(), schedule: run({ override: 'christmas', entry: 0 }) })

      client().up()

      expect(client().payloadsOn('wallcal/hallway/schedule/override/state')).toEqual(['Christmas Day'])
    })

    it('publishes the name again when the settings choose another schedule or the library renames it, and not when nothing changed', () => {
      const { client, bus, chosen, scheduleLibrary } = setup({ library: [MORNINGS, NIGHTS], chosen: { hallway: 'mornings' } })
      client().up()
      client().clear()

      bus.emit('settings.updated', { displayIds: ['hallway'], shared: false })
      expect(client().payloadsOn('wallcal/hallway/schedule/state')).toEqual([])

      chosen.hallway = 'nights'
      bus.emit('settings.updated', { displayIds: ['hallway'], shared: false })
      expect(client().payloadsOn('wallcal/hallway/schedule/state')).toEqual(['Night owl'])

      scheduleLibrary[1] = { ...NIGHTS, name: 'Night shift' }
      bus.emit('schedules.updated', { schedules: [] })
      expect(client().payloadsOn('wallcal/hallway/schedule/state')).toEqual(['Night owl', 'Night shift'])

      chosen.hallway = null
      bus.emit('settings.updated', { displayIds: ['hallway'], shared: true })
      expect(client().payloadsOn('wallcal/hallway/schedule/state')).toEqual(['Night owl', 'Night shift', ''])
    })

    it('leaves a display alone when the settings that changed are another display\'s', () => {
      const { client, bus, chosen } = setup({ displays: ['hallway', 'kitchen'], library, chosen: { hallway: 'mornings', kitchen: 'mornings' } })
      client('hallway').up()
      client('kitchen').up()
      client('hallway').clear()
      client('kitchen').clear()

      chosen.hallway = 'nights'
      chosen.kitchen = 'nights'
      bus.emit('settings.updated', { displayIds: ['kitchen'], shared: false })

      expect(client('hallway').published).toEqual([])
      expect(client('kitchen').payloadsOn('wallcal/kitchen/schedule/state')).toEqual(['Night owl'])
    })

    it('publishes everything again after a reconnect', () => {
      const { client } = setup({ library, chosen: { hallway: 'nights' } })
      client().up()
      client().down()
      client().clear()

      client().up()

      expect(client().payloadsOn('wallcal/hallway/schedule/state')).toEqual(['Night owl'])
      expect(client().payloadsOn('wallcal/hallway/schedule/paused/state')).toEqual(['OFF'])
      expect(timetableIn(client())).toHaveLength(1)
    })

  })

  describe('schedule/set', () => {
    it('chooses the schedule named by its exact name, as the select in Home Assistant sends it, or by its id', () => {
      const { client, control } = setup({ library })
      client().up()

      client().message(SET, 'Morning agenda')
      client().message(SET, 'nights')

      expect(control.applyCommand.mock.calls).toEqual([
        ['hallway', { type: 'set_schedule', schedule: 'mornings' }],
        ['hallway', { type: 'set_schedule', schedule: 'nights' }],
      ])
    })

    it('takes None, and an empty payload, as no schedule', () => {
      const { client, control } = setup({ library })
      client().up()

      client().message(SET, 'None')
      client().message(SET, '')

      expect(control.applyCommand.mock.calls).toEqual([
        ['hallway', { type: 'set_schedule', schedule: null }],
        ['hallway', { type: 'set_schedule', schedule: null }],
      ])
    })

    it('warns about and ignores a schedule it does not know, and a name in the wrong case', () => {
      const { client, control, log } = setup({ library })
      client().up()

      client().message(SET, 'Garage')
      client().message(SET, 'morning agenda')

      expect(control.applyCommand).not.toHaveBeenCalled()
      expect(log.warn.mock.calls.map(call => call[0])).toEqual([
        '[mqtt] hallway: ignored a message: schedule/set: must be the id or exact name of a schedule, or None (got "Garage")',
        '[mqtt] hallway: ignored a message: schedule/set: must be the id or exact name of a schedule, or None (got "morning agenda")',
      ])
    })

    it('ignores a retained message, with a warning', () => {
      const { client, control, log } = setup({ library })
      client().up()

      client().message(SET, 'Morning agenda', true)

      expect(control.applyCommand).not.toHaveBeenCalled()
      expect(log.warn).toHaveBeenCalledTimes(1)
      expect(log.warn.mock.calls[0]![0]).toContain('ignored the retained message on wallcal/hallway/schedule/set')
    })

    it('logs a command the control refuses, and carries on', () => {
      const { client, control, log } = setup({ library })
      client().up()
      control.applyCommand.mockImplementationOnce(() => { throw new Error('no such schedule') })

      expect(() => client().message(SET, 'Morning agenda')).not.toThrow()

      expect(log.error).toHaveBeenCalledWith('[mqtt] hallway: could not apply the command from schedule/set: no such schedule')
    })

    it('ignores another display\'s topic, without a word', () => {
      const { client, control, log } = setup({ displays: ['hallway', 'kitchen'], library })
      client('hallway').up()

      client('hallway').message('wallcal/kitchen/schedule/set', 'Morning agenda')
      client('hallway').message('wallcal/hallway/schedule/mornings/set', 'OFF')

      expect(control.applyCommand).not.toHaveBeenCalled()
      expect(log.warn).not.toHaveBeenCalled()
    })
  })

  describe('schedule/paused/set and schedule/next/set', () => {
    it('pauses until the next entry on ON and resumes on OFF', () => {
      const { client, control } = setup({ library })
      client().up()

      client().message('wallcal/hallway/schedule/paused/set', 'ON')
      client().message('wallcal/hallway/schedule/paused/set', 'OFF')

      expect(control.applyCommand.mock.calls).toEqual([
        ['hallway', { type: 'pause_schedule', minutes: null }],
        ['hallway', { type: 'resume_schedule' }],
      ])
    })

    it('warns about a payload that is not ON or OFF, quoting it, and applies nothing', () => {
      const { client, control, log } = setup({ library })
      client().up()

      client().message('wallcal/hallway/schedule/paused/set', 'on')
      client().message('wallcal/hallway/schedule/paused/set', '')

      expect(control.applyCommand).not.toHaveBeenCalled()
      expect(log.warn.mock.calls.map(call => call[0])).toEqual([
        '[mqtt] hallway: ignored a message: schedule/paused/set: must be ON or OFF (got "on")',
        '[mqtt] hallway: ignored a message: schedule/paused/set: must be ON or OFF (got "")',
      ])
    })

    it('goes to the next step on any payload', () => {
      const { client, control } = setup({ library })
      client().up()

      client().message('wallcal/hallway/schedule/next/set', 'PRESS')
      client().message('wallcal/hallway/schedule/next/set', '')

      expect(control.applyCommand.mock.calls).toEqual([
        ['hallway', { type: 'next_step' }],
        ['hallway', { type: 'next_step' }],
      ])
    })

    it('ignores a retained message on either, with a warning', () => {
      const { client, control, log } = setup({ library })
      client().up()

      client().message('wallcal/hallway/schedule/paused/set', 'ON', true)
      client().message('wallcal/hallway/schedule/next/set', '', true)

      expect(control.applyCommand).not.toHaveBeenCalled()
      expect(log.warn.mock.calls.map(call => call[0])).toEqual([
        '[mqtt] hallway: ignored the retained message on wallcal/hallway/schedule/paused/set (publish an empty retained message there to remove it)',
        '[mqtt] hallway: ignored the retained message on wallcal/hallway/schedule/next/set (publish an empty retained message there to remove it)',
      ])
    })

    it('logs a command the control refuses, and carries on', () => {
      const { client, control, log } = setup({ library })
      client().up()
      control.applyCommand.mockImplementationOnce(() => { throw new Error('boom') })

      expect(() => client().message('wallcal/hallway/schedule/next/set', '')).not.toThrow()

      expect(log.error).toHaveBeenCalledWith('[mqtt] hallway: could not apply the command from schedule/next/set: boom')
    })
  })

  describe('in Home Assistant', () => {
    it('publishes the Schedule select with None and the library\'s names, the paused switch, the next step button and the step sensor', () => {
      const { client } = setup({ library })

      client().up()

      const configs = client().published.map(message => message.topic)
      for (const entity of ['select/wallcal_hallway/schedule', 'switch/wallcal_hallway/schedule_paused', 'button/wallcal_hallway/next_step', 'sensor/wallcal_hallway/schedule_step']) {
        expect(configs).toContain(`homeassistant/${entity}/config`)
      }
      expect(JSON.parse(client().published.find(message => message.topic === SELECT)!.payload)).toMatchObject({ options: ['None', 'Morning agenda', 'Night owl'] })
    })

    it('publishes the select again when the library changes, as the layout select is', () => {
      const { client, bus, scheduleLibrary } = setup({ library: [MORNINGS] })
      client().up()

      scheduleLibrary.push(NIGHTS)
      bus.emit('schedules.updated', { schedules: [] })
      scheduleLibrary.splice(0, 1)
      bus.emit('schedules.updated', { schedules: [] })

      const selects = client().published.filter(message => message.topic === SELECT)
      expect(selects.map(message => (JSON.parse(message.payload) as { options: string[] }).options)).toEqual([
        ['None', 'Morning agenda'],
        ['None', 'Morning agenda', 'Night owl'],
        ['None', 'Night owl'],
      ])
      expect(selects.every(message => message.qos === 1 && message.retain)).toBe(true)
    })

    it('publishes the select with only None when the library is empty', () => {
      const { client } = setup()

      client().up()

      expect(JSON.parse(client().published.find(message => message.topic === SELECT)!.payload)).toMatchObject({ options: ['None'] })
    })

    it('leaves discovery alone when it is off, when the connection is down and once stopped', async () => {
      const off = setup({ config: { ...CONFIG, discovery: false }, library: [MORNINGS] })
      off.client().up()
      off.client().clear()
      off.bus.emit('schedules.updated', { schedules: [] })
      expect(off.client().published.filter(message => message.topic.startsWith('homeassistant/'))).toEqual([])

      const { client, bus, bridge } = setup({ library: [MORNINGS] })
      client().up()
      client().down()
      client().clear()
      bus.emit('schedules.updated', { schedules: [] })
      expect(client().published).toEqual([])

      await bridge.stop()
      bus.emit('schedules.updated', { schedules: [] })
      expect(client().published).toEqual([])
    })

    it('no longer takes the old per-schedule topics', () => {
      const { client, control, log } = setup({ library })
      client().up()

      client().message('wallcal/hallway/schedule/mornings/set', 'OFF')

      expect(control.applyCommand).not.toHaveBeenCalled()
      expect(log.warn).not.toHaveBeenCalled()
    })
  })

  describe('the screen timetable for the Pi agent', () => {
    it('is empty windows for a display with no schedule, retained at QoS 1, with the time it was made', () => {
      const { client } = setup({ library, config: { ...CONFIG, discovery: false } })

      client().up()

      expect(timetableIn(client())).toEqual([{ windows: [], generated_at: START.toISOString() }])
      expect(client().published.find(message => message.topic === TIMETABLE)).toMatchObject({ qos: 1, retain: true })
    })

    it('is empty windows for a schedule with no screen-off entry, or one that is not in the library', () => {
      const playlist = setup({ library, chosen: { hallway: 'mornings' }, config: { ...CONFIG, discovery: false } })
      playlist.client().up()
      expect(timetableIn(playlist.client())[0]!.windows).toEqual([])

      const gone = setup({ library, chosen: { hallway: 'gone' }, config: { ...CONFIG, discovery: false } })
      gone.client().up()
      expect(timetableIn(gone.client())[0]!.windows).toEqual([])
    })

    it('has the screen-off windows of the next 8 days as UTC instants, in the display time zone\'s evenings', () => {
      const { client } = setup({ library, chosen: { hallway: 'nights' }, config: { ...CONFIG, discovery: false } })

      client().up()

      const [timetable] = timetableIn(client())
      expect(timetable!.generated_at).toBe('2026-10-28T12:00:00.000Z')
      expect(timetable!.windows).toHaveLength(8)
      expect(timetable!.windows[0]).toEqual({ start: '2026-10-28T22:00:00.000Z', end: '2026-10-29T06:00:00.000Z', wake_on_presence: true })
      expect(timetable!.windows.at(-1)!.start).toBe('2026-11-04T22:00:00.000Z')
    })

    it('has the screen-off windows of an override on the days it covers, from the override days it is given', () => {
      const dark: Schedule = { id: 'dark', name: 'Dark days', entries: [], overrides: [{ id: 'holiday', name: 'Holiday', dates: { type: 'special_day', scene: 'holiday' }, mode: 'replace_day', entries: [{ from: '00:00', to: '00:00', action: { type: 'screen_off', wake_on_presence: false } }] }] }
      const overrideDays = vi.fn((_schedule: Schedule) => ({ holiday: ['2026-10-30'] }))
      const { client } = setup({ library: [dark], chosen: { hallway: 'dark' }, overrideDays, config: { ...CONFIG, discovery: false } })

      client().up()

      expect(overrideDays).toHaveBeenCalledWith(dark)
      expect(timetableIn(client())[0]!.windows).toEqual([{ start: '2026-10-30T00:00:00.000Z', end: '2026-10-31T00:00:00.000Z', wake_on_presence: false }])
    })

    it('is of the schedule the remote runs until a time while that lasts, and of the display\'s own after', () => {
      const { client, bus, states } = setup({ library, chosen: { hallway: 'mornings' }, config: { ...CONFIG, discovery: false } })
      states.set('hallway', { ...defaultDisplayState(), schedule_until: { schedule: 'nights', until: '2026-10-30T00:00:00.000Z' } })
      client().up()
      expect(timetableIn(client())[0]!.windows).toHaveLength(8)

      states.set('hallway', defaultDisplayState())
      bus.emit('state.updated', { displayId: 'hallway', state: states.get('hallway')! })

      expect(timetableIn(client())).toHaveLength(2)
      expect(timetableIn(client())[1]!.windows).toEqual([])
    })

    it('is published again when the display\'s schedule changes, and when the library changes it', () => {
      const { client, bus, chosen, scheduleLibrary } = setup({ library: [MORNINGS, NIGHTS], config: { ...CONFIG, discovery: false } })
      client().up()
      client().clear()

      chosen.hallway = 'nights'
      bus.emit('settings.updated', { displayIds: ['hallway'], shared: false })
      expect(timetableIn(client())).toHaveLength(1)
      expect(timetableIn(client())[0]!.windows).toHaveLength(8)

      scheduleLibrary[1] = { ...NIGHTS, entries: [{ ...NIGHTS.entries[0]!, from: '23:00' }] }
      bus.emit('schedules.updated', { schedules: [] })
      expect(timetableIn(client())).toHaveLength(2)
      expect(timetableIn(client())[1]!.windows[0]!.start).toBe('2026-10-28T23:00:00.000Z')

      chosen.hallway = null
      bus.emit('settings.updated', { displayIds: ['hallway'], shared: true })
      expect(timetableIn(client())[2]!.windows).toEqual([])
    })

    it('is not sent again when a change leaves the windows as they were', () => {
      const { client, bus } = setup({ library, chosen: { hallway: 'nights' }, config: { ...CONFIG, discovery: false } })
      client().up()
      client().clear()

      bus.emit('settings.updated', { displayIds: ['hallway'], shared: false })
      bus.emit('schedules.updated', { schedules: [] })

      expect(timetableIn(client())).toEqual([])
    })

    it('is made again every day at 03:00 in the display time zone, even with the same windows, and is not made again before', () => {
      const { client } = setup({ library, chosen: { hallway: 'nights' }, config: { ...CONFIG, discovery: false } })
      client().up()
      client().clear()

      // 12:00 now: 03:00 is 15 hours away.
      vi.advanceTimersByTime(15 * 60 * 60 * 1000 - 1)
      expect(timetableIn(client())).toEqual([])

      vi.advanceTimersByTime(1)
      const [first] = timetableIn(client())
      expect(first!.generated_at).toBe('2026-10-29T03:00:00.000Z')
      // The night that began at 22:00 on the 28th is still on at 03:00, so its window is the first, with its real start.
      expect(first!.windows[0]!.start).toBe('2026-10-28T22:00:00.000Z')

      vi.advanceTimersByTime(24 * 60 * 60 * 1000)
      expect(timetableIn(client()).map(timetable => timetable.generated_at)).toEqual(['2026-10-29T03:00:00.000Z', '2026-10-30T03:00:00.000Z'])
    })

    it('counts 03:00 on the display time zone\'s clock across a change of the clocks', () => {
      // London goes back an hour on Sunday 25 October 2026, so 03:00 is 03:00 GMT the day after, and 02:00 UTC would be wrong.
      vi.setSystemTime(new Date('2027-03-27T12:00:00Z'))
      const { client } = setup({ library, chosen: { hallway: 'nights' }, config: { ...CONFIG, discovery: false } })
      client().up()
      client().clear()

      // Summer time starts on Sunday 28 March 2027 at 01:00 UTC, so 03:00 on the 28th is 02:00 UTC.
      vi.advanceTimersByTime(14 * 60 * 60 * 1000)
      expect(timetableIn(client()).map(timetable => timetable.generated_at)).toEqual(['2027-03-28T02:00:00.000Z'])
    })

    it('sends nothing at 03:00 while the connection is down, and starts again from connect', () => {
      const { client } = setup({ library, chosen: { hallway: 'nights' }, config: { ...CONFIG, discovery: false } })
      client().up()
      client().down()
      client().clear()

      vi.advanceTimersByTime(16 * 60 * 60 * 1000)
      expect(timetableIn(client())).toEqual([])

      client().up()
      expect(timetableIn(client())).toHaveLength(1)
    })

    it('sends it again when the broker never took it', () => {
      const { client, bus, scheduleLibrary } = setup({ library: [NIGHTS], chosen: { hallway: 'nights' }, config: { ...CONFIG, discovery: false } })
      client().up()
      client().clear()

      // Only the windows change, so the timetable is the one thing published.
      scheduleLibrary[0] = { ...NIGHTS, entries: [{ ...NIGHTS.entries[0]!, from: '23:00' }] }
      client().failNextPublish = new Error('Connection closed')
      bus.emit('schedules.updated', { schedules: [] })
      expect(timetableIn(client())).toHaveLength(1)

      bus.emit('schedules.updated', { schedules: [] })
      expect(timetableIn(client())).toHaveLength(2)
    })

    it('stops the daily timer with the bridge, so nothing is published afterwards', async () => {
      const { client, bridge } = setup({ library, chosen: { hallway: 'nights' }, config: { ...CONFIG, discovery: false } })
      client().up()
      await bridge.stop()
      client().clear()

      vi.advanceTimersByTime(3 * 24 * 60 * 60 * 1000)

      expect(client().published).toEqual([])
      expect(vi.getTimerCount()).toBe(0)
    })

    it('logs a library that can\'t be read and still publishes the rest', () => {
      const bridgeLog = { info: vi.fn(), warn: vi.fn(), error: vi.fn() }
      const client = new FakeClient('mqtt://broker.local:1883', { will: { topic: 'wallcal/hallway/availability' } } as IClientOptions)
      const bridge = createMqttBridge({
        config: CONFIG,
        displays: [{ id: 'hallway', name: 'Hallway' }],
        timeZone: 'Europe/London',
        schedules: () => { throw new Error('database is locked') },
        control: { getState: () => defaultDisplayState(), weekStartOf: () => 'monday', applyCommand: vi.fn() } as never,
        bus: createEventBus(),
        connect: () => client,
        log: bridgeLog,
      })
      bridges.push(bridge)

      client.up()

      expect(bridgeLog.error).toHaveBeenCalledWith('[mqtt] hallway: could not read the schedules: database is locked')
      expect(client.payloadsOn('wallcal/hallway/view/state')).toEqual(['month'])
      expect(client.payloadsOn('wallcal/hallway/schedule/state')).toEqual([''])
      expect(JSON.parse(client.payloadsOn(TIMETABLE)[0]!)).toMatchObject({ windows: [] })
    })
  })
})

// PR 5.17: custom layouts in Home Assistant.
describe('layouts', () => {
  const KITCHEN: LayoutSummary = { id: 'kitchen', name: 'Kitchen board', components: ['week', 'agenda'] }
  const SLIDES: LayoutSummary = { id: 'slides', name: 'Slides', components: ['photo'] }
  const SET = 'wallcal/hallway/layout/set'
  const STATE = 'wallcal/hallway/layout/state'
  const SELECT = 'homeassistant/select/wallcal_hallway/layout/config'
  const selectsIn = (client: FakeClient) => client.published.filter(message => message.topic === SELECT)

  it('subscribes to the layout topic along with the other command topics', () => {
    const { client } = setup({ config: { ...CONFIG, discovery: false } })

    client().up()

    expect(client().subscribed[0]!.topics).toContain(SET)
  })

  it('shows the layout named by id or by exact name, as the select in Home Assistant sends the name', () => {
    const { client, control, states } = setup({ layouts: [KITCHEN, SLIDES] })
    client().up()

    client().message(SET, 'Kitchen board')
    expect(states.get('hallway')).toMatchObject({ view: 'custom', layout: 'kitchen' })
    client().message(SET, 'slides')
    expect(states.get('hallway')).toMatchObject({ view: 'custom', layout: 'slides' })

    expect(control.applyCommand.mock.calls).toEqual([
      ['hallway', { type: 'set_layout', layout: 'kitchen' }],
      ['hallway', { type: 'set_layout', layout: 'slides' }],
    ])
  })

  it('warns about and ignores a layout it does not know, a name in the wrong case and an empty payload', () => {
    const { client, control, log } = setup({ layouts: [KITCHEN] })
    client().up()

    client().message(SET, 'Garage')
    client().message(SET, 'kitchen board')
    client().message(SET, '')

    expect(control.applyCommand).not.toHaveBeenCalled()
    expect(log.warn).toHaveBeenCalledTimes(3)
    expect(log.warn).toHaveBeenCalledWith('[mqtt] hallway: ignored a message: layout/set: must be the id or exact name of a layout (got "Garage")')
  })

  it('ignores a retained layout message like every other command', () => {
    const { client, control, log } = setup({ layouts: [KITCHEN] })
    client().up()

    client().message(SET, 'kitchen', true)

    expect(control.applyCommand).not.toHaveBeenCalled()
    expect(log.warn).toHaveBeenCalledWith(`[mqtt] hallway: ignored the retained message on ${SET} (publish an empty retained message there to remove it)`)
  })

  it('logs a layout the control refuses, without throwing', () => {
    const { client, control, log } = setup({ layouts: [KITCHEN] })
    control.applyCommand.mockImplementationOnce(() => { throw new Error('Unknown layout "kitchen"') })
    client().up()

    client().message(SET, 'kitchen')

    expect(log.error).toHaveBeenCalledWith('[mqtt] hallway: could not apply the command from layout/set: Unknown layout "kitchen"')
  })

  it('publishes the name of the layout on the wall, pre-made or not, and again when it changes', () => {
    const { client, control } = setup({ layouts: [KITCHEN, SLIDES] })
    client().up()

    control.applyCommand('hallway', { type: 'set_layout', layout: 'kitchen' })
    control.applyCommand('hallway', { type: 'set_layout', layout: 'slides' })
    control.applyCommand('hallway', { type: 'set_view', view: 'agenda' })

    expect(client().payloadsOn(STATE)).toEqual(['Month', 'Kitchen board', 'Slides', 'Agenda'])
    expect(client().published.find(message => message.topic === STATE)).toMatchObject({ qos: 1, retain: true })
  })

  it('offers the layout names in the discovery config, and republishes it with the state when the layouts change', () => {
    const { client, bus, library, states } = setup({ layouts: [KITCHEN] })
    client().up()
    expect(JSON.parse(selectsIn(client())[0]!.payload)).toMatchObject({ options: [...PREMADE_NAMES, 'Kitchen board'] })
    states.set('hallway', { ...defaultDisplayState(), view: 'custom', layout: 'kitchen' })
    bus.emit('state.updated', { displayId: 'hallway', state: states.get('hallway')! })
    expect(client().payloadsOn(STATE)).toEqual(['Month', 'Kitchen board'])

    library.splice(0, library.length, SLIDES, { ...KITCHEN, name: 'Kitchen wall' })
    bus.emit('layouts.updated', { layouts: [] })

    expect(JSON.parse(selectsIn(client()).at(-1)!.payload)).toMatchObject({ options: [...PREMADE_NAMES, 'Slides', 'Kitchen wall'] })
    expect(client().payloadsOn(STATE)).toEqual(['Month', 'Kitchen board', 'Kitchen wall'])
  })

  it('shows a pre-made layout by its name or its view, and one of the user\'s with the same name by that name', () => {
    const { client, control } = setup({ layouts: [{ ...KITCHEN, name: 'Week' }] })
    client().up()

    client().message(SET, 'Photo frame')
    client().message(SET, 'week_parts')
    client().message(SET, 'Week')
    client().message(SET, 'Week (pre-made)')

    expect(control.applyCommand.mock.calls.map(([, command]) => command)).toEqual([
      { type: 'set_view', view: 'photo' },
      { type: 'set_view', view: 'week_parts' },
      { type: 'set_layout', layout: 'kitchen' },
      { type: 'set_view', view: 'week' },
    ])
  })

  it('offers the pre-made layouts when there are no others, and leaves discovery alone when it is off', () => {
    const withoutLayouts = setup()
    withoutLayouts.client().up()
    expect(JSON.parse(selectsIn(withoutLayouts.client())[0]!.payload)).toMatchObject({ options: PREMADE_NAMES })

    const off = setup({ config: { ...CONFIG, discovery: false }, layouts: [KITCHEN] })
    off.client().up()
    off.library.push(SLIDES)
    off.client().clear()
    off.bus.emit('layouts.updated', { layouts: [] })
    expect(off.client().published.filter(message => message.topic.startsWith('homeassistant/'))).toEqual([])
  })

  it('does nothing about a layouts change while the connection is down or once it is stopped', async () => {
    const { client, bus, library, bridge } = setup({ layouts: [KITCHEN] })
    client().up()
    client().down()
    client().clear()

    library.push(SLIDES)
    bus.emit('layouts.updated', { layouts: [] })
    expect(client().published).toEqual([])

    await bridge.stop()
    client().clear()
    bus.emit('layouts.updated', { layouts: [] })
    expect(client().published).toEqual([])
  })
})

describe('shared photos', () => {
  const ID = 'a'.repeat(64)
  const OTHER = 'b'.repeat(64)
  const SET = 'wallcal/hallway/shared/set'
  const STATE = 'wallcal/hallway/shared/state'
  const BINARY_SENSOR = 'homeassistant/binary_sensor/wallcal_hallway/shared_photo/config'
  const HINT = 'shared/set: must be OFF, a JSON array of photo ids, or a JSON object like {"photos":["<id>"],"minutes":5}'

  it('publishes shared/state retained: OFF, then ON while a share holds the wall, then OFF again', () => {
    const { client, control } = setup()
    client().up()
    expect(client().published.filter(message => message.topic === STATE)).toEqual([{ topic: STATE, payload: 'OFF', qos: 1, retain: true }])

    client().clear()
    control.applyCommand('hallway', { type: 'show_shared', photos: [ID], wake: true })
    expect(client().published.filter(message => message.topic === STATE)).toEqual([{ topic: STATE, payload: 'ON', qos: 1, retain: true }])

    client().clear()
    control.applyCommand('hallway', { type: 'end_shared' })
    expect(client().payloadsOn(STATE)).toEqual(['OFF'])
  })

  it('subscribes to shared/set, and has the Shared photo binary sensor in the discovery configs', () => {
    const { client } = setup()

    client().up()

    expect(client().subscribed[0]!.topics).toContain(SET)
    const config = JSON.parse(client().published.find(message => message.topic === BINARY_SENSOR)!.payload)
    expect(config).toMatchObject({ name: 'Shared photo', state_topic: STATE, payload_on: 'ON', payload_off: 'OFF' })
  })

  it('shows the photos from a JSON object or a bare array, with the hold and wake it gives', () => {
    const { client, control, states } = setup()
    client().up()

    client().message(SET, JSON.stringify({ photos: [ID, OTHER], minutes: 15, wake: false }))
    expect(control.applyCommand).toHaveBeenLastCalledWith('hallway', { type: 'show_shared', photos: [ID, OTHER], minutes: 15, wake: false })
    expect(states.get('hallway')!.shared).toMatchObject({ photos: [ID, OTHER], index: 0 })

    client().message(SET, JSON.stringify([OTHER]))
    expect(control.applyCommand).toHaveBeenLastCalledWith('hallway', { type: 'show_shared', photos: [OTHER], wake: true })
    expect(states.get('hallway')!.shared).toMatchObject({ photos: [OTHER] })
  })

  it('ends the share on OFF', () => {
    const { client, control, states } = setup()
    client().up()
    client().message(SET, JSON.stringify([ID]))

    client().message(SET, 'OFF')

    expect(control.applyCommand).toHaveBeenLastCalledWith('hallway', { type: 'end_shared' })
    expect(states.get('hallway')!.shared).toBeNull()
  })

  it('warns about a payload it cannot read, quoting at most 60 characters, and ignores it', () => {
    const { client, control, log } = setup()
    client().up()
    control.applyCommand.mockClear()

    client().message(SET, 'show me something')
    client().message(SET, JSON.stringify({ photos: ['nope'] }))
    client().message(SET, JSON.stringify({ photos: [ID], colour: 'red' }))
    client().message(SET, JSON.stringify({ photos: [] }))
    client().message(SET, 'x'.repeat(100))

    expect(control.applyCommand).not.toHaveBeenCalled()
    expect(log.warn).toHaveBeenCalledTimes(5)
    expect(log.warn).toHaveBeenCalledWith(`[mqtt] hallway: ignored a message: ${HINT} (got "show me something")`)
    expect(log.warn).toHaveBeenCalledWith(`[mqtt] hallway: ignored a message: ${HINT} (got "${'x'.repeat(60)}…")`)
    expect(log.error).not.toHaveBeenCalled()
  })

  it('logs a photo that is not stored as a warning and drops it', () => {
    const { client, control, log } = setup()
    client().up()
    control.applyCommand.mockImplementationOnce(() => {
      throw new UnknownSharedPhotoError(ID)
    })

    client().message(SET, JSON.stringify([ID]))

    expect(log.warn).toHaveBeenCalledWith(`[mqtt] hallway: ignored a message: shared/set: Unknown shared photo "${ID}"`)
    expect(log.error).not.toHaveBeenCalled()
  })

  it('logs any other failure as an error', () => {
    const { client, control, log } = setup()
    client().up()
    control.applyCommand.mockImplementationOnce(() => {
      throw new Error('disk full')
    })

    client().message(SET, 'OFF')

    expect(log.error).toHaveBeenCalledWith('[mqtt] hallway: could not apply the command from shared/set: disk full')
  })

  it('ignores a retained message, like every other set topic', () => {
    const { client, control, log } = setup()
    client().up()
    control.applyCommand.mockClear()

    client().message(SET, JSON.stringify([ID]), true)

    expect(control.applyCommand).not.toHaveBeenCalled()
    expect(log.warn).toHaveBeenCalledWith(`[mqtt] hallway: ignored the retained message on ${SET} (publish an empty retained message there to remove it)`)
  })
})

describe('the screen route and back end', () => {
  const ROUTE = `wallcal/hallway/${PI_SCREEN_ROUTE_TOPIC}`
  const BACKEND = `wallcal/hallway/${PI_SCREEN_BACKEND_TOPIC}`

  it('publishes pi/screen/route retained as agent for a display without a monitor block, or one without power', () => {
    const plain = setup()
    plain.client().up()
    const noPower = setup({ monitors: { hallway: { track_input: true, power: false } } })
    noPower.client().up()

    for (const { client } of [plain, noPower]) {
      expect(client().published.filter(message => message.topic === ROUTE)).toEqual([{ topic: ROUTE, payload: 'agent', qos: 1, retain: true }])
    }
  })

  it('publishes pi/screen/route as homeassistant when the monitor has power, on every connect', () => {
    const { client } = setup({ monitors: { hallway: { track_input: true, power: true } } })

    client().up()
    client().up()

    expect(client().payloadsOn(ROUTE)).toEqual(['homeassistant', 'homeassistant'])
  })

  it('keeps the back end the agent says, and shows it in the status', () => {
    const { bridge, client } = setup()
    client().up()
    expect(bridge.status()[0]!.screenBackend).toBeNull()

    client().message(BACKEND, 'cec', true)
    expect(bridge.status()[0]!.screenBackend).toBe('cec')

    client().message(BACKEND, 'output')
    expect(bridge.status()[0]!.screenBackend).toBe('output')
  })

  it('takes an empty message as not known, without a warning', () => {
    const { bridge, client, log } = setup()
    client().up()
    client().message(BACKEND, 'cec', true)

    client().message(BACKEND, '', true)

    expect(bridge.status()[0]!.screenBackend).toBeNull()
    expect(log.warn).not.toHaveBeenCalled()
  })

  it.each(['CEC', 'hdmi', 'black '])('warns about the payload %j and keeps the last back end', (payload) => {
    const { bridge, client, log } = setup()
    client().up()
    client().message(BACKEND, 'cec', true)

    client().message(BACKEND, payload, true)

    expect(bridge.status()[0]!.screenBackend).toBe('cec')
    expect(log.warn).toHaveBeenCalledTimes(1)
    expect(log.warn.mock.calls[0]![0]).toContain('pi/screen/backend: must be black, cec or output')
  })
})

describe('the Pi agent\'s settings (issue 219)', () => {
  const STATE = 'wallcal/hallway/pi/settings/state'
  const RESULT = 'wallcal/hallway/pi/settings/result'
  const SET = 'wallcal/hallway/pi/settings/set'
  const RESTART = 'wallcal/hallway/pi/agent/restart'
  const SETTINGS = {
    schema: 1,
    revision: 3,
    agent_version: '0.9.0',
    editable: true,
    available: { sensors: { button: false, presence: true, light: false }, inputs: [{ id: 'camera', type: 'camera' }] },
    values: { 'presence.inputs.camera.light': { scale: 1, gain_unity: null }, 'fallback.enabled': true },
    source: { 'presence.inputs.camera.light': 'remote', 'fallback.enabled': 'default' },
  }

  function lastRequest(client: { payloadsOn: (topic: string) => string[] }, topic: string): Record<string, unknown> {
    const payloads = client.payloadsOn(topic)
    return JSON.parse(payloads[payloads.length - 1]!) as Record<string, unknown>
  }

  it('keeps the retained settings, clears them on an empty message, and warns about ones it can\'t read', () => {
    const { bridge, client, log } = setup()
    client().up()
    expect(bridge.piSettings('hallway')).toEqual({ connected: true, state: null })
    expect(bridge.piSettings('nowhere')).toEqual({ connected: false, state: null })

    client().message(STATE, JSON.stringify(SETTINGS), true)
    expect(bridge.piSettings('hallway').state).toMatchObject({ revision: 3, agent_version: '0.9.0' })

    client().message(STATE, JSON.stringify({ ...SETTINGS, schema: 2 }), true)
    expect(bridge.piSettings('hallway').state).toMatchObject({ revision: 3 })
    expect(log.warn).toHaveBeenCalledWith(expect.stringContaining('ignored a message on pi/settings/state'))

    client().message(STATE, '', true)
    expect(bridge.piSettings('hallway').state).toBeNull()
  })

  it('sends a change, not retained, and resolves with the answer that has its request id', async () => {
    const { bridge, client } = setup()
    client().up()

    const pending = bridge.changePiSettings('hallway', { base_revision: 3, changes: { 'presence.inputs.camera.light': true }, reset: [] })
    const request = lastRequest(client(), SET)
    expect(request).toMatchObject({ base_revision: 3, changes: { 'presence.inputs.camera.light': true }, reset: [] })
    expect(client().published.find(message => message.topic === SET)).toMatchObject({ qos: 1, retain: false })

    // Someone else's answer, and a retained one, are not this request's.
    client().message(RESULT, JSON.stringify({ request_id: 'other', ok: true, revision: 9, applied: 'unchanged', errors: [] }))
    client().message(RESULT, JSON.stringify({ request_id: request.request_id, ok: true, revision: 9, applied: 'unchanged', errors: [] }), true)
    client().message(RESULT, JSON.stringify({ request_id: request.request_id, ok: true, revision: 4, applied: 'reloading', errors: [] }))

    await expect(pending).resolves.toEqual({ kind: 'answer', result: { request_id: request.request_id, ok: true, revision: 4, applied: 'reloading', errors: [] } })
  })

  it('times out when the agent doesn\'t answer, and sends nothing while the connection is down', async () => {
    const { bridge, client, log } = setup()
    await expect(bridge.changePiSettings('hallway', { base_revision: null, changes: {}, reset: ['light.report_seconds'] })).resolves.toEqual({ kind: 'offline' })
    client().up()

    const pending = bridge.restartPiAgent('hallway')
    expect(Object.keys(lastRequest(client(), RESTART))).toEqual(['request_id'])
    vi.advanceTimersByTime(PI_SETTINGS_WAIT_MS)

    await expect(pending).resolves.toEqual({ kind: 'timeout' })
    expect(log.warn).toHaveBeenCalledWith(`[mqtt] hallway: the Pi agent did not answer the request to restart within ${PI_SETTINGS_WAIT_MS / 1000} s`)
  })

  it('lets go of a waiting request when it stops', async () => {
    const { bridge, client } = setup()
    client().up()
    const pending = bridge.restartPiAgent('hallway')
    const snapshot = bridge.piSnapshot('hallway', 'camera')

    await bridge.stop()

    await expect(pending).resolves.toEqual({ kind: 'offline' })
    await expect(snapshot).resolves.toEqual({ kind: 'offline' })
  })

  it('asks for a snapshot, not retained, and resolves with the picture that has its request id', async () => {
    const SNAPSHOT_GET = 'wallcal/hallway/pi/camera/snapshot/get'
    const SNAPSHOT = 'wallcal/hallway/pi/camera/snapshot'
    const { bridge, client, log } = setup()
    client().up()

    const pending = bridge.piSnapshot('hallway', 'camera')
    const request = lastRequest(client(), SNAPSHOT_GET)
    expect(Object.keys(request)).toEqual(['request_id', 'input'])
    expect(request.input).toBe('camera')
    expect(client().published.find(message => message.topic === SNAPSHOT_GET)).toMatchObject({ qos: 1, retain: false })

    const picture = { request_id: request.request_id, input: 'camera', ok: true, jpeg: '/9j/AAAA', width: 480, height: 270 }
    client().message(SNAPSHOT, JSON.stringify({ ...picture, request_id: 'other' }))
    client().message(SNAPSHOT, JSON.stringify(picture), true)
    client().message(SNAPSHOT, JSON.stringify(picture))

    await expect(pending).resolves.toEqual({ kind: 'answer', snapshot: picture })
    // Never logged: it is a picture of the room.
    expect(JSON.stringify([log.info.mock.calls, log.warn.mock.calls])).not.toContain('/9j/AAAA')
  })

  it('times out when no snapshot comes, and sends nothing while the connection is down', async () => {
    const { bridge, client } = setup()
    await expect(bridge.piSnapshot('hallway', 'camera')).resolves.toEqual({ kind: 'offline' })
    client().up()

    const pending = bridge.piSnapshot('hallway', 'camera')
    vi.advanceTimersByTime(PI_SETTINGS_WAIT_MS)

    await expect(pending).resolves.toEqual({ kind: 'timeout' })
  })
})
