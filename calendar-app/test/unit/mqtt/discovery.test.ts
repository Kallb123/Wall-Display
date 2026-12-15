import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import Ajv2020 from 'ajv/dist/2020'
import type { ValidateFunction } from 'ajv/dist/2020'
import { describe, expect, it } from 'vitest'
import { BIRTH_ONLINE, birthTopic, discoveryMessages } from '../../../server/mqtt/discovery'
import type { DiscoveryMessage } from '../../../server/mqtt/discovery'
import { displayBase } from '../../../server/mqtt/topics'

// The Home Assistant discovery configs (server/mqtt/discovery.ts). A file
// snapshot shows every config as a reviewer would read it, and the rest holds
// each one to contracts/mqtt.json: a command topic must be one the app takes,
// and a payload a button or switch sends must be one the app accepts.

interface ContractTopic {
  direction: 'to_app' | 'from_app' | 'to_pi' | 'from_pi'
  payload: { encoding: 'text' | 'json' | 'any', schema?: { enum?: string[], maxLength?: number, properties?: { text: { maxLength: number } } } }
}

const contract = JSON.parse(readFileSync(fileURLToPath(new URL('../../../../contracts/mqtt.json', import.meta.url)), 'utf8')) as { topics: Record<string, ContractTopic> }

const ajv = new Ajv2020({ strict: true })
const validators = new Map<string, ValidateFunction>()
for (const [name, topic] of Object.entries(contract.topics)) {
  if (topic.payload.schema) validators.set(name, ajv.compile(topic.payload.schema))
}

/** Whether the contract calls `payload` valid for the topic `name` (relative to the display's base). Topics that take anything accept anything. */
function accepts(name: string, payload: string): boolean {
  const spec = contract.topics[name]!.payload
  return spec.encoding === 'any' || validators.get(name)!(payload)
}

interface Config {
  name: string
  unique_id: string
  icon?: string
  command_topic?: string
  state_topic?: string
  availability_topic: string
  payload_available: string
  payload_not_available: string
  device: { identifiers: string[], name: string, manufacturer: string, model: string }
  origin: { name: string, url: string }
  qos: number
  [key: string]: unknown
}

interface Parsed {
  topic: string
  config: Config
}

const hallway = { id: 'hallway', name: 'Hallway' }

// Layout names, as the Layout select offers them. Without any the select is removed (see 'the layout select').
const LAYOUTS = ['Kitchen board', 'Wall board']

function parse(messages: DiscoveryMessage[]): Parsed[] {
  return messages.map(message => ({ topic: message.topic, config: JSON.parse(message.payload) as Config }))
}

/** `view/set` from `wallcal/hallway/view/set`. */
function suffixOf(topic: string, displayId: string): string {
  const base = `${displayBase(displayId)}/`
  expect(topic.startsWith(base), topic).toBe(true)
  return topic.slice(base.length)
}

const messages = discoveryMessages({ prefix: 'homeassistant', display: hallway, displayCount: 1, layouts: LAYOUTS })
const parsed = parse(messages)
const config = (objectId: string): Config => {
  const found = parsed.find(message => message.topic.split('/')[3] === objectId)
  if (!found) throw new Error(`no ${objectId} entity`)
  return found.config
}

describe('discoveryMessages', () => {
  it('matches the snapshot for one display', async () => {
    const readable = parsed.map(({ topic, config }) => ({ topic, payload: config }))

    await expect(`${JSON.stringify(readable, null, 2)}\n`).toMatchFileSnapshot('./__snapshots__/discovery.hallway.json')
  })

  it('gives the payload as JSON text', () => {
    for (const message of messages) expect(typeof JSON.parse(message.payload)).toBe('object')
  })

  it('makes the same messages every time, in the same order', () => {
    expect(discoveryMessages({ prefix: 'homeassistant', display: hallway, displayCount: 1, layouts: LAYOUTS })).toEqual(messages)
    expect(parsed.map(message => message.topic.split('/')[3])).toEqual([
      'view', 'layout', 'month', 'previous_month', 'next_month', 'this_month', 'week', 'previous_week', 'next_week', 'this_week', 'screen', 'photo_source',
      'brightness', 'auto_presence', 'auto_brightness', 'message', 'next_photo', 'refresh', 'show_wall', 'showing_wall', 'shared_photo', 'last_sync', 'special_day', 'schedule', 'schedule_paused', 'next_step', 'schedule_step', 'schedule_override',
    ])
  })

  it('names the device "Wall Calendar" when there is one display', () => {
    for (const { config } of parsed) {
      expect(config.device).toEqual({ identifiers: ['wallcal_hallway'], name: 'Wall Calendar', manufacturer: 'Wall Display', model: 'Wall Calendar' })
    }
  })

  it('adds the display name to the device when there are several, and keeps every id to the display', () => {
    const kitchen = parse(discoveryMessages({ prefix: 'homeassistant', display: { id: 'kitchen', name: 'Kitchen' }, displayCount: 2, layouts: LAYOUTS }))

    expect(kitchen).toHaveLength(parsed.length)
    for (const { topic, config } of kitchen) {
      expect(config.device.name).toBe('Wall Calendar Kitchen')
      expect(config.device.identifiers).toEqual(['wallcal_kitchen'])
      expect(topic).toContain('/wallcal_kitchen/')
      expect(config.unique_id).toMatch(/^wallcal_kitchen_/)
      expect(config.availability_topic).toBe('wallcal/kitchen/availability')
      for (const key of ['command_topic', 'state_topic'] as const) {
        if (config[key]) expect(config[key]).toMatch(/^wallcal\/kitchen\//)
      }
    }
  })

  it('does not share a unique id or a topic between displays', () => {
    const both = [
      ...discoveryMessages({ prefix: 'homeassistant', display: hallway, displayCount: 2, layouts: LAYOUTS }),
      ...discoveryMessages({ prefix: 'homeassistant', display: { id: 'kitchen', name: 'Kitchen' }, displayCount: 2, layouts: LAYOUTS }),
    ]

    expect(new Set(both.map(message => message.topic)).size).toBe(both.length)
    expect(new Set(parse(both).map(message => message.config.unique_id)).size).toBe(both.length)
  })

  it('goes under the discovery prefix it is given', () => {
    const custom = discoveryMessages({ prefix: 'ha/discovery', display: hallway, displayCount: 1, layouts: LAYOUTS })

    expect(custom).toHaveLength(messages.length)
    for (const message of custom) expect(message.topic).toMatch(/^ha\/discovery\/(select|sensor|binary_sensor|button|switch|number|text)\/wallcal_hallway\/[a-z_]+\/config$/)
    // Only the topic changes: the configs say the same.
    expect(custom.map(message => message.payload)).toEqual(messages.map(message => message.payload))
  })

  it('does not use the abbreviated key names', () => {
    for (const { config } of parsed) {
      for (const key of ['cmd_t', 'stat_t', 'avty_t', 'uniq_id', 'dev', 'o', 'pl_on', 'pl_off', 'pl_prs', 'stat_on', 'stat_off', 'ent_cat', 'unit_of_meas', 'cmd_tpl', 'ic', 'opt', 'dev_cla']) {
        expect(config, key).not.toHaveProperty(key)
      }
    }
  })
})

describe('every config', () => {
  it('is published on <prefix>/<component>/wallcal_<display id>/<object id>/config', () => {
    for (const { topic } of parsed) {
      expect(topic).toMatch(/^homeassistant\/(select|sensor|binary_sensor|button|switch|number|text)\/wallcal_hallway\/[a-z_]+\/config$/)
    }
  })

  it('has a unique id made of the display id and the object id in its topic, and no two the same', () => {
    for (const { topic, config } of parsed) {
      expect(config.unique_id).toBe(`wallcal_hallway_${topic.split('/')[3]}`)
    }
    expect(new Set(parsed.map(message => message.config.unique_id)).size).toBe(parsed.length)
    expect(new Set(parsed.map(message => message.topic)).size).toBe(parsed.length)
  })

  it('has a name that is the entity\'s own, not the device\'s', () => {
    for (const { config } of parsed) {
      expect(config.name.length).toBeGreaterThan(0)
      expect(config.name).not.toMatch(/wall calendar/i)
    }
  })

  it('goes offline with the app, on the availability topic with the contract\'s payloads', () => {
    const availability = contract.topics.availability!

    expect(availability.direction).toBe('from_app')
    for (const { config } of parsed) {
      expect(config.availability_topic).toBe('wallcal/hallway/availability')
      expect(accepts('availability', config.payload_available)).toBe(true)
      expect(accepts('availability', config.payload_not_available)).toBe(true)
      expect(config.payload_available).not.toBe(config.payload_not_available)
    }
  })

  it('belongs to the display\'s device and says where it comes from', () => {
    for (const { config } of parsed) {
      expect(config.device.identifiers).toEqual(['wallcal_hallway'])
      expect(config.origin.name).toBe('Wall Calendar')
      expect(config.origin.url).toMatch(/^https:\/\//)
      expect(config.qos).toBe(1)
    }
  })

  it('sends commands only to topics the app takes, and reads state only from topics it publishes', () => {
    for (const { config } of parsed) {
      if (config.command_topic) expect(contract.topics[suffixOf(config.command_topic, 'hallway')]?.direction, config.command_topic).toBe('to_app')
      if (config.state_topic) expect(contract.topics[suffixOf(config.state_topic, 'hallway')]?.direction, config.state_topic).toBe('from_app')
    }
  })
})

describe('the entities', () => {
  it('has a select for the view that offers the views the contract has for it', () => {
    const view = config('view')

    expect(view.options).toEqual(contract.topics['view/state']!.payload.schema!.enum)
    // "next" is a command that steps on, not a view to show.
    expect(view.options).not.toContain('next')
    for (const option of view.options as string[]) expect(accepts('view/set', option)).toBe(true)
  })

  it('has a select for the layout that offers the layout names and sends one back', () => {
    const layout = config('layout')

    expect(layout).toMatchObject({
      name: 'Layout',
      icon: 'mdi:view-grid-plus',
      options: LAYOUTS,
      command_topic: 'wallcal/hallway/layout/set',
      state_topic: 'wallcal/hallway/layout/state',
    })
    // What the select sends is a name, which the topic takes; what it shows is the name the state topic carries.
    for (const option of layout.options as string[]) {
      expect(accepts('layout/set', option)).toBe(true)
      expect(accepts('layout/state', option)).toBe(true)
    }
  })

  it('has a select for the photo source that offers the sources the contract has', () => {
    const source = config('photo_source')

    expect(source.options).toEqual(contract.topics['photo_source/state']!.payload.schema!.enum)
    expect(source.command_topic).toBe('wallcal/hallway/photo_source/set')
    expect(source.state_topic).toBe('wallcal/hallway/photo_source/state')
  })

  it('has buttons whose press is a payload the app accepts', () => {
    const buttons = parsed.filter(message => message.topic.includes('/button/'))

    expect(buttons.map(message => message.config.name)).toEqual(['Previous month', 'Next month', 'This month', 'Previous week', 'Next week', 'This week', 'Next photo', 'Refresh calendars', 'Show the wall', 'Next step'])
    for (const { config } of buttons) {
      // Home Assistant sends PRESS when the config does not say.
      const press = (config.payload_press as string | undefined) ?? 'PRESS'

      expect(config).not.toHaveProperty('state_topic')
      expect(accepts(suffixOf(config.command_topic!, 'hallway'), press), `${config.name} sends ${press}`).toBe(true)
    }
  })

  it('steps the week with prev, next and current', () => {
    expect(config('previous_week').payload_press).toBe('prev')
    expect(config('next_week').payload_press).toBe('next')
    expect(config('this_week').payload_press).toBe('current')
    for (const id of ['previous_week', 'next_week', 'this_week']) expect(config(id).command_topic).toBe('wallcal/hallway/week/set')
    expect(accepts('week/set', 'PRESS')).toBe(false)
  })

  it('steps the month with prev, next and current', () => {
    expect(config('previous_month').payload_press).toBe('prev')
    expect(config('next_month').payload_press).toBe('next')
    expect(config('this_month').payload_press).toBe('current')
    // The press has to mean something to the month command, and PRESS does not.
    expect(accepts('month/set', 'PRESS')).toBe(false)
  })

  it('has switches that send and read the payloads their topics use', () => {
    const switches = parsed.filter(message => message.topic.includes('/switch/'))

    expect(switches.map(message => message.config.name)).toEqual(['Screen', 'Auto presence', 'Auto brightness', 'Schedule paused'])
    for (const { config } of switches) {
      const setName = suffixOf(config.command_topic!, 'hallway')
      const stateName = suffixOf(config.state_topic!, 'hallway')

      for (const key of ['payload_on', 'payload_off']) expect(accepts(setName, config[key] as string), `${config.name} ${key}`).toBe(true)
      for (const key of ['state_on', 'state_off']) expect(accepts(stateName, config[key] as string), `${config.name} ${key}`).toBe(true)
      expect(config.payload_on).not.toBe(config.payload_off)
      expect(config.state_on).toBe(config.payload_on)
      expect(config.state_off).toBe(config.payload_off)
    }
  })

  it('has a screen switch that follows on and off, and policy switches that follow ON and OFF', () => {
    expect(config('screen')).toMatchObject({ payload_on: 'on', payload_off: 'off' })
    expect(config('auto_presence')).toMatchObject({ payload_on: 'ON', payload_off: 'OFF' })
    expect(config('auto_brightness')).toMatchObject({ payload_on: 'ON', payload_off: 'OFF' })
  })

  it('has a brightness slider from 0 to 100 that the contract allows at both ends and not beyond', () => {
    const brightness = config('brightness')
    const min = brightness.min as number
    const max = brightness.max as number

    expect(brightness).toMatchObject({ step: 1, mode: 'slider', unit_of_measurement: '%' })
    for (const value of [min, max]) {
      expect(accepts('brightness/set', String(value))).toBe(true)
      expect(accepts('brightness/state', String(value))).toBe(true)
    }
    for (const value of [min - 1, max + 1]) {
      expect(accepts('brightness/set', String(value))).toBe(false)
      expect(accepts('brightness/state', String(value))).toBe(false)
    }
  })

  it('has a message box that follows the overlay, is as long as an overlay and clears the overlay when empty', () => {
    const message = config('message')

    expect(message.command_topic).toBe('wallcal/hallway/overlay/set')
    expect(message.state_topic).toBe('wallcal/hallway/overlay/state')
    expect(message).toMatchObject({ min: 0, mode: 'text', max: contract.topics['overlay/set']!.payload.schema!.properties.text.maxLength })
    // The state topic must never carry more than the box takes.
    expect(contract.topics['overlay/state']!.payload.schema!.maxLength).toBe(message.max)
    expect(accepts('overlay/state', '')).toBe(true)
    expect(message.command_template).toBe('{{ {\'text\': value} | to_json if value | trim else \'\' }}')
  })

  it('has sensors for the month, the last sync and the special day, which only read', () => {
    const sensors = parsed.filter(message => message.topic.includes('/sensor/'))

    expect(sensors.map(message => message.config.name)).toEqual(['Month shown', 'Week shown', 'Last sync', 'Special day', 'Schedule step', 'Schedule override'])
    for (const { config } of sensors) expect(config).not.toHaveProperty('command_topic')
    expect(config('month').state_topic).toBe('wallcal/hallway/month/state')
    expect(config('week').state_topic).toBe('wallcal/hallway/week/state')
    expect(config('last_sync')).toMatchObject({ state_topic: 'wallcal/hallway/last_sync/state', device_class: 'timestamp', entity_category: 'diagnostic' })
    expect(config('special_day')).toMatchObject({ state_topic: 'wallcal/hallway/special_day/state', json_attributes_topic: 'wallcal/hallway/special_day/attributes', icon: 'mdi:party-popper' })
  })

  it('has a Show the wall button that sends show_wall, which takes any payload', () => {
    expect(config('show_wall')).toMatchObject({ name: 'Show the wall', icon: 'mdi:television-play', command_topic: 'wallcal/hallway/show_wall' })
    expect(contract.topics.show_wall!.direction).toBe('to_app')
  })

  it('has a Showing the wall binary sensor that reads monitor_input/state: wall is on, other is off, and anything else is unknown', () => {
    const showing = config('showing_wall')

    expect(parsed.find(message => message.topic.endsWith('/binary_sensor/wallcal_hallway/showing_wall/config'))).toBeDefined()
    expect(showing).toMatchObject({ name: 'Showing the wall', icon: 'mdi:television', state_topic: 'wallcal/hallway/monitor_input/state' })
    expect(showing).not.toHaveProperty('command_topic')
    // The template's two outcomes are Home Assistant's own binary sensor payloads, and its third (None) is its "unknown".
    expect(showing.value_template).toBe('{{ \'ON\' if value == \'wall\' else \'OFF\' if value == \'other\' else None }}')
    // The topic carries wall, other or unknown, and the template maps each.
    expect(contract.topics['monitor_input/state']!.payload.schema!.enum).toEqual(['wall', 'other', 'unknown'])
    for (const value of ['wall', 'other', 'unknown']) expect(accepts('monitor_input/state', value)).toBe(true)
  })

  it('has a Shared photo binary sensor that reads shared/state, with no command topic', () => {
    const shared = config('shared_photo')

    expect(parsed.find(message => message.topic.endsWith('/binary_sensor/wallcal_hallway/shared_photo/config'))).toBeDefined()
    expect(shared).toMatchObject({ name: 'Shared photo', unique_id: 'wallcal_hallway_shared_photo', state_topic: 'wallcal/hallway/shared/state', payload_on: 'ON', payload_off: 'OFF' })
    expect(shared).not.toHaveProperty('command_topic')
    for (const value of ['ON', 'OFF']) expect(accepts('shared/state', value)).toBe(true)
  })

  it('keeps the settings that are rarely changed out of the main controls', () => {
    const configuration = parsed.filter(message => message.config.entity_category === 'config').map(message => message.config.name)

    expect(configuration).toEqual(['Photo source', 'Auto presence', 'Auto brightness'])
  })
})

describe('the layout select', () => {
  const layoutTopic = 'homeassistant/select/wallcal_hallway/layout/config'
  const without = discoveryMessages({ prefix: 'homeassistant', display: hallway, displayCount: 1 })

  it('is removed with an empty retained config when there are no layouts, as Home Assistant rejects a select with no options', () => {
    expect(without.find(message => message.topic === layoutTopic)).toEqual({ topic: layoutTopic, payload: '' })
    expect(without.filter(message => message.payload === '')).toHaveLength(1)
  })

  it('leaves every other config as it is when there are no layouts', () => {
    expect(without.filter(message => message.topic !== layoutTopic)).toEqual(messages.filter(message => message.topic !== layoutTopic))
  })

  it('is in the same place in the list either way, so a removal replaces the config it follows', () => {
    expect(without.map(message => message.topic)).toEqual(messages.map(message => message.topic))
  })

  it('offers the names in the order it is given, one option per layout', () => {
    const one = discoveryMessages({ prefix: 'homeassistant', display: hallway, displayCount: 1, layouts: ['Only'] })

    expect(JSON.parse(one.find(message => message.topic === layoutTopic)!.payload)).toMatchObject({ options: ['Only'] })
  })
})

describe('the birth topic', () => {
  it('is status under the discovery prefix', () => {
    expect(birthTopic('homeassistant')).toBe('homeassistant/status')
    expect(birthTopic('ha/discovery')).toBe('ha/discovery/status')
  })

  it('carries online when Home Assistant has started', () => {
    expect(BIRTH_ONLINE).toBe('online')
  })
})

describe('the schedule entities', () => {
  const NAMES = ['Morning agenda', 'Daytime photos']
  const schedulePath = 'homeassistant/select/wallcal_hallway/schedule/config'
  const withSchedules = discoveryMessages({ prefix: 'homeassistant', display: hallway, displayCount: 1, layouts: LAYOUTS, schedules: NAMES })
  const select = (names?: readonly string[]) => JSON.parse(discoveryMessages({ prefix: 'homeassistant', display: hallway, displayCount: 1, layouts: LAYOUTS, schedules: names }).find(message => message.topic === schedulePath)!.payload) as Config

  it('has a Schedule select with None first and then the library\'s names, in order', () => {
    expect(select(NAMES)).toMatchObject({ name: 'Schedule', unique_id: 'wallcal_hallway_schedule', icon: 'mdi:calendar-clock', command_topic: 'wallcal/hallway/schedule/set', state_topic: 'wallcal/hallway/schedule/state', options: ['None', 'Morning agenda', 'Daytime photos'] })
  })

  it('is there, with only None, when the library is empty or not given, because None is always an option', () => {
    expect(select([]).options).toEqual(['None'])
    expect(select().options).toEqual(['None'])
  })

  it('has an option list that follows the library, and no other config changes with it', () => {
    const fewer = discoveryMessages({ prefix: 'homeassistant', display: hallway, displayCount: 1, layouts: LAYOUTS, schedules: ['Only'] })

    expect(JSON.parse(fewer.find(message => message.topic === schedulePath)!.payload)).toMatchObject({ options: ['None', 'Only'] })
    expect(fewer.filter(message => message.topic !== schedulePath)).toEqual(withSchedules.filter(message => message.topic !== schedulePath))
  })

  it('shows an empty state as None, as the select\'s own option', () => {
    // Home Assistant would otherwise show an unknown state for a display that runs nothing.
    expect(select(NAMES).value_template).toBe('{{ value if value else \'None\' }}')
  })

  it('sends a name the app takes on schedule/set, reading schedule/state', () => {
    expect(contract.topics['schedule/set']!.direction).toBe('to_app')
    expect(contract.topics['schedule/state']!.direction).toBe('from_app')
    for (const option of select(NAMES).options as string[]) expect(accepts('schedule/set', option), option).toBe(true)
  })

  it('has a Schedule paused switch that sends and reads ON and OFF', () => {
    const paused = config('schedule_paused')

    expect(paused).toMatchObject({ name: 'Schedule paused', unique_id: 'wallcal_hallway_schedule_paused', command_topic: 'wallcal/hallway/schedule/paused/set', state_topic: 'wallcal/hallway/schedule/paused/state', payload_on: 'ON', payload_off: 'OFF', state_on: 'ON', state_off: 'OFF' })
    for (const key of ['payload_on', 'payload_off']) expect(accepts('schedule/paused/set', paused[key] as string), key).toBe(true)
    for (const key of ['state_on', 'state_off']) expect(accepts('schedule/paused/state', paused[key] as string), key).toBe(true)
  })

  it('has a Next step button on schedule/next/set, which takes any payload', () => {
    expect(config('next_step')).toMatchObject({ name: 'Next step', command_topic: 'wallcal/hallway/schedule/next/set' })
    expect(config('next_step')).not.toHaveProperty('state_topic')
    expect(contract.topics['schedule/next/set']!.direction).toBe('to_app')
  })

  it('has a Schedule step sensor that only reads schedule/step/state', () => {
    expect(config('schedule_step')).toMatchObject({ name: 'Schedule step', state_topic: 'wallcal/hallway/schedule/step/state' })
    expect(config('schedule_step')).not.toHaveProperty('command_topic')
    expect(contract.topics['schedule/step/state']!.direction).toBe('from_app')
  })

  it('has a Schedule override sensor that only reads schedule/override/state', () => {
    expect(config('schedule_override')).toMatchObject({ name: 'Schedule override', state_topic: 'wallcal/hallway/schedule/override/state' })
    expect(config('schedule_override')).not.toHaveProperty('command_topic')
    expect(contract.topics['schedule/override/state']!.direction).toBe('from_app')
    expect(contract.topics['schedule/override/state']!.retained).toBe(true)
  })

  it('keeps one display\'s schedule entities out of another\'s topics and ids', () => {
    const kitchen = parse(discoveryMessages({ prefix: 'homeassistant', display: { id: 'kitchen', name: 'Kitchen' }, displayCount: 2, layouts: LAYOUTS, schedules: NAMES }))
    const own = kitchen.filter(message => /\/(schedule|schedule_paused|next_step|schedule_step|schedule_override)\/config$/.test(message.topic))

    expect(own.map(message => message.config.unique_id)).toEqual(['wallcal_kitchen_schedule', 'wallcal_kitchen_schedule_paused', 'wallcal_kitchen_next_step', 'wallcal_kitchen_schedule_step', 'wallcal_kitchen_schedule_override'])
    expect(own[0]!.config.command_topic).toBe('wallcal/kitchen/schedule/set')
  })
})

describe('the retired schedule switches', () => {
  const retired = (ids: readonly string[]) => discoveryMessages({ prefix: 'homeassistant', display: hallway, displayCount: 1, layouts: LAYOUTS, retiredSchedules: ids })

  it('are cleared with an empty retained config at the topic each used, after the live entities, which are unchanged', () => {
    const messages = retired(['mornings', 'daytime-photos'])

    expect(messages.slice(0, -2)).toEqual(discoveryMessages({ prefix: 'homeassistant', display: hallway, displayCount: 1, layouts: LAYOUTS }))
    expect(messages.slice(-2)).toEqual([
      { topic: 'homeassistant/switch/wallcal_hallway/schedule_mornings/config', payload: '' },
      { topic: 'homeassistant/switch/wallcal_hallway/schedule_daytime_photos/config', payload: '' },
    ])
  })

  it('go under the discovery prefix and the display\'s node', () => {
    const [message] = discoveryMessages({ prefix: 'ha', display: { id: 'kitchen', name: 'Kitchen' }, displayCount: 2, retiredSchedules: ['mornings'] }).slice(-1)

    expect(message).toEqual({ topic: 'ha/switch/wallcal_kitchen/schedule_mornings/config', payload: '' })
  })

  it('add nothing for a display with none', () => {
    expect(retired([])).toEqual(discoveryMessages({ prefix: 'homeassistant', display: hallway, displayCount: 1, layouts: LAYOUTS }))
  })

  it('never clear the Schedule paused switch, which a schedule once called "paused" would have shared a topic with', () => {
    const messages = retired(['paused'])

    expect(messages.filter(message => message.topic === 'homeassistant/switch/wallcal_hallway/schedule_paused/config')).toEqual([expect.objectContaining({ payload: expect.stringContaining('Schedule paused') })])
  })
})
