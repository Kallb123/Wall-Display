import { describe, expect, it } from 'vitest'
import { alarmInputs, monitorInputs, mqttInputs, tilesInputs, timersInputs, triggersInputs, weatherInputs } from '../../../server/config/inputs'
import type { AppConfig } from '../../../server/config/schema'
import { stableJson } from '../../../server/config/stored'
import { load, minimalConfig } from './helpers'

// The inputs each service follows: they are null when the config turns the
// service off, and they must not move when only what the service ignores does
// (a display's theme, a person's colour).

type Raw = ReturnType<typeof minimalConfig>

const HA = { url: 'http://homeassistant.local:8123', token: 'token-one' }
const MQTT = { url: 'mqtt://broker.local:1883', username: 'wall', password: 'pw' }

async function configFrom(change: (raw: Raw) => void = () => {}): Promise<AppConfig> {
  const raw = minimalConfig()
  change(raw)
  return (await load({ config: raw })).config
}

const key = (value: unknown) => stableJson(value)

describe('mqttInputs', () => {
  it('is null without an mqtt block', async () => {
    expect(mqttInputs(await configFrom())).toBeNull()
  })

  it('does not change with a display preference, a person or the policies', async () => {
    const before = mqttInputs(await configFrom((raw) => { raw.mqtt = { ...MQTT } }))
    const after = mqttInputs(await configFrom((raw) => {
      raw.mqtt = { ...MQTT }
      raw.displays[0].theme = 'dark'
      raw.displays[0].night_text = 'first_event'
      raw.people[0].colour = '#000000'
    }))

    expect(before).not.toBeNull()
    expect(key(after)).toBe(key(before))
  })

  it('changes with the broker, a display, its name, or its monitor', async () => {
    const base = key(mqttInputs(await configFrom((raw) => { raw.mqtt = { ...MQTT }; raw.homeassistant = { ...HA } })))
    const changes: ((raw: Raw) => void)[] = [
      (raw) => { raw.mqtt = { ...MQTT, password: 'other' } },
      (raw) => { raw.mqtt = { ...MQTT, url: 'mqtt://other.local:1883' } },
      (raw) => { raw.displays[0].name = 'Hall' },
      (raw) => { raw.displays.push({ id: 'kitchen', name: 'Kitchen' }) },
      (raw) => { raw.timezone = 'Europe/Paris' },
      (raw) => { raw.displays[0].monitor = { entity_id: 'media_player.tv', wall_source: 'HDMI' } },
    ]
    for (const change of changes) {
      expect(key(mqttInputs(await configFrom((raw) => { raw.mqtt = { ...MQTT }; raw.homeassistant = { ...HA }; change(raw) })))).not.toBe(base)
    }
  })
})

describe('the Home Assistant services', () => {
  const withHa = (change: (raw: Raw) => void = () => {}) => configFrom((raw) => { raw.homeassistant = { ...HA }; change(raw) })

  it('are all off without a homeassistant block, except where they need nothing else', async () => {
    const config = await configFrom()
    expect([weatherInputs, alarmInputs, triggersInputs, timersInputs, monitorInputs, tilesInputs].map(inputs => inputs(config))).toEqual([null, null, null, null, null, null])
  })

  it('tiles read Home Assistant alone, and follow its address, its token and the display ids', async () => {
    const base = key(tilesInputs(await withHa()))
    expect(tilesInputs(await withHa())).not.toBeNull()
    expect(key(tilesInputs(await withHa((raw) => { raw.homeassistant.token = 'token-two' })))).not.toBe(base)
    expect(key(tilesInputs(await withHa((raw) => { raw.homeassistant.url = 'http://other.local:8123' })))).not.toBe(base)
    expect(key(tilesInputs(await withHa((raw) => { raw.displays.push({ id: 'kitchen', name: 'Kitchen' }) })))).not.toBe(base)
    expect(key(tilesInputs(await withHa((raw) => { raw.displays[0].theme = 'dark' })))).toBe(base)
  })

  it('weather follows its block, the token and the time zone, and is off without Home Assistant', async () => {
    const weather = { entity_id: 'weather.home' }
    const base = key(weatherInputs(await withHa((raw) => { raw.weather = weather })))
    expect(base).not.toBe('null')
    expect(key(weatherInputs(await withHa((raw) => { raw.weather = { ...weather, poll_seconds: 900 } })))).not.toBe(base)
    expect(key(weatherInputs(await withHa((raw) => { raw.weather = weather; raw.homeassistant.token = 'token-two' })))).not.toBe(base)
    expect(key(weatherInputs(await withHa((raw) => { raw.weather = weather; raw.displays[0].theme = 'dark' })))).toBe(base)
  })

  it('alarm follows its block and the token', async () => {
    const alarm = { entity_id: 'sensor.alarm' }
    const base = key(alarmInputs(await withHa((raw) => { raw.alarm = alarm })))
    expect(base).not.toBe('null')
    expect(key(alarmInputs(await withHa((raw) => { raw.alarm = alarm; raw.homeassistant.token = 'token-two' })))).not.toBe(base)
    expect(key(alarmInputs(await withHa((raw) => { raw.alarm = alarm; raw.displays[0].theme = 'dark' })))).toBe(base)
  })

  it('timers follow their block, the token and the display ids', async () => {
    const timers = { entities: [{ entity_id: 'timer.kitchen' }] }
    const config = await withHa((raw) => { raw.timers = timers })
    const base = key(timersInputs(config))
    expect(base).not.toBe('null')
    expect(key(timersInputs(await withHa((raw) => { raw.timers = timers; raw.displays.push({ id: 'kitchen', name: 'Kitchen' }) })))).not.toBe(base)
    expect(key(timersInputs(await withHa((raw) => { raw.timers = timers; raw.displays[0].theme = 'dark' })))).toBe(base)
  })

  it('triggers are off with none, and follow the list and the token', async () => {
    expect(triggersInputs(await withHa())).toBeNull()
    const trigger = { id: 'doorbell', when: { entity_id: 'binary_sensor.doorbell', to: 'on' }, actions: [{ type: 'refresh' }] }
    const config = await withHa((raw) => { raw.triggers = [trigger] })
    const base = key(triggersInputs(config))
    expect(base).not.toBe('null')
    expect(key(triggersInputs(await withHa((raw) => { raw.triggers = [trigger]; raw.homeassistant.token = 'token-two' })))).not.toBe(base)
    expect(key(triggersInputs(await withHa((raw) => { raw.triggers = [trigger]; raw.displays[0].theme = 'dark' })))).toBe(base)
  })

  it('monitor is off until a display has a monitor block, and follows each display\'s block', async () => {
    expect(monitorInputs(await withHa())).toBeNull()
    const monitor = { entity_id: 'media_player.tv', wall_source: 'HDMI' }
    const base = key(monitorInputs(await withHa((raw) => { raw.displays[0].monitor = monitor })))
    expect(base).not.toBe('null')
    expect(key(monitorInputs(await withHa((raw) => { raw.displays[0].monitor = { ...monitor, power: true } })))).not.toBe(base)
    expect(key(monitorInputs(await withHa((raw) => { raw.displays[0].monitor = monitor; raw.displays[0].theme = 'dark' })))).toBe(base)
  })
})
