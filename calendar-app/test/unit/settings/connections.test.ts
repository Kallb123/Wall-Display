import { describe, expect, it } from 'vitest'
import { resolveConfig } from '../../../server/config/load'
import { ConfigRefusedError } from '../../../server/config/store'
import { applyHomeAssistant, applyMqtt, applyPin, ConnectionsRefusedError, connectionSettings, redactedHaUrl, refusalFromProblems, removeHomeAssistant, removeMqtt } from '../../../server/settings/connections'
import type { ConfigChange } from '../../../server/settings/connections'
import type { RawConfig } from '../../../server/config/stored'
import { rawConfig } from './helpers'

const raw = (extra: Record<string, unknown> = {}) => rawConfig(extra) as RawConfig
const ref = (name: string) => ({ $secret: name })

/** The refusal `run` throws, for a body that is wrong. */
function refused(run: () => ConfigChange) {
  try {
    run()
  } catch (error) {
    if (error instanceof ConnectionsRefusedError) return error.refusal
    throw error
  }
  throw new Error('was not refused')
}

describe('connectionSettings', () => {
  it('is all off for a config with no connections', () => {
    expect(connectionSettings(raw(), {})).toEqual({ homeassistant: null, mqtt: null, pin: 'not_set' })
  })

  it('reports each secret as saved, not set, or from the environment, and never its value', () => {
    const stored = raw({
      homeassistant: { url: 'http://ha.local:8123', token: ref('ha_token') },
      mqtt: { url: 'mqtt://mosquitto:1883', username: 'wall', password: ref('mqtt_password') },
      remote: { pin: ref('remote_pin') },
    })
    const status = connectionSettings(stored, { WALLCAL_SECRET_REMOTE_PIN: '1234', WALLCAL_SECRET_HA_TOKEN: '' })

    expect(status).toEqual({
      homeassistant: { url: 'http://ha.local:8123', token: 'saved' },
      mqtt: { url: 'mqtt://mosquitto:1883', username: 'saved', password: 'saved', client_id: 'wallcal', discovery: true, discovery_prefix: 'homeassistant' },
      pin: 'environment',
    })
    expect(connectionSettings(stored, { WALLCAL_SECRET_HA_TOKEN: 'x', WALLCAL_SECRET_MQTT_PASSWORD: 'y' }).homeassistant!.token).toBe('environment')
    expect(connectionSettings(stored, { WALLCAL_SECRET_MQTT_PASSWORD: 'y' }).mqtt!.password).toBe('environment')
    expect(JSON.stringify(status)).not.toContain('wall"')
  })

  it('strips credentials, query and fragment from the Home Assistant address', () => {
    const stored = raw({ homeassistant: { url: 'https://user:pw@ha.example.com:8123/prefix/?token=abc#x', token: ref('t') } })

    expect(connectionSettings(stored, {}).homeassistant!.url).toBe('https://ha.example.com:8123/prefix/')
    expect(redactedHaUrl('http://ha.local:8123/')).toBe('http://ha.local:8123')
  })

  it('shows the broker as scheme, host and port, with the saved settings', () => {
    const stored = raw({ mqtt: { url: 'mqtts://broker.example.com:8883', client_id: 'wall', discovery: false, discovery_prefix: 'ha' } })

    expect(connectionSettings(stored, {}).mqtt).toEqual({ url: 'mqtts://broker.example.com:8883', username: 'not_set', password: 'not_set', client_id: 'wall', discovery: false, discovery_prefix: 'ha' })
  })
})

describe('applyHomeAssistant', () => {
  it('saves the address and a new token under homeassistant_token', () => {
    const change = applyHomeAssistant(raw(), { url: ' http://ha.local:8123 ', token: 'tok' })

    expect(change.raw.homeassistant).toEqual({ url: 'http://ha.local:8123', token: ref('homeassistant_token') })
    expect(change.secrets).toEqual({ homeassistant_token: 'tok' })
  })

  it('needs a token when none is saved, and keeps the saved one when it is left out', () => {
    expect(refused(() => applyHomeAssistant(raw(), { url: 'http://ha.local:8123' })).fields).toEqual({ token: 'is needed, as none is saved yet' })

    const stored = raw({ homeassistant: { url: 'http://old:8123', token: ref('homeassistant_token') } })
    const change = applyHomeAssistant(stored, { url: 'http://new:8123' })
    expect(change.raw.homeassistant).toEqual({ url: 'http://new:8123', token: ref('homeassistant_token') })
    expect(change.secrets).toEqual({})
  })

  it('keeps the name a YAML !secret has when the token is replaced', () => {
    const stored = raw({ homeassistant: { url: 'http://ha:8123', token: ref('ha_token') } })
    const change = applyHomeAssistant(stored, { url: 'http://ha:8123', token: 'new' })

    expect(change.raw.homeassistant).toEqual({ url: 'http://ha:8123', token: ref('ha_token') })
    expect(change.secrets).toEqual({ ha_token: 'new' })
  })

  it('does not reuse a secret name another part of the config has', () => {
    const stored = raw({ remote: { pin: ref('homeassistant_token') } })

    expect(applyHomeAssistant(stored, { url: 'http://ha:8123', token: 'x' }).secrets).toEqual({ homeassistant_token_2: 'x' })
  })

  it('keeps a stored address with credentials when the redacted one is sent back', () => {
    const stored = raw({ homeassistant: { url: 'http://user:pw@ha.local:8123/?k=v', token: ref('t') } })

    expect(applyHomeAssistant(stored, { url: 'http://ha.local:8123' }).raw.homeassistant).toMatchObject({ url: 'http://user:pw@ha.local:8123/?k=v' })
    expect(applyHomeAssistant(stored, { url: 'http://other:8123' }).raw.homeassistant).toMatchObject({ url: 'http://other:8123' })
  })

  it('does not change the config it was given', () => {
    const stored = raw()
    applyHomeAssistant(stored, { url: 'http://ha:8123', token: 'x' })

    expect(stored.homeassistant).toBeUndefined()
  })

  it('turns Home Assistant off by dropping the block', () => {
    const stored = raw({ homeassistant: { url: 'http://ha:8123', token: ref('t') } })

    expect(removeHomeAssistant(stored).raw).not.toHaveProperty('homeassistant')
  })
})

describe('applyMqtt', () => {
  it('turns MQTT on with the password as a secret and the username in the config', () => {
    const change = applyMqtt(raw(), { url: 'mqtt://mosquitto:1883', username: 'wall', password: 'pw', discovery: false })

    expect(change.raw.mqtt).toEqual({ url: 'mqtt://mosquitto:1883', username: 'wall', password: ref('mqtt_password'), discovery: false })
    expect(change.secrets).toEqual({ mqtt_password: 'pw' })
  })

  it('keeps what is saved for what is left out, and clears with null', () => {
    const stored = raw({ mqtt: { url: 'mqtt://a:1883', username: 'wall', password: ref('mqtt_password'), client_id: 'x', discovery_prefix: 'ha' } })

    const kept = applyMqtt(stored, { url: 'mqtt://b:1883' })
    expect(kept.raw.mqtt).toEqual({ url: 'mqtt://b:1883', username: 'wall', password: ref('mqtt_password'), client_id: 'x', discovery_prefix: 'ha' })
    expect(kept.secrets).toEqual({})

    const cleared = applyMqtt(stored, { url: 'mqtt://a:1883', username: null, password: null })
    expect(cleared.raw.mqtt).toEqual({ url: 'mqtt://a:1883', client_id: 'x', discovery_prefix: 'ha' })
    expect(cleared.secrets).toEqual({})
  })

  it('keeps the names of a username and password that are YAML secrets', () => {
    const stored = raw({ mqtt: { url: 'mqtt://a:1883', username: ref('mq_user'), password: ref('mq_pass') } })
    const change = applyMqtt(stored, { url: 'mqtt://a:1883', username: 'new', password: 'newer' })

    expect(change.raw.mqtt).toMatchObject({ username: ref('mq_user'), password: ref('mq_pass') })
    expect(change.secrets).toEqual({ mq_user: 'new', mq_pass: 'newer' })
  })

  it('turns MQTT off by dropping the block', () => {
    expect(removeMqtt(raw({ mqtt: { url: 'mqtt://a:1883' } })).raw).not.toHaveProperty('mqtt')
  })
})

describe('applyPin', () => {
  it('saves the PIN as remote_pin, keeping a YAML name', () => {
    expect(applyPin(raw(), { pin: '2468' })).toEqual({ raw: expect.objectContaining({ remote: { pin: ref('remote_pin') } }), secrets: { remote_pin: '2468' } })
    expect(applyPin(raw({ remote: { pin: ref('wall_pin') } }), { pin: '13579' }).secrets).toEqual({ wall_pin: '13579' })
  })

  it('turns the PIN off with null, dropping an empty remote block', () => {
    expect(applyPin(raw({ remote: { pin: ref('remote_pin') } }), { pin: null }).raw).not.toHaveProperty('remote')
  })
})

describe('bodies', () => {
  it('refuses a field that is wrong by its key, without echoing a value', () => {
    expect(refused(() => applyHomeAssistant(raw(), { url: '', token: 5 })).fields).toEqual({ url: 'must not be empty', token: 'must be text' })
    expect(refused(() => applyHomeAssistant(raw(), {})).fields).toEqual({ url: 'is needed' })
    expect(refused(() => applyMqtt(raw(), { url: 'mqtt://a:1883', discovery: 'yes', username: '' })).fields).toEqual({ discovery: 'must be true or false', username: 'must not be empty' })
    expect(refused(() => applyPin(raw(), { pin: '12ab' })).fields).toEqual({ pin: 'must be 4 to 12 digits' })
    expect(refused(() => applyPin(raw(), {})).fields).toEqual({ pin: 'is needed' })
  })

  it('refuses keys it does not know', () => {
    expect(refused(() => applyHomeAssistant(raw(), { url: 'http://a', token: 't', extra: 1 })).fields).toEqual({ extra: 'is not a setting here' })
    expect(refused(() => applyMqtt(raw(), { url: 'mqtt://a:1883', weather: {} })).fields).toEqual({ weather: 'is not a setting here' })
  })

  it('refuses a body that is not an object', () => {
    expect(refused(() => applyPin(raw(), 'nope'))).toEqual({ fields: {}, problems: ['The body must be a JSON object'] })
    expect(refused(() => applyMqtt(raw(), null)).problems).toHaveLength(1)
  })
})

describe('refusalFromProblems', () => {
  const problems = ['mqtt.password: needs a username as well', 'mqtt.url: must be an mqtt:// or mqtts:// URL', 'weather: reads a Home Assistant weather entity, but there is no "homeassistant" block', 'homeassistant.url: must be an http:// or https:// URL']

  it('maps the section\'s own fields and keeps the rest whole', () => {
    expect(refusalFromProblems(problems, 'mqtt', ['url', 'password'])).toEqual({
      fields: { password: 'needs a username as well', url: 'must be an mqtt:// or mqtts:// URL' },
      problems: [problems[2], problems[3]],
    })
    expect(refusalFromProblems(['remote.pin: must be 4 to 12 digits (quote it)'], 'remote', ['pin']).fields).toEqual({ pin: 'must be 4 to 12 digits (quote it)' })
  })

  it('goes through the config checks: no Home Assistant while the weather needs it, and a password without a username', () => {
    const resolve = (config: Record<string, unknown>) => {
      try {
        resolveConfig(config, { baseDir: '/etc/wallcal', lookup: () => ({ value: 'v' }), env: {}, header: 'x' })
      } catch (error) {
        return (error as { problems: string[] }).problems
      }
      return []
    }
    const noHa = resolve({ ...rawConfig({ weather: { entity_id: 'weather.home' } }) })
    expect(refusalFromProblems(noHa, 'homeassistant', ['url', 'token'])).toEqual({ fields: {}, problems: [expect.stringContaining('weather')] })

    const noUser = resolve(applyMqtt(raw(), { url: 'mqtt://a:1883', password: 'pw' }).raw as Record<string, unknown>)
    expect(refusalFromProblems(noUser, 'mqtt', ['url', 'password']).fields.password).toContain('username')
    expect(new ConfigRefusedError(noUser).problems).toEqual(noUser)
  })
})
