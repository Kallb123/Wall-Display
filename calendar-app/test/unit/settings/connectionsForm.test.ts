import { describe, expect, it } from 'vitest'
import {
  connectionFailure,
  homeAssistantBody,
  homeAssistantDirty,
  homeAssistantDraft,
  homeAssistantMissing,
  mqttBody,
  mqttDirty,
  mqttDraft,
  mqttMissing,
  pinProblem,
  secretChange,
  secretStateLabel,
} from '../../../app/utils/connections'
import type { SavedHomeAssistant, SavedMqtt } from '../../../app/utils/connections'

const ha = (changes: Partial<SavedHomeAssistant> = {}): SavedHomeAssistant => ({ url: 'http://ha.local:8123', token: 'saved', ...changes })
const mqtt = (changes: Partial<SavedMqtt> = {}): SavedMqtt => ({
  url: 'mqtt://mosquitto:1883',
  username: 'saved',
  password: 'not_set',
  client_id: 'wallcal',
  discovery: true,
  discovery_prefix: 'homeassistant',
  ...changes,
})

describe('secretChange', () => {
  it('keeps a saved secret that was not touched', () => {
    expect(secretChange('saved', { mode: 'keep', text: '' })).toBeUndefined()
    expect(secretChange('environment', { mode: 'keep', text: 'ignored' })).toBeUndefined()
  })

  it('replaces it with the typed text, but never with nothing', () => {
    expect(secretChange('saved', { mode: 'replace', text: 'new' })).toBe('new')
    expect(secretChange('saved', { mode: 'replace', text: '' })).toBeUndefined()
  })

  it('takes text typed where nothing is saved, without pressing Replace', () => {
    expect(secretChange('not_set', { mode: 'keep', text: 'first' })).toBe('first')
  })

  it('clears with null, but only something that is set', () => {
    expect(secretChange('saved', { mode: 'clear', text: '' })).toBeNull()
    expect(secretChange('not_set', { mode: 'clear', text: '' })).toBeUndefined()
  })

  it('words each state without a value', () => {
    expect(secretStateLabel('saved')).toBe('Set')
    expect(secretStateLabel('not_set')).toBe('Not set')
    expect(secretStateLabel('environment')).toBe('Set in the environment (overrides what is saved here)')
  })
})

describe('the Home Assistant form', () => {
  it('starts from the saved address, with the token untouched', () => {
    const draft = homeAssistantDraft(ha())
    expect(draft).toEqual({ url: 'http://ha.local:8123', token: { mode: 'keep', text: '' } })
    expect(homeAssistantDirty(ha(), draft)).toBe(false)
  })

  it('leaves the token out of the body unless it was replaced', () => {
    const draft = homeAssistantDraft(ha())
    draft.url = 'http://other:8123 '
    expect(homeAssistantBody(ha(), draft)).toEqual({ url: 'http://other:8123' })
    draft.token = { mode: 'replace', text: 'abc' }
    expect(homeAssistantBody(ha(), draft)).toEqual({ url: 'http://other:8123', token: 'abc' })
  })

  it('is dirty for a new address or a replaced token', () => {
    const draft = homeAssistantDraft(ha())
    draft.token = { mode: 'replace', text: 'abc' }
    expect(homeAssistantDirty(ha(), draft)).toBe(true)
    expect(homeAssistantDirty(ha(), { ...homeAssistantDraft(ha()), url: 'http://x' })).toBe(true)
  })

  it('needs an address and, with none saved, a token', () => {
    expect(homeAssistantMissing(null, homeAssistantDraft(null))).toEqual({ url: 'is needed', token: 'is needed' })
    expect(homeAssistantMissing(ha(), homeAssistantDraft(ha()))).toEqual({})
    expect(homeAssistantMissing(null, { url: 'http://x', token: { mode: 'keep', text: 'abc' } })).toEqual({})
  })

  it('is not dirty when nothing is typed for a new setup', () => {
    expect(homeAssistantDirty(null, homeAssistantDraft(null))).toBe(false)
  })
})

describe('the MQTT form', () => {
  it('sends only the address when nothing else changed', () => {
    const draft = mqttDraft(mqtt())
    expect(mqttDirty(mqtt(), draft)).toBe(false)
    expect(mqttBody(mqtt(), draft)).toEqual({ url: 'mqtt://mosquitto:1883' })
  })

  it('sends a replaced password, null to clear the username, and what else changed', () => {
    const draft = mqttDraft(mqtt())
    draft.password = { mode: 'keep', text: 'pw' }
    draft.username = { mode: 'clear', text: '' }
    draft.discovery = false
    draft.discovery_prefix = 'ha'
    draft.client_id = 'wall'
    expect(mqttDirty(mqtt(), draft)).toBe(true)
    expect(mqttBody(mqtt(), draft)).toEqual({ url: 'mqtt://mosquitto:1883', username: null, password: 'pw', client_id: 'wall', discovery: false, discovery_prefix: 'ha' })
  })

  it('sends the whole setup the first time, with the defaults', () => {
    const draft = mqttDraft(null)
    draft.url = 'mqtt://broker:1883'
    expect(mqttBody(null, draft)).toEqual({ url: 'mqtt://broker:1883', client_id: 'wallcal', discovery: true, discovery_prefix: 'homeassistant' })
    expect(mqttDirty(null, draft)).toBe(true)
    expect(mqttMissing(mqttDraft(null))).toEqual({ url: 'is needed' })
  })
})

describe('pinProblem', () => {
  it('accepts 4 to 12 digits', () => {
    expect(pinProblem('1234')).toBeNull()
    expect(pinProblem('123456789012')).toBeNull()
  })

  it('refuses anything else', () => {
    for (const pin of ['', '123', '1234567890123', '12a4', '12 34']) expect(pinProblem(pin)).not.toBeNull()
  })
})

describe('connectionFailure', () => {
  it('reads a 400 refusal', () => {
    const error = { statusCode: 400, data: { statusCode: 400, message: 'Not saved', data: { fields: { url: 'must be an address', n: 3 }, problems: ['weather reads Home Assistant', 4] } } }
    expect(connectionFailure(error)).toEqual({ status: 400, message: 'Not saved', fields: { url: 'must be an address' }, problems: ['weather reads Home Assistant'] })
  })

  it('has no fields for any other failure', () => {
    expect(connectionFailure({ statusCode: 500, data: { message: 'boom' } })).toEqual({ status: 500, message: 'boom', fields: {}, problems: [] })
    expect(connectionFailure(new TypeError('Failed to fetch')).status).toBeNull()
  })
})
