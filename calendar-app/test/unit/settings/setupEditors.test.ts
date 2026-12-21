import { describe, expect, it } from 'vitest'
import { triggerBodySchema } from '../../../shared/triggers'
import {
  cameraBody,
  cameraCreateBody,
  cameraDraftFrom,
  curveBody,
  eventDataReads,
  eventsKeptBody,
  eventsKeptSummary,
  moved,
  nextCurvePoint,
  timersBody,
  timersDraftFrom,
  toggleDisplay,
  triggerAction,
  blankActionFields,
  triggerBody,
  triggerDraftFrom,
  typedNumber,
} from '../../../app/utils/setupEditors'

// The settings tabs' drafts for the Home Assistant features and the behaviour
// settings, and the bodies they send.

const ALL = ['hallway', 'kitchen', 'landing']

describe('typedNumber', () => {
  it('is null for blank, the number for a number, and NaN for nonsense', () => {
    expect(typedNumber('  ')).toBeNull()
    expect(typedNumber('12')).toBe(12)
    expect(typedNumber(7)).toBe(7)
    expect(typedNumber('x')).toBeNaN()
  })
})

describe('toggleDisplay', () => {
  it('lists the others when one is unticked from every display', () => {
    expect(toggleDisplay(null, 'kitchen', ALL)).toEqual(['hallway', 'landing'])
  })

  it('is every display again once the last is ticked back, in config order otherwise', () => {
    expect(toggleDisplay(['landing'], 'hallway', ALL)).toEqual(['hallway', 'landing'])
    expect(toggleDisplay(['hallway', 'landing'], 'kitchen', ALL)).toBeNull()
  })

  it('keeps an empty list, for the server to refuse', () => {
    expect(toggleDisplay(['kitchen'], 'kitchen', ALL)).toEqual([])
  })
})

describe('the behaviour bodies', () => {
  it('sends the time zone trimmed, and the months as numbers', () => {
    expect(eventsKeptBody({ monthsBack: '3', monthsAhead: '24' })).toEqual({ sync: { months_back: 3, months_ahead: 24 } })
    expect(eventsKeptSummary({ sync: { months_back: 1, months_ahead: 24 } })).toBe('This month, 1 month back and 24 months ahead.')
  })

  it('sends the curve as numbers, and adds a point ten times further on', () => {
    expect(curveBody([{ lux: '0', brightness: '30' }, { lux: '20', brightness: '60' }])).toEqual({ curve: [{ lux: 0, brightness: 30 }, { lux: 20, brightness: 60 }] })
    expect(nextCurvePoint([{ lux: '20', brightness: '60' }])).toEqual({ lux: '200', brightness: '100' })
    expect(nextCurvePoint([{ lux: '0', brightness: '30' }])).toEqual({ lux: '10', brightness: '100' })
  })
})

describe('the feature bodies', () => {
  it('round-trips the timers, leaving every display out', () => {
    const settings = { entities: [{ entity_id: 'timer.pasta', displays: null }, { entity_id: 'sensor.speaker_timers', displays: ['kitchen'] }], poll_seconds: 30, done_seconds: 0 }
    expect(timersBody(timersDraftFrom(settings))).toEqual({ entities: [{ entity_id: 'timer.pasta' }, { entity_id: 'sensor.speaker_timers', displays: ['kitchen'] }], poll_seconds: 30, done_seconds: 0 })
  })

  it('leaves a blank camera address out of an edit, and keeps it in an add', () => {
    const draft = cameraDraftFrom({ id: 'door', name: null, kind: 'auto', shown_as: 'video', where: 'cam.local/stream.mp4' })
    expect(cameraBody(draft)).toEqual({ kind: 'auto' })
    expect(cameraCreateBody('door', { ...draft, url: ' http://cam.local/x.mp4 ' })).toEqual({ id: 'door', url: 'http://cam.local/x.mp4', kind: 'auto' })
  })

  it('round-trips a state trigger and an event trigger, and the bodies pass the schema', () => {
    const state = { when: { entity_id: ['binary_sensor.door', 'binary_sensor.gate'], from: ['off'], to: ['on', 'open'] }, displays: ['hallway'], actions: [{ type: 'next_view' as const }] }
    const event = { when: { event_type: 'doorbell_pressed', event_data: { device: 'front' } }, actions: [{ type: 'set_screen' as const, screen: 'on' as const }] }
    for (const trigger of [state, event]) {
      const body = triggerBody(triggerDraftFrom(trigger))
      expect(body).toEqual(trigger)
      expect(triggerBodySchema.safeParse(body).success).toBe(true)
    }
  })

  it('says whether the event data reads as a JSON object', () => {
    expect(eventDataReads('')).toBe(true)
    expect(eventDataReads('{"a": 1}')).toBe(true)
    expect(eventDataReads('[1]')).toBe(false)
    expect(eventDataReads('{a')).toBe(false)
  })

  it('makes each action the form offers, each passing the schema', () => {
    const fields = { ...blankActionFields('door'), text: 'Hello', ttl: '30' }
    expect(triggerAction('set_camera', fields)).toEqual({ type: 'set_camera', camera: 'door', seconds: 60, wake: true })
    expect(triggerAction('set_camera_off', fields)).toEqual({ type: 'set_camera', camera: null })
    expect(triggerAction('set_overlay', fields)).toEqual({ type: 'set_overlay', overlay: { text: 'Hello', ttl: 30 } })
    for (const choice of ['set_camera', 'set_camera_off', 'set_screen_on', 'set_screen_off', 'set_view', 'next_view', 'set_overlay', 'set_overlay_off', 'set_brightness', 'toggle_photo', 'photo_next', 'show_wall', 'refresh'] as const) {
      const body = { when: { event_type: 'x' }, actions: [triggerAction(choice, fields)] }
      expect(triggerBodySchema.safeParse(body).success, choice).toBe(true)
    }
  })

  it('moves an action within the list', () => {
    expect(moved(['a', 'b', 'c'], 0, 1)).toEqual(['b', 'a', 'c'])
    expect(moved(['a', 'b', 'c'], 0, -1)).toEqual(['a', 'b', 'c'])
  })
})
