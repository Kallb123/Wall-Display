import { describe, expect, it } from 'vitest'
import {
  applyAlarm,
  applyCameraCreate,
  applyCameraRemove,
  applyCameraUpdate,
  applyTimers,
  applyTriggerCreate,
  applyTriggerRemove,
  applyTriggerUpdate,
  applyWeather,
  cameraWhere,
  homeAssistantFeatureSettings,
  removeFeature,
} from '../../../server/settings/features'
import { SettingsRefusedError, UnknownItemError } from '../../../server/settings/refusal'
import type { SettingsChange } from '../../../server/settings/refusal'
import { saveChange } from '../../../server/settings/save'
import { storeWith } from '../config/storeHelpers'
import { rawConfig } from './helpers'

// The Home Assistant features: the bodies, and the writes against the config's
// own checks, through a real config store.

const HA = { homeassistant: { url: 'http://ha.local:8123', token: 'secret-token' } }
const DOORBELL = { id: 'doorbell', name: 'Front door', url: 'http://user:pw@go2rtc.local:1984/api/stream.mp4?src=door&token=SECRET' }
const RING = {
  id: 'ring',
  when: { entity_id: 'binary_sensor.doorbell', to: 'on' },
  displays: ['hallway'],
  actions: [{ type: 'set_camera', camera: 'doorbell' }],
}

function setup(extra: Record<string, unknown> = {}, display: Record<string, unknown> = {}) {
  const context = storeWith(rawConfig(extra, display))
  const save = (build: (raw: ReturnType<typeof context.store.raw>) => SettingsChange) => saveChange(context.store, build)
  const settings = () => homeAssistantFeatureSettings(context.store.config(), context.store.raw())
  return { ...context, save, settings }
}

function refusal(run: () => unknown) {
  try {
    run()
  } catch (error) {
    if (error instanceof SettingsRefusedError) return error.refusal
    throw error
  }
  throw new Error('was not refused')
}

describe('homeAssistantFeatureSettings', () => {
  it('is empty when nothing is set up', () => {
    expect(setup().settings()).toEqual({
      homeassistant: false,
      displays: [{ id: 'hallway', name: 'Hallway' }, { id: 'kitchen', name: 'Kitchen' }],
      weather: null,
      alarm: null,
      timers: null,
      cameras: [],
      triggers: [],
    })
  })

  it('reads each feature with its defaults, a camera as written with how it is shown, and a trigger as written', () => {
    const { settings } = setup({
      ...HA,
      weather: { entity_id: 'weather.home' },
      alarm: { entity_id: 'sensor.phone_next_alarm', poll_seconds: 60 },
      timers: { entities: [{ entity_id: 'timer.pasta', displays: ['kitchen'] }, { entity_id: 'sensor.speaker_timers' }] },
      cameras: [DOORBELL, { id: 'drive', url: 'http://go2rtc.local:1984/api/frame.jpeg', kind: 'page' }],
      triggers: [RING, { id: 'party', when: { event_type: 'party_time', event_data: { room: 'kitchen' } }, actions: [{ type: 'next_view' }] }],
    })

    expect(settings()).toMatchObject({
      homeassistant: true,
      weather: { entity_id: 'weather.home', poll_seconds: 600 },
      alarm: { entity_id: 'sensor.phone_next_alarm', poll_seconds: 60 },
      timers: { entities: [{ entity_id: 'timer.pasta', displays: ['kitchen'] }, { entity_id: 'sensor.speaker_timers', displays: null }], poll_seconds: 30, done_seconds: 60 },
      cameras: [
        { id: 'doorbell', name: 'Front door', kind: 'auto', shown_as: 'video', where: 'go2rtc.local:1984/api/stream.mp4' },
        { id: 'drive', name: null, kind: 'page', shown_as: 'page', where: 'go2rtc.local:1984/api/frame.jpeg' },
      ],
      triggers: [
        { id: 'ring', when: { entity_id: ['binary_sensor.doorbell'], to: ['on'] }, displays: ['hallway'], actions: [{ type: 'set_camera', camera: 'doorbell', seconds: 60, wake: true }] },
        { id: 'party', when: { event_type: 'party_time', event_data: { room: 'kitchen' } }, actions: [{ type: 'next_view' }] },
      ],
    })
  })

  it('never gives back a camera address, its credentials or its query', () => {
    const text = JSON.stringify(setup({ cameras: [DOORBELL] }).settings())
    for (const secret of ['pw', 'SECRET', 'src=door', 'http://']) expect(text).not.toContain(secret)
  })

  it('cameraWhere is the host and path only', () => {
    expect(cameraWhere(DOORBELL.url)).toBe('go2rtc.local:1984/api/stream.mp4')
    expect(cameraWhere('http://cam.local/')).toBe('cam.local')
    expect(cameraWhere('not an address')).toBeNull()
  })
})

describe('the weather, alarm and timers', () => {
  it('sets up the weather, leaving a poll left out to its default, and changes it', () => {
    const { save, settings, store } = setup(HA)
    save(raw => applyWeather(raw, { entity_id: 'weather.home' }))
    expect(store.raw().weather).toEqual({ entity_id: 'weather.home' })
    save(raw => applyWeather(raw, { entity_id: 'weather.garden', poll_seconds: 120 }))
    expect(settings().weather).toEqual({ entity_id: 'weather.garden', poll_seconds: 120 })
  })

  it('names the field that is wrong, with the config\'s message', () => {
    const { save } = setup(HA)
    expect(refusal(() => save(raw => applyWeather(raw, { entity_id: 'sensor.home', poll_seconds: 10 })))).toEqual({
      fields: { entity_id: 'must be a weather entity id like "weather.home"', poll_seconds: expect.stringContaining('60') },
      problems: [],
    })
    expect(refusal(() => save(raw => applyWeather(raw, { entity_id: 'weather.home', city: 'Leeds' }))).fields).toEqual({ city: 'is not a setting here' })
  })

  it('is refused without Home Assistant, and nothing is saved', () => {
    const { save, store } = setup()
    const refused = refusal(() => save(raw => applyAlarm(raw, { entity_id: 'sensor.phone_next_alarm' })))
    expect(refused.problems).toEqual([expect.stringContaining('there is no "homeassistant" block')])
    expect(store.raw().alarm).toBeUndefined()
  })

  it('refuses to turn the alarm off while a night view shows it', () => {
    const { save } = setup({ ...HA, alarm: { entity_id: 'sensor.phone_next_alarm' } }, { night_text: 'next_alarm' })
    expect(refusal(() => save(raw => removeFeature(raw, 'alarm'))).problems).toEqual([expect.stringContaining('displays[0].night_text: is next_alarm')])
  })

  it('turns a feature off', () => {
    const { save, settings } = setup({ ...HA, weather: { entity_id: 'weather.home' } })
    save(raw => removeFeature(raw, 'weather'))
    expect(settings().weather).toBeNull()
  })

  it('replaces the timers, and names an unknown display by its place in the body', () => {
    const { save, settings } = setup(HA)
    save(raw => applyTimers(raw, { entities: [{ entity_id: 'timer.pasta' }], done_seconds: 0 }))
    expect(settings().timers).toEqual({ entities: [{ entity_id: 'timer.pasta', displays: null }], poll_seconds: 30, done_seconds: 0 })
    expect(refusal(() => save(raw => applyTimers(raw, { entities: [{ entity_id: 'timer.pasta', displays: ['garage'] }] }))).fields)
      .toEqual({ 'entities[0].displays[0]': 'unknown display "garage" (must be the id of an entry in displays)' })
    expect(refusal(() => save(raw => applyTimers(raw, { entities: [] }))).fields).toEqual({ entities: 'must list at least one entity' })
  })
})

describe('cameras', () => {
  it('adds a camera, leaving auto and a missing name out of the config', () => {
    const { save, store } = setup()
    save(raw => applyCameraCreate(raw, { id: 'door', url: 'http://go2rtc.local/api/stream.mp4', kind: 'auto' }))
    expect(store.raw().cameras).toEqual([{ id: 'door', url: 'http://go2rtc.local/api/stream.mp4' }])
  })

  it('refuses an id in use and an address that is not http', () => {
    const { save } = setup({ cameras: [DOORBELL] })
    expect(refusal(() => save(raw => applyCameraCreate(raw, { id: 'doorbell', url: 'http://x.local/' }))).fields).toEqual({ id: 'is already the id of a camera' })
    expect(refusal(() => save(raw => applyCameraCreate(raw, { id: 'drive', url: 'rtsp://x.local/' }))).fields).toEqual({ url: 'must be an http:// or https:// URL' })
  })

  it('keeps the saved address when the update leaves it out', () => {
    const { save, store, settings } = setup({ cameras: [DOORBELL] })
    save(raw => applyCameraUpdate(raw, 'doorbell', { name: 'Door', kind: 'page' }))
    expect(store.raw().cameras).toEqual([{ id: 'doorbell', name: 'Door', url: DOORBELL.url, kind: 'page' }])
    save(raw => applyCameraUpdate(raw, 'doorbell', { url: 'http://cam.local/frame.jpeg' }))
    expect(settings().cameras).toEqual([{ id: 'doorbell', name: null, kind: 'auto', shown_as: 'image', where: 'cam.local/frame.jpeg' }])
    expect(() => save(raw => applyCameraUpdate(raw, 'garage', {}))).toThrow(UnknownItemError)
  })

  it('refuses to remove a camera a trigger shows, and removes one no trigger shows', () => {
    const { save, store } = setup({ ...HA, cameras: [DOORBELL, { id: 'drive', url: 'http://x.local/' }], triggers: [RING] })
    expect(refusal(() => save(raw => applyCameraRemove(raw, 'doorbell')))).toEqual({ fields: {}, problems: ['Front door is still shown by the trigger ring'] })
    save(raw => applyCameraRemove(raw, 'drive'))
    expect((store.raw().cameras as unknown[]).length).toBe(1)
  })
})

describe('triggers', () => {
  it('adds a trigger as written, every list a list', () => {
    const { save, store, settings } = setup({ ...HA, cameras: [DOORBELL] })
    save(raw => applyTriggerCreate(raw, RING))
    expect(store.raw().triggers).toEqual([{ id: 'ring', when: { entity_id: ['binary_sensor.doorbell'], to: ['on'] }, displays: ['hallway'], actions: [{ type: 'set_camera', camera: 'doorbell', seconds: 60, wake: true }] }])
    expect(settings().triggers).toHaveLength(1)
  })

  it('names what is wrong in the body by its path', () => {
    const { save } = setup({ ...HA, cameras: [DOORBELL] })
    expect(refusal(() => save(raw => applyTriggerCreate(raw, { ...RING, when: { entity_id: 'binary_sensor.doorbell', event_type: 'x' } }))).fields)
      .toEqual({ when: 'must set either entity_id (a state change) or event_type (an event), not both' })
    expect(refusal(() => save(raw => applyTriggerCreate(raw, { ...RING, actions: [{ type: 'set_camera', camera: 'garage' }] }))).fields)
      .toEqual({ 'actions[0].camera': 'unknown camera "garage" (must be the id of an entry in cameras)' })
    expect(refusal(() => save(raw => applyTriggerCreate(raw, { ...RING, displays: ['garage'] }))).fields)
      .toEqual({ 'displays[0]': 'unknown display "garage" (must be the id of an entry in displays)' })
  })

  it('is refused without Home Assistant', () => {
    const { save } = setup({ cameras: [DOORBELL] })
    expect(refusal(() => save(raw => applyTriggerCreate(raw, RING))).problems).toEqual([expect.stringContaining('listens to Home Assistant')])
  })

  it('replaces and removes a trigger, and removes the key with the last one', () => {
    const { save, store, settings } = setup({ ...HA, cameras: [DOORBELL], triggers: [RING] })
    save(raw => applyTriggerUpdate(raw, 'ring', { when: { event_type: 'doorbell_pressed' }, actions: [{ type: 'set_screen', screen: 'on' }] }))
    expect(settings().triggers).toEqual([{ id: 'ring', when: { event_type: 'doorbell_pressed' }, actions: [{ type: 'set_screen', screen: 'on' }] }])
    save(raw => applyTriggerRemove(raw, 'ring'))
    expect(store.raw().triggers).toBeUndefined()
    expect(() => save(raw => applyTriggerRemove(raw, 'ring'))).toThrow(UnknownItemError)
  })
})
