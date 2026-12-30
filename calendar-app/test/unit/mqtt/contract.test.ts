import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import Ajv2020 from 'ajv/dist/2020'
import type { ValidateFunction } from 'ajv/dist/2020'
import { describe, expect, it } from 'vitest'
import { commandSchema } from '../../../shared/display'
import type { DisplayState } from '../../../shared/display'
import { defaultDisplayState } from '../../../server/control/commands'
import {
  AVAILABILITY_TOPIC,
  BUTTON_GESTURES,
  COMMAND_TOPICS,
  LAST_SYNC_TOPIC,
  MONITOR_INPUT_TOPIC,
  monitorInputPayload,
  lastSyncPayload,
  LAYOUT_SET_TOPIC,
  LAYOUT_STATE_TOPIC,
  layoutStatePayload,
  OFFLINE,
  ONLINE,
  parseButtonPayload,
  parseCameraStatePayload,
  parseCommandPayload,
  parseIlluminancePayload,
  parseLayoutPayload,
  parsePresenceDetailPayload,
  parsePresencePayload,
  parseSchedulePausedPayload,
  parseSchedulePayload,
  parseScreenInputPayload,
  PI_BUTTON_TOPIC,
  PI_CAMERA_SET_TOPIC,
  PI_AGENT_RESTART_TOPIC,
  PI_KIOSK_SET_TOPIC,
  PI_SETTINGS_RESULT_TOPIC,
  PI_SETTINGS_SET_TOPIC,
  PI_SETTINGS_STATE_TOPIC,
  PI_CAMERA_STATE_TOPIC,
  PI_PRESENCE_DETAIL_TOPIC,
  cameraSetPayload,
  PI_ILLUMINANCE_TOPIC,
  PI_PRESENCE_TOPIC,
  PI_SCREEN_BACKEND_TOPIC,
  PI_SCREEN_INPUT_TOPIC,
  PI_SCREEN_ROUTE_TOPIC,
  parseScreenBackendPayload,
  piScreenRoutePayload,
  PI_SCREEN_TOPIC,
  PI_SCREEN_WALL_PAYLOAD,
  piScreenPayload,
  PI_SCREEN_SCHEDULE_TOPIC,
  PI_CAMERA_IGNORED_TOPIC,
  piCameraIgnoredPayload,
  piScreenSchedulePayload,
  SCHEDULE_NEXT_TOPIC,
  SCHEDULE_PAUSED_SET_TOPIC,
  SCHEDULE_PAUSED_STATE_TOPIC,
  schedulePausedPayload,
  SCHEDULE_SET_TOPIC,
  SCHEDULE_STATE_TOPIC,
  scheduleStatePayload,
  SCHEDULE_OVERRIDE_TOPIC,
  scheduleOverridePayload,
  SCHEDULE_STEP_TOPIC,
  scheduleStepPayload,
  parseSharedPayload,
  SHARED_SET_TOPIC,
  SHARED_STATE_TOPIC,
  sharedStatePayload,
  SPECIAL_DAY_ATTRIBUTES_TOPIC,
  SPECIAL_DAY_TOPIC,
  specialDayAttributesPayload,
  specialDayPayload,
  STATE_TOPICS,
  statePayloads,
} from '../../../server/mqtt/topics'
import type { CommandTopic, StateTopic } from '../../../server/mqtt/topics'

// The app against contracts/mqtt.json, the file the pi agent's tests check too.
// The topics must match, and so must the payloads: whatever the contract calls
// valid, the app parses, and whatever it calls invalid, the app rejects.

type Direction = 'to_app' | 'from_app' | 'to_pi' | 'from_pi'

interface ContractTopic {
  direction: Direction
  retained: boolean
  description: string
  payload: { encoding: 'text' | 'json' | 'any', schema?: object, empty?: 'clear' }
  examples: string[]
  invalid_examples: string[]
}

interface Contract {
  $comment: string
  version: number
  base: string
  topics: Record<string, ContractTopic>
}

const contract = JSON.parse(readFileSync(fileURLToPath(new URL('../../../../contracts/mqtt.json', import.meta.url)), 'utf8')) as Contract
const names = Object.keys(contract.topics)
const entries = Object.entries(contract.topics)

const ajv = new Ajv2020({ strict: true })
const validators = new Map<string, ValidateFunction>()
for (const [name, topic] of entries) {
  if (topic.payload.schema) validators.set(name, ajv.compile(topic.payload.schema))
}

/** Whether the contract calls `payload` valid for `name`. Empty means clear where the topic allows it. */
function contractAccepts(name: string, payload: string): boolean {
  const { payload: spec } = contract.topics[name]!
  if (spec.encoding === 'any') return true
  if (spec.empty === 'clear' && payload.trim() === '') return true
  const validate = validators.get(name)!
  if (spec.encoding === 'text') return validate(payload)
  let json: unknown
  try {
    json = JSON.parse(payload)
  } catch {
    return false
  }
  return validate(json)
}

const sorted = (list: readonly string[]): string[] => [...list].sort()
const namesWhere = (test: (topic: ContractTopic, name: string) => boolean): string[] =>
  sorted(entries.filter(([name, topic]) => test(topic, name)).map(([name]) => name))

describe('the contract file', () => {
  it('says what it is, its version and its base', () => {
    expect(contract.$comment).toMatch(/Vitest.*pytest/)
    expect(contract.version).toBe(1)
    expect(contract.base).toBe('wallcal/{display_id}')
  })

  it.each(names)('%s is described fully', (name) => {
    const topic = contract.topics[name]!

    expect(['to_app', 'from_app', 'to_pi', 'from_pi']).toContain(topic.direction)
    expect(typeof topic.retained).toBe('boolean')
    expect(topic.description.length).toBeGreaterThan(10)
    expect(['text', 'json', 'any']).toContain(topic.payload.encoding)
    expect(topic.examples.length).toBeGreaterThan(0)
    expect(Array.isArray(topic.invalid_examples)).toBe(true)
  })

  it('has a schema for every topic that takes a particular payload', () => {
    for (const [name, topic] of entries) {
      expect(Boolean(topic.payload.schema), name).toBe(topic.payload.encoding !== 'any')
    }
  })

  it('allows an empty payload to clear only on overlay/set', () => {
    expect(namesWhere(topic => topic.payload.empty !== undefined)).toEqual(['overlay/set'])
    expect(contract.topics['overlay/set']!.payload.empty).toBe('clear')
  })

  it('gives invalid examples to every topic that has a closed set of payloads', () => {
    // special_day/state is a free name, and photo/next, refresh and schedule/next/set take anything.
    const open = ['special_day/state', 'photo/next', 'refresh', 'show_wall', 'schedule/next/set']

    for (const [name, topic] of entries) {
      if (!open.includes(name)) expect(topic.invalid_examples.length, name).toBeGreaterThan(0)
    }
  })

  it.each(entries.filter(([, topic]) => topic.payload.encoding !== 'any').map(([name]) => name))('%s: every example passes its schema and no invalid example does', (name) => {
    const topic = contract.topics[name]!

    for (const payload of topic.examples) expect(contractAccepts(name, payload), `example ${JSON.stringify(payload)}`).toBe(true)
    for (const payload of topic.invalid_examples) expect(contractAccepts(name, payload), `invalid example ${JSON.stringify(payload)}`).toBe(false)
  })
})

describe('the topics', () => {
  it('has the app\'s command topics, the layout, shared and schedule topics, and only those, going to the app', () => {
    expect(namesWhere(topic => topic.direction === 'to_app')).toEqual(sorted([...COMMAND_TOPICS, LAYOUT_SET_TOPIC, SHARED_SET_TOPIC, SCHEDULE_SET_TOPIC, SCHEDULE_PAUSED_SET_TOPIC, SCHEDULE_NEXT_TOPIC]))
  })

  it('has the app\'s state, layout, availability, last sync, monitor input and special day topics (and its attributes) going out of the app, and only those', () => {
    const published = [...STATE_TOPICS, LAYOUT_STATE_TOPIC, SHARED_STATE_TOPIC, SCHEDULE_STATE_TOPIC, SCHEDULE_PAUSED_STATE_TOPIC, SCHEDULE_STEP_TOPIC, SCHEDULE_OVERRIDE_TOPIC, AVAILABILITY_TOPIC, LAST_SYNC_TOPIC, MONITOR_INPUT_TOPIC, SPECIAL_DAY_TOPIC, SPECIAL_DAY_ATTRIBUTES_TOPIC]

    expect(namesWhere(topic => topic.direction === 'from_app')).toEqual(sorted(published))
  })

  it('has pi/camera/set, pi/camera/ignored, pi/kiosk/set, pi/screen/set, pi/screen/route and pi/screen/schedule as the topics to publish to the pi agent, the screen topics and the timetable retained and the camera and kiosk switches not', () => {
    expect(namesWhere(topic => topic.direction === 'to_pi')).toEqual([PI_AGENT_RESTART_TOPIC, PI_CAMERA_IGNORED_TOPIC, 'pi/camera/set', 'pi/camera/snapshot/get', PI_KIOSK_SET_TOPIC, PI_SCREEN_ROUTE_TOPIC, PI_SCREEN_SCHEDULE_TOPIC, PI_SCREEN_TOPIC, 'pi/settings/camera_light/set', 'pi/settings/camera_light_scale/set', 'pi/settings/fallback/set', PI_SETTINGS_SET_TOPIC])
    expect(contract.topics[PI_SETTINGS_SET_TOPIC]!.retained).toBe(false)
    expect(contract.topics[PI_AGENT_RESTART_TOPIC]!.retained).toBe(false)
    expect(contract.topics[PI_SETTINGS_STATE_TOPIC]!.retained).toBe(true)
    expect(contract.topics[PI_SETTINGS_RESULT_TOPIC]!.retained).toBe(false)
    expect(contract.topics[PI_SCREEN_SCHEDULE_TOPIC]!.retained).toBe(true)
    expect(contract.topics[PI_KIOSK_SET_TOPIC]!.retained).toBe(false)
    expect(contract.topics[PI_SCREEN_ROUTE_TOPIC]!.retained).toBe(true)
    expect(contract.topics[PI_SCREEN_TOPIC]!.retained).toBe(true)
    expect(contract.topics['pi/camera/set']!.retained).toBe(false)
  })

  it('has the pi agent\'s topics under pi/', () => {
    expect(namesWhere(topic => topic.direction === 'from_pi' || topic.direction === 'to_pi')).toEqual(namesWhere((_, name) => name.startsWith('pi/')))
  })

  it('has a state topic for each setting the app takes a command for, and the other way round', () => {
    const settings = COMMAND_TOPICS.filter(topic => topic.endsWith('/set')).map(topic => topic.replace(/\/set$/, ''))
    const states = STATE_TOPICS.map(topic => topic.replace(/\/state$/, ''))

    expect(sorted(states)).toEqual(sorted(settings))
  })

  it('retains state, layout, availability, last sync and special day, and does not retain commands', () => {
    for (const name of [...STATE_TOPICS, LAYOUT_STATE_TOPIC, SHARED_STATE_TOPIC, SCHEDULE_STATE_TOPIC, SCHEDULE_PAUSED_STATE_TOPIC, SCHEDULE_STEP_TOPIC, SCHEDULE_OVERRIDE_TOPIC, AVAILABILITY_TOPIC, LAST_SYNC_TOPIC, MONITOR_INPUT_TOPIC, SPECIAL_DAY_TOPIC, SPECIAL_DAY_ATTRIBUTES_TOPIC]) expect(contract.topics[name]!.retained, name).toBe(true)
    for (const name of [...COMMAND_TOPICS, LAYOUT_SET_TOPIC, SHARED_SET_TOPIC, SCHEDULE_SET_TOPIC, SCHEDULE_PAUSED_SET_TOPIC, SCHEDULE_NEXT_TOPIC]) expect(contract.topics[name]!.retained, name).toBe(false)
  })
})

describe('command payloads', () => {
  const commandTopics = (COMMAND_TOPICS as readonly CommandTopic[]).map(name => [name, contract.topics[name]!] as const)

  it.each(commandTopics.map(([name]) => name))('%s: the app parses every example and rejects every invalid example', (name) => {
    const topic = contract.topics[name as CommandTopic]!

    for (const payload of topic.examples) {
      expect(parseCommandPayload(name as CommandTopic, payload), `example ${JSON.stringify(payload)}`).toMatchObject({ ok: true })
    }
    for (const payload of topic.invalid_examples) {
      expect(parseCommandPayload(name as CommandTopic, payload), `invalid example ${JSON.stringify(payload)}`).toMatchObject({ ok: false })
    }
  })

  // Payloads that are not in the contract's examples, to catch the app and the schema drifting apart.
  const extra: Record<CommandTopic, string[]> = {
    'view/set': ['week', 'photo', 'MONTH', 'next ', ' next', 'm'],
    'month/set': ['2026-01', '2026-12', '1999-12', '0000-01', '9999-12', '2026-10-01', '2026-ab', ' 2026-10', 'PREV'],
    'week/set': ['2026-01-01', '2026-12-31', '0000-01-01', '9999-12-31', '2026-13-01', '2026-00-10', '2026-10-32', '2026-10-00', '2026-1-01', '2026-10-1', ' 2026-10-01', '2026-10-01 ', 'NEXT'],
    'screen/set': ['on', 'off', 'On', 'OFF', 'standby', '0'],
    'photo_source/set': ['immich', 'google', 'local', 'LOCAL', 'photos'],
    'brightness/set': ['0', '1', '9', '10', '99', '100', '0.0', '100.0', '99.00', '100.1', '101.0', '0100', '1000', '-0', '1.', '1.05', ' 5', '5 ', '٥'],
    'auto_presence/set': ['ON', 'OFF', 'On', 'oFF', 'yes', 'ON\n'],
    'auto_brightness/set': ['ON', 'OFF', 'On', 'oFF', 'yes', 'ON\n'],
    'overlay/set': [
      '{"text":"a"}',
      '{"text":"a","icon":"b","ttl":1}',
      '{"text":"a","ttl":604800}',
      '{"text":"a","ttl":604801}',
      `{"text":"${'x'.repeat(200)}"}`,
      `{"text":"${'x'.repeat(201)}"}`,
      `{"text":"a","icon":"${'i'.repeat(50)}"}`,
      `{"text":"a","icon":"${'i'.repeat(51)}"}`,
      '{"text":"a","ttl":null}',
      '{"text":"a","icon":null}',
      '{"text":null}',
      '{"text":"a","ttl":60.0}',
      '{"text":"a","extra":1}',
      '{"ttl":60}',
      '[{"text":"a"}]',
      '0',
      'true',
      '   ',
      '{',
    ],
    'photo/next': ['', 'anything'],
    'refresh': ['', 'anything'],
    'show_wall': ['', 'anything'],
  }

  it.each(Object.keys(extra))('%s: the app and the contract agree on every other payload', (name) => {
    for (const payload of extra[name as CommandTopic]) {
      const accepted = parseCommandPayload(name as CommandTopic, payload).ok
      expect(accepted, `${name} ${JSON.stringify(payload)}`).toBe(contractAccepts(name, payload))
    }
  })
})

describe('the layout topics', () => {
  const layouts = [
    { id: 'kitchen', name: 'Kitchen board', components: ['week' as const] },
    { id: 'slides', name: 'Slides', components: ['photo' as const] },
  ]

  it('takes a layout\'s id or exact name on the set topic: the app parses every example and rejects every invalid example', () => {
    const topic = contract.topics[LAYOUT_SET_TOPIC]!

    for (const payload of topic.examples) expect(parseLayoutPayload(payload, layouts), `example ${JSON.stringify(payload)}`).toMatchObject({ ok: true, command: { type: payload === 'Month' ? 'set_view' : 'set_layout' } })
    for (const payload of topic.invalid_examples) expect(parseLayoutPayload(payload, layouts), `invalid example ${JSON.stringify(payload)}`).toMatchObject({ ok: false })
  })

  it('turns the name or the id into the layout\'s id, and nothing else', () => {
    expect(parseLayoutPayload('Kitchen board', layouts)).toEqual({ ok: true, command: { type: 'set_layout', layout: 'kitchen' } })
    expect(parseLayoutPayload('slides', layouts)).toEqual({ ok: true, command: { type: 'set_layout', layout: 'slides' } })
    for (const payload of ['kitchen board', 'Kitchen board ', 'KITCHEN', ' slides', '']) expect(parseLayoutPayload(payload, layouts).ok, JSON.stringify(payload)).toBe(false)
    expect(parseLayoutPayload('kitchen', [])).toMatchObject({ ok: false })
  })

  it('prefers a name over an id when a payload is both', () => {
    const clash = [{ id: 'a', name: 'b', components: ['week' as const] }, { id: 'b', name: 'Other', components: ['week' as const] }]

    expect(parseLayoutPayload('b', clash)).toEqual({ ok: true, command: { type: 'set_layout', layout: 'a' } })
  })

  it('publishes the name of the layout on show, and empty for one that has gone, each passing the state topic\'s schema', () => {
    const state = (layout: string | null) => ({ ...defaultDisplayState(), view: layout === null ? 'week_parts' as const : 'custom' as const, layout })

    expect(layoutStatePayload(state('kitchen'), layouts)).toBe('Kitchen board')
    expect(layoutStatePayload(state(null), layouts)).toBe('Day parts')
    expect(layoutStatePayload(state('deleted'), layouts)).toBe('')
    for (const payload of ['Kitchen board', 'Slides', '']) expect(contractAccepts(LAYOUT_STATE_TOPIC, payload), payload).toBe(true)
  })

  it('has view topics that allow the custom view', () => {
    expect(contractAccepts('view/set', 'custom')).toBe(true)
    expect(contractAccepts('view/state', 'custom')).toBe(true)
    expect(parseCommandPayload('view/set', 'custom')).toMatchObject({ ok: true, command: { type: 'set_view', view: 'custom' } })
  })
})

describe('the shared photo topics', () => {
  const ID = 'a'.repeat(64)

  it('takes OFF, a bare array of ids or an object on the set topic: the contract and the app accept every example', () => {
    for (const payload of contract.topics[SHARED_SET_TOPIC]!.examples) {
      expect(contractAccepts(SHARED_SET_TOPIC, payload), `example ${JSON.stringify(payload)}`).toBe(true)
      expect(parseSharedPayload(payload), `example ${JSON.stringify(payload)}`).toMatchObject({ ok: true })
    }
  })

  it('has no invalid example the app takes', () => {
    for (const payload of contract.topics[SHARED_SET_TOPIC]!.invalid_examples) expect(parseSharedPayload(payload), `invalid example ${JSON.stringify(payload)}`).toMatchObject({ ok: false })
  })

  it('turns OFF into end_shared and an object into show_shared', () => {
    expect(parseSharedPayload('OFF')).toMatchObject({ command: { type: 'end_shared' } })
    expect(parseSharedPayload(JSON.stringify({ photos: [ID], minutes: 15 }))).toMatchObject({ command: { type: 'show_shared', minutes: 15 } })
  })

  it('publishes ON or OFF, each passing the state topic\'s schema', () => {
    const share = { photos: [ID], index: 0, until: null, restore_view: null, restore_screen: false }

    expect(sharedStatePayload({ shared: share })).toBe('ON')
    expect(sharedStatePayload({ shared: null })).toBe('OFF')
    for (const payload of ['ON', 'OFF']) expect(contractAccepts(SHARED_STATE_TOPIC, payload), payload).toBe(true)
  })
})

describe('the schedule topics', () => {
  const schedules = [
    { id: 'mornings', name: 'Morning agenda', entries: [{ days: ['mon' as const], from: '07:00', to: '09:00', action: { type: 'playlist' as const, steps: [{ view: 'month' as const, seconds: 60 }, { view: 'custom' as const, layout: 'kitchen', seconds: 60 }] } }], overrides: [{ id: 'christmas', name: 'Christmas Day', dates: { type: 'yearly' as const, month: 12, day: 25 }, mode: 'replace_day' as const, entries: [{ from: '00:00', to: '00:00', action: { type: 'screen_off' as const, wake_on_presence: false } }] }] },
  ]
  const layouts = [{ id: 'kitchen', name: 'Kitchen board', components: ['week' as const] }]
  const run = { id: 'mornings', override: null, entry: 0, window_start: '2026-10-26T07:00:00.000Z', entry_ends_at: '2026-10-26T09:00:00.000Z', kind: 'playlist' as const, step: 0, photo_feed: null, wake_on_presence: false, anchor: null, paused_until: null, paused_by: null, screen_off: false }

  it('takes an id, a name, None or nothing on schedule/set: the app and the contract agree on every example and invalid example', () => {
    const topic = contract.topics[SCHEDULE_SET_TOPIC]!

    expect(topic.direction).toBe('to_app')
    for (const payload of topic.examples) expect(contractAccepts(SCHEDULE_SET_TOPIC, payload), `example ${JSON.stringify(payload)}`).toBe(true)
    for (const payload of topic.invalid_examples) {
      expect(contractAccepts(SCHEDULE_SET_TOPIC, payload), `invalid example ${JSON.stringify(payload)}`).toBe(false)
      expect(parseSchedulePayload(payload, schedules), `invalid example ${JSON.stringify(payload)}`).toMatchObject({ ok: false })
    }
    for (const payload of ['mornings', 'Morning agenda', 'None', '']) expect(parseSchedulePayload(payload, schedules), JSON.stringify(payload)).toMatchObject({ ok: true })
  })

  it('takes ON and OFF on schedule/paused/set, and the app parses every example and rejects every invalid example', () => {
    const topic = contract.topics[SCHEDULE_PAUSED_SET_TOPIC]!

    for (const payload of topic.examples) expect(parseSchedulePausedPayload(payload), `example ${JSON.stringify(payload)}`).toMatchObject({ ok: true })
    for (const payload of topic.invalid_examples) expect(parseSchedulePausedPayload(payload), `invalid example ${JSON.stringify(payload)}`).toMatchObject({ ok: false })
    for (const payload of ['ON', 'OFF', 'On', 'oFF', 'yes', 'ON\n', ' ON', '']) {
      expect(parseSchedulePausedPayload(payload).ok, JSON.stringify(payload)).toBe(contractAccepts(SCHEDULE_PAUSED_SET_TOPIC, payload))
    }
  })

  it('takes anything on schedule/next/set', () => {
    expect(contract.topics[SCHEDULE_NEXT_TOPIC]!.direction).toBe('to_app')
    expect(contract.topics[SCHEDULE_NEXT_TOPIC]!.payload.encoding).toBe('any')
  })

  it('publishes payloads that pass the state topics\' schemas', () => {
    expect(contractAccepts(SCHEDULE_STATE_TOPIC, scheduleStatePayload('mornings', schedules))).toBe(true)
    expect(contractAccepts(SCHEDULE_STATE_TOPIC, scheduleStatePayload(null, schedules))).toBe(true)
    for (const paused_by of [null, 'manual' as const, 'night' as const]) {
      const state = { ...defaultDisplayState(), schedule: { ...run, paused_by } }
      expect(contractAccepts(SCHEDULE_PAUSED_STATE_TOPIC, schedulePausedPayload(state))).toBe(true)
      expect(contractAccepts(SCHEDULE_STEP_TOPIC, scheduleStepPayload(state, schedules, layouts))).toBe(true)
    }
    expect(contractAccepts(SCHEDULE_STEP_TOPIC, scheduleStepPayload({ schedule: { ...run, step: 1 } }, schedules, layouts))).toBe(true)
    expect(contractAccepts(SCHEDULE_STEP_TOPIC, scheduleStepPayload({ schedule: null }, schedules, layouts))).toBe(true)
    expect(contractAccepts(SCHEDULE_STEP_TOPIC, 'Screen off')).toBe(true)
    const inOverride = { ...defaultDisplayState(), schedule: { ...run, override: 'christmas' } }
    expect(scheduleOverridePayload(inOverride, schedules)).toBe('Christmas Day')
    expect(contractAccepts(SCHEDULE_OVERRIDE_TOPIC, scheduleOverridePayload(inOverride, schedules))).toBe(true)
    expect(contractAccepts(SCHEDULE_OVERRIDE_TOPIC, scheduleOverridePayload({ schedule: null }, schedules))).toBe(true)
    for (const payload of contract.topics[SCHEDULE_OVERRIDE_TOPIC]!.examples) expect(contractAccepts(SCHEDULE_OVERRIDE_TOPIC, payload), JSON.stringify(payload)).toBe(true)
    for (const payload of contract.topics[SCHEDULE_OVERRIDE_TOPIC]!.invalid_examples) expect(contractAccepts(SCHEDULE_OVERRIDE_TOPIC, payload), JSON.stringify(payload)).toBe(false)
  })
})

describe('the pi agent\'s screen timetable', () => {
  const topic = contract.topics[PI_SCREEN_SCHEDULE_TOPIC]!

  it('goes to the pi agent, retained', () => {
    expect([topic.direction, topic.retained]).toEqual(['to_pi', true])
  })

  it('passes the schema for no windows and for some, and every example is valid and every invalid example is not', () => {
    const at = new Date('2026-10-28T12:00:00.000Z')
    const windows = [{ start: new Date('2026-10-28T21:00:00.000Z'), end: new Date('2026-10-29T05:30:00.000Z'), wake_on_presence: true }]

    for (const payload of [piScreenSchedulePayload([], at), piScreenSchedulePayload(windows, at)]) expect(contractAccepts(PI_SCREEN_SCHEDULE_TOPIC, payload), payload).toBe(true)
    for (const payload of topic.examples) expect(contractAccepts(PI_SCREEN_SCHEDULE_TOPIC, payload), payload).toBe(true)
    for (const payload of topic.invalid_examples) expect(contractAccepts(PI_SCREEN_SCHEDULE_TOPIC, payload), payload).toBe(false)
  })
})

describe('the pi agent\'s button', () => {
  const topic = contract.topics[PI_BUTTON_TOPIC]!

  it('comes from the pi agent and is not retained, so a press is never replayed', () => {
    expect(topic.direction).toBe('from_pi')
    expect(topic.retained).toBe(false)
  })

  it('has the gestures the app knows, and no others', () => {
    expect((topic.payload.schema as { enum: string[] }).enum).toEqual([...BUTTON_GESTURES])
  })

  it('is parsed for every example and not for any invalid example', () => {
    for (const payload of topic.examples) expect(parseButtonPayload(payload), `example ${JSON.stringify(payload)}`).not.toBeNull()
    for (const payload of topic.invalid_examples) expect(parseButtonPayload(payload), `invalid example ${JSON.stringify(payload)}`).toBeNull()
  })
})

describe('the pi agent\'s presence', () => {
  const topic = contract.topics[PI_PRESENCE_TOPIC]!

  it('comes from the pi agent and is retained, so the app learns the current state when it connects', () => {
    expect(topic.direction).toBe('from_pi')
    expect(topic.retained).toBe(true)
  })

  it('has ON and OFF, and no others', () => {
    expect((topic.payload.schema as { enum: string[] }).enum).toEqual(['ON', 'OFF'])
  })

  it('is parsed for every example and not for any invalid example', () => {
    for (const payload of topic.examples) expect(parsePresencePayload(payload), `example ${JSON.stringify(payload)}`).not.toBeNull()
    for (const payload of topic.invalid_examples) expect(parsePresencePayload(payload), `invalid example ${JSON.stringify(payload)}`).toBeNull()
  })
})

describe('the pi agent\'s presence detail', () => {
  const topic = contract.topics[PI_PRESENCE_DETAIL_TOPIC]!

  it('comes from the pi agent and is not retained, as an old detail is not news', () => {
    expect(topic.direction).toBe('from_pi')
    expect(topic.retained).toBe(false)
  })

  it('is parsed for every example and not for any invalid example', () => {
    expect(topic.examples.length).toBeGreaterThan(0)
    for (const payload of topic.examples) expect(parsePresenceDetailPayload(payload), `example ${JSON.stringify(payload)}`).not.toBeNull()
    for (const payload of topic.invalid_examples) expect(parsePresenceDetailPayload(payload), `invalid example ${JSON.stringify(payload)}`).toBeNull()
  })
})

describe('the pi agent\'s camera switch', () => {
  const state = contract.topics[PI_CAMERA_STATE_TOPIC]!
  const set = contract.topics[PI_CAMERA_SET_TOPIC]!

  it('is reported by the pi agent retained, and asked for not retained', () => {
    expect(state.direction).toBe('from_pi')
    expect(state.retained).toBe(true)
    expect(set.direction).toBe('to_pi')
    expect(set.retained).toBe(false)
  })

  it('has ON and OFF, and no others', () => {
    expect((state.payload.schema as { enum: string[] }).enum).toEqual(['ON', 'OFF'])
    expect((set.payload.schema as { enum: string[] }).enum).toEqual(['ON', 'OFF'])
  })

  it('reads every state example and no invalid example', () => {
    for (const payload of state.examples) expect(parseCameraStatePayload(payload), `example ${JSON.stringify(payload)}`).not.toBeNull()
    for (const payload of state.invalid_examples) expect(parseCameraStatePayload(payload), `invalid example ${JSON.stringify(payload)}`).toBeNull()
  })

  it('sends what the set topic allows', () => {
    for (const on of [true, false]) expect(set.examples).toContain(cameraSetPayload(on))
  })
})

describe('the Pi\'s kiosk switch', () => {
  const set = contract.topics[PI_KIOSK_SET_TOPIC]!

  it('is asked for not retained', () => {
    expect(set.direction).toBe('to_pi')
    expect(set.retained).toBe(false)
  })

  it('has exactly the modes the set_kiosk command takes', () => {
    const modes = (set.payload.schema as { enum: string[] }).enum
    expect(modes).toEqual(['console', 'kiosk'])
    for (const mode of modes) expect(commandSchema.safeParse({ type: 'set_kiosk', mode }).success).toBe(true)
    for (const payload of set.invalid_examples) expect(commandSchema.safeParse({ type: 'set_kiosk', mode: payload }).success, payload).toBe(false)
  })
})

describe('the pi agent\'s light sensor', () => {
  const topic = contract.topics[PI_ILLUMINANCE_TOPIC]!

  it('comes from the pi agent and is not retained, so a stale reading is never replayed', () => {
    expect(topic.direction).toBe('from_pi')
    expect(topic.retained).toBe(false)
  })

  it('is parsed to a number for every example and not for any invalid example', () => {
    for (const payload of topic.examples) {
      const lux = parseIlluminancePayload(payload)
      expect(lux, `example ${JSON.stringify(payload)}`).not.toBeNull()
      expect(lux, `example ${JSON.stringify(payload)}`).toBe(Number(payload))
    }
    for (const payload of topic.invalid_examples) expect(parseIlluminancePayload(payload), `invalid example ${JSON.stringify(payload)}`).toBeNull()
  })

  it('is parsed the way the contract\'s schema says, for readings of every size and shape the agent sends', () => {
    for (const payload of ['0', '0.01', '0.25', '1', '12.5', '99.99', '100', '430', '54612.5', '120000', '-1', '-0', '1e3', '.5', '5.', '007', '1,5', ' 1', '1 ']) {
      expect(parseIlluminancePayload(payload) !== null, JSON.stringify(payload)).toBe(contractAccepts(PI_ILLUMINANCE_TOPIC, payload))
    }
  })
})

describe('state payloads', () => {
  const NOW = new Date('2026-10-28T12:00:00Z')
  const states: [string, DisplayState][] = [
    ['the default', defaultDisplayState()],
    ...(['month', 'week', 'agenda', 'photo', 'night', 'custom'] as const).map(view => [`the ${view} view`, { ...defaultDisplayState(), view }] as [string, DisplayState]),
    ['the screen off', { ...defaultDisplayState(), screen: 'off' }],
    ['google photos', { ...defaultDisplayState(), photo_source: 'google' }],
    ['local photos', { ...defaultDisplayState(), photo_source: 'local' }],
    ['brightness 0', { ...defaultDisplayState(), brightness: 0 }],
    ['brightness 7', { ...defaultDisplayState(), brightness: 7 }],
    ['brightness 100', { ...defaultDisplayState(), brightness: 100 }],
    ['a pinned week', { ...defaultDisplayState(), view: 'week', week: '2027-10-04', week_set_at: NOW.toISOString() }],
    ['a pinned month', { ...defaultDisplayState(), month: '2027-10', month_set_at: NOW.toISOString() }],
    ['both policies off', { ...defaultDisplayState(), auto_presence: false, auto_brightness: false }],
    ['only presence off', { ...defaultDisplayState(), auto_presence: false }],
    ['only brightness off', { ...defaultDisplayState(), auto_brightness: false }],
    ['an overlay', { ...defaultDisplayState(), overlay: { text: 'Bins out tonight', icon: 'trash', until: '2026-10-28T13:00:00.000Z' } }],
    ['the longest overlay', { ...defaultDisplayState(), overlay: { text: 'x'.repeat(200), icon: null, until: null } }],
  ]

  it.each(states)('%s: every payload passes its topic\'s schema', (_, state) => {
    for (const timeZone of ['Europe/London', 'Pacific/Auckland']) {
      const payloads = statePayloads(state, NOW, timeZone, 'monday')

      for (const topic of STATE_TOPICS as readonly StateTopic[]) {
        expect(contractAccepts(topic, payloads[topic]), `${topic} ${JSON.stringify(payloads[topic])}`).toBe(true)
      }
    }
  })

  it('has a payload for exactly the state topics', () => {
    expect(sorted(Object.keys(statePayloads(defaultDisplayState(), NOW, 'Europe/London', 'monday')))).toEqual(sorted(STATE_TOPICS))
  })

  it('says online and offline as the contract does', () => {
    expect(contractAccepts(AVAILABILITY_TOPIC, ONLINE)).toBe(true)
    expect(contractAccepts(AVAILABILITY_TOPIC, OFFLINE)).toBe(true)
  })

  it('shows the overlay\'s text, and nothing once there is no overlay', () => {
    const shown = { ...defaultDisplayState(), overlay: { text: 'Back at 6', icon: null, until: null } }

    expect(statePayloads(shown, NOW, 'Europe/London', 'monday')['overlay/state']).toBe('Back at 6')
    expect(statePayloads(defaultDisplayState(), NOW, 'Europe/London', 'monday')['overlay/state']).toBe('')
    expect(contractAccepts('overlay/state', '')).toBe(true)
  })

  it('shows the same settings that the matching command sets', () => {
    // A set followed by the state it publishes, as a round trip through the contract's own examples.
    expect(statePayloads({ ...defaultDisplayState(), brightness: 50 }, NOW, 'Europe/London', 'monday')['brightness/state']).toBe('50')
    expect(parseCommandPayload('brightness/set', '50.0')).toMatchObject({ ok: true, command: { brightness: 50 } })
  })
})

describe('the pi agent\'s screen request', () => {
  it.each(['on', 'off'] as const)('screen %s: the payload passes the topic\'s schema', (screen) => {
    const payload = piScreenPayload({ ...defaultDisplayState(), screen })

    expect(payload).toBe(screen)
    expect(contractAccepts(PI_SCREEN_TOPIC, payload)).toBe(true)
  })
})

describe('the monitor\'s input', () => {
  const report = contract.topics[MONITOR_INPUT_TOPIC]!
  const reported = contract.topics[PI_SCREEN_INPUT_TOPIC]!

  it('is reported by the app, and by the pi agent, both retained', () => {
    expect(report.direction).toBe('from_app')
    expect(report.retained).toBe(true)
    expect(reported.direction).toBe('from_pi')
    expect(reported.retained).toBe(true)
  })

  it.each([
    ['wall', 'wall'],
    ['other', 'other'],
    [null, 'unknown'],
  ] as const)('monitor_input/state says %s as %s, which passes the topic\'s schema', (monitorInput, payload) => {
    expect(monitorInputPayload({ monitor_input: monitorInput })).toBe(payload)
    expect(contractAccepts(MONITOR_INPUT_TOPIC, payload)).toBe(true)
  })

  it('reads every pi/screen/input example and no invalid example', () => {
    for (const payload of reported.examples) expect(parseScreenInputPayload(payload), `example ${JSON.stringify(payload)}`).not.toBeNull()
    for (const payload of reported.invalid_examples) expect(parseScreenInputPayload(payload), `invalid example ${JSON.stringify(payload)}`).toBeNull()
  })

  it('has WALL on pi/screen/set alongside on and off, and not retained when it is sent', () => {
    expect(contractAccepts(PI_SCREEN_TOPIC, PI_SCREEN_WALL_PAYLOAD)).toBe(true)
    expect(contractAccepts(PI_SCREEN_TOPIC, 'wall')).toBe(false)
    expect(PI_SCREEN_WALL_PAYLOAD).toBe('WALL')
  })
})

describe('the screen route and back end', () => {
  const backend = contract.topics[PI_SCREEN_BACKEND_TOPIC]!

  it('has the back end from the pi agent, retained', () => {
    expect(backend.direction).toBe('from_pi')
    expect(backend.retained).toBe(true)
  })

  it('reads every pi/screen/backend example and no invalid example', () => {
    for (const payload of backend.examples) expect(parseScreenBackendPayload(payload), `example ${JSON.stringify(payload)}`).not.toBeNull()
    for (const payload of backend.invalid_examples) expect(parseScreenBackendPayload(payload), `invalid example ${JSON.stringify(payload)}`).toBeNull()
  })

  it.each([
    [undefined, 'agent'],
    [{ power: false }, 'agent'],
    [{ power: true }, 'homeassistant'],
  ] as const)('pi/screen/route for the monitor %j is %s, which passes the topic\'s schema', (monitor, payload) => {
    expect(piScreenRoutePayload(monitor)).toBe(payload)
    expect(contractAccepts(PI_SCREEN_ROUTE_TOPIC, payload)).toBe(true)
  })
})

describe('last sync', () => {
  it.each([
    '2026-10-28T12:00:00.000Z',
    '2026-01-05T07:03:09.123Z',
    '1999-12-31T23:59:59.999Z',
    '2026-03-29T00:30:00.000Z',
  ])('%s: the payload passes the topic\'s schema', (iso) => {
    const payload = lastSyncPayload(new Date(iso))

    expect(payload).toBe(iso)
    expect(contractAccepts(LAST_SYNC_TOPIC, payload)).toBe(true)
  })
})

describe('special day', () => {
  it.each([
    'Christmas',
    'Mum\'s birthday',
    'Dîner de Noël',
    '',
  ])('%j: the payload passes the topic\'s schema', (name) => {
    expect(contractAccepts(SPECIAL_DAY_TOPIC, specialDayPayload(name))).toBe(true)
  })

  it('is empty when there is no special day', () => {
    expect(specialDayPayload(null)).toBe('')
    expect(contractAccepts(SPECIAL_DAY_TOPIC, specialDayPayload(null))).toBe(true)
  })

  it.each(['Theo', 'Zoë', null])('attributes with person %j pass the attributes topic\'s schema', (person) => {
    expect(contractAccepts(SPECIAL_DAY_ATTRIBUTES_TOPIC, specialDayAttributesPayload(person))).toBe(true)
  })

  it('writes the person as JSON', () => {
    expect(specialDayAttributesPayload('Theo')).toBe('{"person":"Theo"}')
    expect(specialDayAttributesPayload(null)).toBe('{"person":null}')
  })
})

describe('until when the pi agent\'s camera is ignored', () => {
  const topic = contract.topics[PI_CAMERA_IGNORED_TOPIC]!

  it('goes to the pi agent, retained, and what the app sends passes the schema', () => {
    expect([topic.direction, topic.retained]).toEqual(['to_pi', true])
    for (const payload of [piCameraIgnoredPayload(null, true), piCameraIgnoredPayload(new Date('2026-10-29T06:30:00Z'), false), ...topic.examples]) expect(contractAccepts(PI_CAMERA_IGNORED_TOPIC, payload), payload).toBe(true)
    for (const payload of topic.invalid_examples) expect(contractAccepts(PI_CAMERA_IGNORED_TOPIC, payload), payload).toBe(false)
  })
})
