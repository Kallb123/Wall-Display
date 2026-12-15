import { describe, expect, it } from 'vitest'
import type { Command, DisplayState } from '../../../shared/display'
import { defaultDisplayState } from '../../../server/control/commands'
import {
  AVAILABILITY_TOPIC,
  BUTTON_GESTURES,
  buttonPayloadReason,
  COMMAND_TOPICS,
  displayBase,
  parseButtonPayload,
  parseCommandPayload,
  parseCameraStatePayload,
  parseCommandTopic,
  parsePresenceDetailPayload,
  parseIlluminancePayload,
  parsePresencePayload,
  parseSchedulePausedPayload,
  parseSchedulePayload,
  PI_BUTTON_TOPIC,
  PI_CAMERA_SET_TOPIC,
  PI_CAMERA_STATE_TOPIC,
  PI_PRESENCE_DETAIL_TOPIC,
  cameraSetPayload,
  cameraStatePayloadReason,
  presenceDetailPayloadReason,
  PI_ILLUMINANCE_TOPIC,
  PI_PRESENCE_TOPIC,
  PI_SCREEN_INPUT_TOPIC,
  illuminancePayloadReason,
  MONITOR_INPUT_TOPIC,
  monitorInputPayload,
  parseScreenInputPayload,
  screenInputPayloadReason,
  presencePayloadReason,
  PI_SCREEN_SCHEDULE_TOPIC,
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
  STATE_TOPICS,
  statePayloads,
  topicFor,
} from '../../../server/mqtt/topics'
import type { CommandTopic } from '../../../server/mqtt/topics'

// How topics and payloads turn into commands and back (architecture §7.3).
// contract.test.ts holds the same rules against contracts/mqtt.json.

function state(overrides: Partial<DisplayState> = {}): DisplayState {
  return { ...defaultDisplayState(), ...overrides }
}

function command(suffix: CommandTopic, payload: string): Command {
  const parsed = parseCommandPayload(suffix, payload)
  if (!parsed.ok) throw new Error(parsed.reason)
  return parsed.command
}

function reason(suffix: CommandTopic, payload: string): string {
  const parsed = parseCommandPayload(suffix, payload)
  if (parsed.ok) throw new Error(`${suffix} accepted ${JSON.stringify(payload)}`)
  return parsed.reason
}

describe('topic names', () => {
  it('puts a display under the root', () => {
    expect(displayBase('hallway')).toBe('wallcal/hallway')
    expect(topicFor('hallway', 'view/set')).toBe('wallcal/hallway/view/set')
    expect(topicFor('hallway', AVAILABILITY_TOPIC)).toBe('wallcal/hallway/availability')
  })
})

describe('parseCommandTopic', () => {
  it('finds the display and the command in every command topic', () => {
    for (const suffix of COMMAND_TOPICS) {
      expect(parseCommandTopic(topicFor('hallway', suffix))).toEqual({ displayId: 'hallway', suffix })
    }
  })

  it('leaves out anything that is not a command topic of the app', () => {
    for (const topic of [
      'wallcal/hallway/view/state',
      'wallcal/hallway/availability',
      'wallcal/hallway/pi/screen/set',
      'wallcal/hallway/pi/button',
      'wallcal/hallway/pi/presence',
      'wallcal/hallway/pi/illuminance',
      'wallcal/hallway/view/set/extra',
      'wallcal/hallway/View/set',
      'wallcal/hallway',
      'wallcal//view/set',
      'wallcal/view/set',
      'other/hallway/view/set',
      'hallway/view/set',
      '/wallcal/hallway/view/set',
      '',
    ]) {
      expect(parseCommandTopic(topic), topic).toBeNull()
    }
  })
})

describe('the button topic', () => {
  it('is under pi/, for the display, and is not a command topic', () => {
    expect(PI_BUTTON_TOPIC).toBe('pi/button')
    expect(topicFor('hallway', PI_BUTTON_TOPIC)).toBe('wallcal/hallway/pi/button')
    expect((COMMAND_TOPICS as readonly string[]).includes(PI_BUTTON_TOPIC)).toBe(false)
    expect(parseCommandTopic(topicFor('hallway', PI_BUTTON_TOPIC))).toBeNull()
  })
})

describe('parseButtonPayload', () => {
  it('names the gesture in each of the three payloads', () => {
    expect(BUTTON_GESTURES).toEqual(['single', 'double', 'long'])
    for (const gesture of BUTTON_GESTURES) expect(parseButtonPayload(gesture)).toBe(gesture)
  })

  it('takes nothing else: no other case, no spaces, no other word, no empty payload', () => {
    for (const payload of ['Single', 'DOUBLE', 'long ', ' long', 'long\n', 'triple', 'press', 'single,double', '', ' ', 'toString', '__proto__']) {
      expect(parseButtonPayload(payload), JSON.stringify(payload)).toBeNull()
    }
  })

  it('has a reason that names the topic and quotes at most 60 characters of the payload', () => {
    expect(buttonPayloadReason('triple')).toBe('pi/button: must be single, double or long (got "triple")')
    expect(buttonPayloadReason('a\nb')).toBe('pi/button: must be single, double or long (got "a\\nb")')
    expect(buttonPayloadReason('x'.repeat(61))).toBe(`pi/button: must be single, double or long (got "${'x'.repeat(60)}…")`)
  })
})

describe('the presence topic', () => {
  it('is under pi/, for the display, and is not a command topic', () => {
    expect(PI_PRESENCE_TOPIC).toBe('pi/presence')
    expect(topicFor('hallway', PI_PRESENCE_TOPIC)).toBe('wallcal/hallway/pi/presence')
    expect((COMMAND_TOPICS as readonly string[]).includes(PI_PRESENCE_TOPIC)).toBe(false)
    expect(parseCommandTopic(topicFor('hallway', PI_PRESENCE_TOPIC))).toBeNull()
  })
})

describe('parsePresencePayload', () => {
  it('reads ON as someone there and OFF as nobody', () => {
    expect(parsePresencePayload('ON')).toBe(true)
    expect(parsePresencePayload('OFF')).toBe(false)
  })

  it('takes nothing else: no other case, no spaces, no other word, no empty payload', () => {
    for (const payload of ['on', 'Off', 'ON ', ' OFF', 'ON\n', 'true', 'false', '1', '0', 'present', '', ' ', 'toString', '__proto__']) {
      expect(parsePresencePayload(payload), JSON.stringify(payload)).toBeNull()
    }
  })

  it('has a reason that names the topic and quotes at most 60 characters of the payload', () => {
    expect(presencePayloadReason('on')).toBe('pi/presence: must be ON or OFF (got "on")')
    expect(presencePayloadReason('a\nb')).toBe('pi/presence: must be ON or OFF (got "a\\nb")')
    expect(presencePayloadReason('x'.repeat(61))).toBe(`pi/presence: must be ON or OFF (got "${'x'.repeat(60)}…")`)
  })
})

describe('the presence detail topic', () => {
  const detail = { state: 'ON', mode: 'any', reason: 'presence', failed: false, inputs: { presence: { present: true, healthy: true, blind: false, ghosts: 0 } } }

  it('is under pi/, for the display, and is not a command topic', () => {
    expect(PI_PRESENCE_DETAIL_TOPIC).toBe('pi/presence/detail')
    expect(topicFor('hallway', PI_PRESENCE_DETAIL_TOPIC)).toBe('wallcal/hallway/pi/presence/detail')
    expect(parseCommandTopic(topicFor('hallway', PI_PRESENCE_DETAIL_TOPIC))).toBeNull()
  })

  it('reads a detail as the contract has it', () => {
    expect(parsePresenceDetailPayload(JSON.stringify(detail))).toEqual(detail)
    expect(parsePresenceDetailPayload(JSON.stringify({ ...detail, state: null }))?.state).toBeNull()
  })

  it('takes nothing else: not JSON, not an object, an unknown key, a bad state, no inputs', () => {
    for (const payload of ['', 'nope', '[]', 'null', '{}', JSON.stringify({ ...detail, extra: 1 }), JSON.stringify({ ...detail, state: 'on' }), JSON.stringify({ ...detail, inputs: {} })]) {
      expect(parsePresenceDetailPayload(payload), JSON.stringify(payload)).toBeNull()
    }
  })

  it('has a reason that names the topic and quotes at most 60 characters of the payload', () => {
    expect(presenceDetailPayloadReason('nope')).toBe('pi/presence/detail: must be a JSON object as the contract describes (got "nope")')
    expect(presenceDetailPayloadReason('x'.repeat(61))).toBe(`pi/presence/detail: must be a JSON object as the contract describes (got "${'x'.repeat(60)}…")`)
  })
})

describe('the camera topics', () => {
  it('are under pi/, for the display, and are not command topics', () => {
    expect(PI_CAMERA_STATE_TOPIC).toBe('pi/camera/state')
    expect(PI_CAMERA_SET_TOPIC).toBe('pi/camera/set')
    expect(topicFor('hallway', PI_CAMERA_SET_TOPIC)).toBe('wallcal/hallway/pi/camera/set')
    expect(parseCommandTopic(topicFor('hallway', PI_CAMERA_SET_TOPIC))).toBeNull()
    expect(parseCommandTopic(topicFor('hallway', PI_CAMERA_STATE_TOPIC))).toBeNull()
  })

  it('reads ON as on and OFF as off, and takes nothing else', () => {
    expect(parseCameraStatePayload('ON')).toBe('on')
    expect(parseCameraStatePayload('OFF')).toBe('off')
    for (const payload of ['on', 'Off', 'ON ', 'ON\n', 'true', '1', '', ' ', 'toString']) {
      expect(parseCameraStatePayload(payload), JSON.stringify(payload)).toBeNull()
    }
  })

  it('sends ON to switch the camera on and OFF to switch it off', () => {
    expect(cameraSetPayload(true)).toBe('ON')
    expect(cameraSetPayload(false)).toBe('OFF')
  })

  it('has a reason that names the topic and quotes at most 60 characters of the payload', () => {
    expect(cameraStatePayloadReason('on')).toBe('pi/camera/state: must be ON or OFF (got "on")')
    expect(cameraStatePayloadReason('x'.repeat(61))).toBe(`pi/camera/state: must be ON or OFF (got "${'x'.repeat(60)}…")`)
  })
})

describe('the illuminance topic', () => {
  it('is under pi/, for the display, and is not a command topic', () => {
    expect(PI_ILLUMINANCE_TOPIC).toBe('pi/illuminance')
    expect(topicFor('hallway', PI_ILLUMINANCE_TOPIC)).toBe('wallcal/hallway/pi/illuminance')
    expect((COMMAND_TOPICS as readonly string[]).includes(PI_ILLUMINANCE_TOPIC)).toBe(false)
    expect(parseCommandTopic(topicFor('hallway', PI_ILLUMINANCE_TOPIC))).toBeNull()
  })
})

describe('parseIlluminancePayload', () => {
  it('reads a whole number or a decimal of lux', () => {
    expect(parseIlluminancePayload('0')).toBe(0)
    expect(parseIlluminancePayload('0.25')).toBe(0.25)
    expect(parseIlluminancePayload('12.5')).toBe(12.5)
    expect(parseIlluminancePayload('430')).toBe(430)
    expect(parseIlluminancePayload('100000')).toBe(100000)
  })

  it('takes more decimal places than the agent sends, as the contract does', () => {
    expect(parseIlluminancePayload('12.500')).toBe(12.5)
    expect(parseIlluminancePayload('0.001')).toBe(0.001)
  })

  it('takes nothing else: no sign, exponent, comma, leading zero, bare point, space or other word', () => {
    for (const payload of ['', ' ', '-1', '-0', '+1', '1e3', '1E3', '12,5', '.5', '5.', '00', '012', '0x10', ' 5', '5 ', '5\n', '1 2', 'abc', 'NaN', 'Infinity', '-Infinity', 'toString', '__proto__', '٥']) {
      expect(parseIlluminancePayload(payload), JSON.stringify(payload)).toBeNull()
    }
  })

  it('takes no number too big to be a reading', () => {
    expect(parseIlluminancePayload('9'.repeat(400))).toBeNull()
  })
})

describe('illuminancePayloadReason', () => {
  it('names the topic and quotes at most 60 characters of the payload', () => {
    expect(illuminancePayloadReason('abc')).toBe('pi/illuminance: must be a number of lux such as 12.5 (got "abc")')
    expect(illuminancePayloadReason('a\nb')).toBe('pi/illuminance: must be a number of lux such as 12.5 (got "a\\nb")')
    expect(illuminancePayloadReason('x'.repeat(61))).toBe(`pi/illuminance: must be a number of lux such as 12.5 (got "${'x'.repeat(60)}…")`)
  })
})

describe('parseCommandPayload', () => {
  it('turns view/set into a view, and next into the next view', () => {
    expect(command('view/set', 'agenda')).toEqual({ type: 'set_view', view: 'agenda' })
    expect(command('view/set', 'night')).toEqual({ type: 'set_view', view: 'night' })
    expect(command('view/set', 'week_photo')).toEqual({ type: 'set_view', view: 'week_photo' })
    expect(command('view/set', 'next')).toEqual({ type: 'next_view' })
  })

  it('turns month/set into a month, or current, prev and next', () => {
    expect(command('month/set', '2026-12')).toEqual({ type: 'set_month', month: '2026-12' })
    for (const month of ['current', 'prev', 'next']) {
      expect(command('month/set', month)).toEqual({ type: 'set_month', month })
    }
  })

  it('turns week/set into a date, or current, prev and next', () => {
    expect(command('week/set', '2026-12-09')).toEqual({ type: 'set_week', week: '2026-12-09' })
    for (const week of ['current', 'prev', 'next']) {
      expect(command('week/set', week)).toEqual({ type: 'set_week', week })
    }
  })

  it('rejects a week/set payload that is not a real date, naming the topic', () => {
    for (const payload of ['2026-02-31', '2026-12', 'last', '']) {
      const parsed = parseCommandPayload('week/set', payload)

      expect(parsed.ok, payload).toBe(false)
      if (!parsed.ok) expect(parsed.reason).toContain('week/set')
    }
  })

  it('turns screen/set and photo_source/set into commands', () => {
    expect(command('screen/set', 'off')).toEqual({ type: 'set_screen', screen: 'off' })
    expect(command('photo_source/set', 'google')).toEqual({ type: 'set_photo_source', photo_source: 'google' })
  })

  it('reads brightness as a whole number from 0 to 100, with a trailing .0 allowed', () => {
    expect(command('brightness/set', '0')).toEqual({ type: 'set_brightness', brightness: 0 })
    expect(command('brightness/set', '80')).toEqual({ type: 'set_brightness', brightness: 80 })
    expect(command('brightness/set', '100')).toEqual({ type: 'set_brightness', brightness: 100 })
    expect(command('brightness/set', '50.0')).toEqual({ type: 'set_brightness', brightness: 50 })
    expect(command('brightness/set', '50.00')).toEqual({ type: 'set_brightness', brightness: 50 })
  })

  it('rejects brightness that is not a whole number in range', () => {
    for (const payload of ['50.5', 'abc', '101', '-1', '', ' ', '1e2', '050', '80%', '5 0', '0x10', '+5', '.0', '100.5']) {
      expect(parseCommandPayload('brightness/set', payload), JSON.stringify(payload)).toMatchObject({ ok: false })
    }
  })

  it('does not clamp brightness, and says what the range is', () => {
    expect(reason('brightness/set', '101')).toContain('must be from 0 to 100')
    expect(reason('brightness/set', '50.5')).toContain('must be a whole number from 0 to 100')
  })

  it('reads ON and OFF, in upper case, for both automatic policies', () => {
    expect(command('auto_presence/set', 'ON')).toEqual({ type: 'set_auto_presence', auto_presence: true })
    expect(command('auto_presence/set', 'OFF')).toEqual({ type: 'set_auto_presence', auto_presence: false })
    expect(command('auto_brightness/set', 'ON')).toEqual({ type: 'set_auto_brightness', auto_brightness: true })
    expect(command('auto_brightness/set', 'OFF')).toEqual({ type: 'set_auto_brightness', auto_brightness: false })
  })

  it('rejects the policies in any other spelling', () => {
    for (const suffix of ['auto_presence/set', 'auto_brightness/set'] as const) {
      for (const payload of ['on', 'Off', 'true', '1', '', 'ON ']) {
        expect(reason(suffix, payload), `${suffix} ${JSON.stringify(payload)}`).toContain('must be ON or OFF')
      }
    }
  })

  it('turns an overlay object into set_overlay', () => {
    expect(command('overlay/set', '{"text":"Bins out tonight","icon":"trash","ttl":3600}')).toEqual({
      type: 'set_overlay',
      overlay: { text: 'Bins out tonight', icon: 'trash', ttl: 3600 },
    })
    expect(command('overlay/set', '{"text":"Back at 6"}')).toEqual({ type: 'set_overlay', overlay: { text: 'Back at 6' } })
  })

  it('clears the overlay for an empty payload, or one of only whitespace', () => {
    for (const payload of ['', ' ', '\n', ' \t\r\n']) {
      expect(command('overlay/set', payload)).toEqual({ type: 'set_overlay', overlay: null })
    }
  })

  it('rejects an overlay that is not a valid object for the command', () => {
    for (const payload of [
      'not json',
      '{',
      '{}',
      'null',
      '[]',
      '"Hi"',
      '42',
      '{"text":""}',
      '{"text":"   "}',
      '{"text":7}',
      `{"text":"${'x'.repeat(201)}"}`,
      '{"text":"Hi","colour":"red"}',
      '{"text":"Hi","ttl":0}',
      '{"text":"Hi","ttl":604801}',
      '{"text":"Hi","ttl":1.5}',
      '{"text":"Hi","ttl":"60"}',
      '{"text":"Hi","icon":""}',
    ]) {
      expect(parseCommandPayload('overlay/set', payload), payload).toMatchObject({ ok: false })
    }
  })

  it('names the field that is wrong in an overlay', () => {
    expect(reason('overlay/set', '{"text":"Hi","ttl":0}')).toContain('ttl must be at least 1 second')
    expect(reason('overlay/set', '{"text":""}')).toContain('text must not be empty')
    expect(reason('overlay/set', '{"text":"Hi","colour":"red"}')).toContain('Unrecognized key')
  })

  it('takes any payload for photo/next and refresh', () => {
    for (const payload of ['', '1', 'now', '{"a":1}']) {
      expect(command('photo/next', payload)).toEqual({ type: 'photo_next' })
      expect(command('refresh', payload)).toEqual({ type: 'refresh' })
    }
  })

  it('takes any payload for show_wall', () => {
    for (const payload of ['', '1', 'now', '{"a":1}']) expect(command('show_wall', payload)).toEqual({ type: 'show_wall' })
  })

  it('rejects a word that is not in the set, whatever its case or spacing', () => {
    for (const [suffix, payload] of [
      ['view/set', 'Month'],
      ['view/set', 'month '],
      ['view/set', 'next_view'],
      ['view/set', ''],
      ['month/set', '2026-13'],
      ['month/set', '2026-1'],
      ['month/set', 'Current'],
      ['month/set', ''],
      ['screen/set', 'ON'],
      ['screen/set', 'true'],
      ['photo_source/set', 'Immich'],
      ['photo_source/set', 'dropbox'],
    ] as const) {
      expect(parseCommandPayload(suffix, payload), `${suffix} ${JSON.stringify(payload)}`).toMatchObject({ ok: false })
    }
  })

  describe('the reason', () => {
    it('names the topic and what was wrong', () => {
      expect(reason('view/set', 'calendar')).toMatch(/^view\/set: Invalid option.* \(got "calendar"\)$/)
      expect(reason('month/set', '2026-13')).toBe('month/set: must be a month like 2026-10 (got "2026-13")')
      expect(reason('overlay/set', 'not json')).toBe('overlay/set: must be JSON like {"text":"Bins out tonight"}, or empty to clear (got "not json")')
    })

    it('quotes at most 60 characters of the payload', () => {
      const payload = 'a'.repeat(500)
      const message = reason('view/set', payload)

      expect(message).toContain(`"${'a'.repeat(60)}…"`)
      expect(message).not.toContain('a'.repeat(61))
    })

    it('keeps a long overlay out of the log', () => {
      const payload = `{"text":"Hi","${'k'.repeat(500)}":1}`
      const message = reason('overlay/set', payload)

      expect(message.length).toBeLessThanOrEqual(250)
      expect(message).not.toContain('k'.repeat(100))
    })

    it('stays on one line, whatever the payload holds', () => {
      const message = reason('view/set', 'line one\nline two\r\u001b[31mred')

      expect(message).not.toContain('\n')
      expect(message).not.toContain('\r')
      expect(message).not.toContain('\u001b')
    })
  })
})

describe('statePayloads', () => {
  const NOW = new Date('2026-10-28T12:00:00Z')

  it('gives every state topic its payload', () => {
    expect(statePayloads(state({ view: 'agenda', screen: 'off', photo_source: 'local', brightness: 80, auto_presence: false }), NOW, 'Europe/London', 'monday')).toEqual({
      'view/state': 'agenda',
      'month/state': '2026-10',
      'week/state': '2026-10-26',
      'screen/state': 'off',
      'photo_source/state': 'local',
      'brightness/state': '80',
      'auto_presence/state': 'OFF',
      'auto_brightness/state': 'ON',
      'overlay/state': '',
    })
  })

  it('writes brightness as a plain integer, at both ends', () => {
    expect(statePayloads(state({ brightness: 0 }), NOW, 'Europe/London', 'monday')['brightness/state']).toBe('0')
    expect(statePayloads(state({ brightness: 100 }), NOW, 'Europe/London', 'monday')['brightness/state']).toBe('100')
  })

  it('writes both policies as ON or OFF', () => {
    const on = statePayloads(state(), NOW, 'Europe/London', 'monday')
    const off = statePayloads(state({ auto_presence: false, auto_brightness: false }), NOW, 'Europe/London', 'monday')

    expect([on['auto_presence/state'], on['auto_brightness/state']]).toEqual(['ON', 'ON'])
    expect([off['auto_presence/state'], off['auto_brightness/state']]).toEqual(['OFF', 'OFF'])
  })

  it('shows the overlay\'s text, and nothing when there is no overlay', () => {
    const overlay = { text: 'Bins out tonight', icon: null, until: null }

    expect(statePayloads(state({ overlay }), NOW, 'Europe/London', 'monday')['overlay/state']).toBe('Bins out tonight')
    expect(statePayloads(state({ overlay: null }), NOW, 'Europe/London', 'monday')['overlay/state']).toBe('')
  })

  it('shows only the text of an overlay that has an icon and a time to go', () => {
    const overlay = { text: 'Back at 6', icon: 'clock', until: '2026-10-28T13:00:00.000Z' }

    expect(statePayloads(state({ overlay }), NOW, 'Europe/London', 'monday')['overlay/state']).toBe('Back at 6')
  })

  it('shows the pinned month while one is pinned', () => {
    const pinned = state({ month: '2026-12', month_set_at: NOW.toISOString() })

    expect(statePayloads(pinned, NOW, 'Europe/London', 'monday')['month/state']).toBe('2026-12')
  })

  it('shows the pinned week while one is pinned', () => {
    const pinned = state({ view: 'week', week: '2026-12-07', week_set_at: NOW.toISOString() })

    expect(statePayloads(pinned, NOW, 'Europe/London', 'monday')['week/state']).toBe('2026-12-07')
  })

  it('shows the first day of the current week, by the display\'s week start, when nothing is pinned', () => {
    expect(statePayloads(state(), NOW, 'Europe/London', 'monday')['week/state']).toBe('2026-10-26')
    expect(statePayloads(state(), NOW, 'Europe/London', 'sunday')['week/state']).toBe('2026-10-25')
  })

  it('rolls over to the new week with the clock, in the display time zone', () => {
    // 23:30 on Sunday 1 November is already Monday in Auckland.
    const lateSunday = new Date('2026-11-01T23:30:00Z')

    expect(statePayloads(state(), lateSunday, 'Europe/London', 'monday')['week/state']).toBe('2026-10-26')
    expect(statePayloads(state(), lateSunday, 'Pacific/Auckland', 'monday')['week/state']).toBe('2026-11-02')
  })

  it('shows the current month in the display time zone when nothing is pinned', () => {
    // 23:30 on Halloween in London is already 1 November in Auckland, where the process runs.
    const lateOnThe31st = new Date('2026-10-31T23:30:00Z')

    expect(statePayloads(state(), lateOnThe31st, 'Europe/London', 'monday')['month/state']).toBe('2026-10')
    expect(statePayloads(state(), lateOnThe31st, 'Pacific/Auckland', 'monday')['month/state']).toBe('2026-11')
  })

  it('rolls over to the new month with the clock, without the state changing', () => {
    const before = new Date('2026-12-31T23:59:59Z')
    const after = new Date('2027-01-01T00:00:00Z')

    expect(statePayloads(state(), before, 'Europe/London', 'monday')['month/state']).toBe('2026-12')
    expect(statePayloads(state(), after, 'Europe/London', 'monday')['month/state']).toBe('2027-01')
  })
})

const LIBRARY = [
  { id: 'mornings', name: 'Morning agenda', entries: [{ days: ['mon' as const], from: '07:00', to: '09:00', action: { type: 'playlist' as const, steps: [{ view: 'month' as const, seconds: 60 }, { view: 'custom' as const, layout: 'kitchen', seconds: 60 }, { view: 'photo' as const, seconds: 60 }] } }, { days: ['mon' as const], from: '22:00', to: '06:00', action: { type: 'screen_off' as const, wake_on_presence: false } }], overrides: [
    { id: 'christmas', name: 'Christmas Day', dates: { type: 'yearly' as const, month: 12, day: 25 }, mode: 'replace_day' as const, entries: [{ from: '00:00', to: '00:00', action: { type: 'playlist' as const, steps: [{ view: 'agenda' as const, seconds: 60 }, { view: 'week' as const, seconds: 60 }] } }] },
  ] },
  { id: 'nights', name: 'Nights', entries: [], overrides: [] },
]
const KITCHEN = [{ id: 'kitchen', name: 'Kitchen board', components: ['week' as const] }]

function running(overrides: Partial<NonNullable<DisplayState['schedule']>> = {}): DisplayState {
  return state({ schedule: { id: 'mornings', override: null, entry: 0, window_start: '2026-10-26T07:00:00.000Z', entry_ends_at: '2026-10-26T09:00:00.000Z', kind: 'playlist', step: 0, photo_feed: null, scene: null, wake_on_presence: false, anchor: null, paused_until: null, paused_by: null, screen_off: false, ...overrides } })
}

describe('the schedule topics', () => {
  it('are under the display, and none is a fixed command topic', () => {
    expect(topicFor('hallway', SCHEDULE_SET_TOPIC)).toBe('wallcal/hallway/schedule/set')
    expect(topicFor('hallway', SCHEDULE_STATE_TOPIC)).toBe('wallcal/hallway/schedule/state')
    expect(topicFor('hallway', SCHEDULE_PAUSED_SET_TOPIC)).toBe('wallcal/hallway/schedule/paused/set')
    expect(topicFor('hallway', SCHEDULE_PAUSED_STATE_TOPIC)).toBe('wallcal/hallway/schedule/paused/state')
    expect(topicFor('hallway', SCHEDULE_NEXT_TOPIC)).toBe('wallcal/hallway/schedule/next/set')
    expect(topicFor('hallway', SCHEDULE_STEP_TOPIC)).toBe('wallcal/hallway/schedule/step/state')
    expect(topicFor('hallway', PI_SCREEN_SCHEDULE_TOPIC)).toBe('wallcal/hallway/pi/screen/schedule')
    for (const topic of [SCHEDULE_SET_TOPIC, SCHEDULE_PAUSED_SET_TOPIC, SCHEDULE_NEXT_TOPIC]) expect(parseCommandTopic(`wallcal/hallway/${topic}`)).toBeNull()
    expect(STATE_TOPICS).not.toContain(SCHEDULE_STATE_TOPIC)
  })
})

describe('parseSchedulePayload', () => {
  it('takes a schedule\'s exact name, as the select in Home Assistant sends it', () => {
    expect(parseSchedulePayload('Morning agenda', LIBRARY)).toEqual({ ok: true, command: { type: 'set_schedule', schedule: 'mornings' } })
  })

  it('takes a schedule\'s id, and a name before an id', () => {
    expect(parseSchedulePayload('nights', LIBRARY)).toEqual({ ok: true, command: { type: 'set_schedule', schedule: 'nights' } })
    const clash = [{ id: 'a', name: 'b' }, { id: 'b', name: 'c' }]
    expect(parseSchedulePayload('b', clash)).toEqual({ ok: true, command: { type: 'set_schedule', schedule: 'a' } })
  })

  it('takes None, and nothing, as no schedule', () => {
    for (const payload of ['None', '', '  ']) expect(parseSchedulePayload(payload, LIBRARY), JSON.stringify(payload)).toEqual({ ok: true, command: { type: 'set_schedule', schedule: null } })
  })

  it.each(['morning agenda', 'Morning agenda ', 'none', 'gone', 'mornings,nights'])('rejects %j, which names no schedule', (payload) => {
    expect(parseSchedulePayload(payload, LIBRARY)).toMatchObject({ ok: false })
  })

  it('rejects everything when the library is empty, except None', () => {
    expect(parseSchedulePayload('Morning agenda', [])).toMatchObject({ ok: false })
    expect(parseSchedulePayload('None', [])).toMatchObject({ ok: true })
  })

  it('has a reason that names the topic and quotes the payload, cut at 60 characters, on one line', () => {
    const short = parseSchedulePayload('gone', LIBRARY)
    const long = parseSchedulePayload(`${'x'.repeat(80)}\n\u001b[31m`, LIBRARY)

    expect(short).toEqual({ ok: false, reason: 'schedule/set: must be the id or exact name of a schedule, or None (got "gone")' })
    if (long.ok) throw new Error('accepted')
    expect(long.reason).toContain(`(got "${'x'.repeat(60)}…")`)
    expect(long.reason).not.toContain('\n')
  })
})

describe('parseSchedulePausedPayload', () => {
  it('turns ON into pausing until the next entry, and OFF into resuming', () => {
    expect(parseSchedulePausedPayload('ON')).toEqual({ ok: true, command: { type: 'pause_schedule', minutes: null } })
    expect(parseSchedulePausedPayload('OFF')).toEqual({ ok: true, command: { type: 'resume_schedule' } })
  })

  it.each(['on', 'off', 'On', 'true', '1', '', ' ON', 'ON\n', 'toggle'])('rejects %j', (payload) => {
    expect(parseSchedulePausedPayload(payload)).toMatchObject({ ok: false })
  })

  it('has a reason that names the topic and quotes the payload', () => {
    expect(parseSchedulePausedPayload('yes')).toEqual({ ok: false, reason: 'schedule/paused/set: must be ON or OFF (got "yes")' })
  })
})

describe('scheduleStatePayload', () => {
  it('is the name of the schedule the display runs', () => {
    expect(scheduleStatePayload('mornings', LIBRARY)).toBe('Morning agenda')
  })

  it('is empty with no schedule, or one that is not in the library', () => {
    expect(scheduleStatePayload(null, LIBRARY)).toBe('')
    expect(scheduleStatePayload('gone', LIBRARY)).toBe('')
    expect(scheduleStatePayload('mornings', [])).toBe('')
  })
})

describe('schedulePausedPayload', () => {
  it('is ON while paused by hand or by the night view, and OFF otherwise', () => {
    expect(schedulePausedPayload(running({ paused_by: 'manual' }))).toBe('ON')
    expect(schedulePausedPayload(running({ paused_by: 'night' }))).toBe('ON')
    expect(schedulePausedPayload(running())).toBe('OFF')
  })

  it('is OFF with no schedule', () => {
    expect(schedulePausedPayload(state())).toBe('OFF')
  })
})

describe('scheduleStepPayload', () => {
  it('is the view of the step in force', () => {
    expect(scheduleStepPayload(running({ step: 0 }), LIBRARY, KITCHEN)).toBe('month')
    expect(scheduleStepPayload(running({ step: 2 }), LIBRARY, KITCHEN)).toBe('photo')
  })

  it('is the layout\'s name for a custom step, and custom when the layout has gone', () => {
    expect(scheduleStepPayload(running({ step: 1 }), LIBRARY, KITCHEN)).toBe('Kitchen board')
    expect(scheduleStepPayload(running({ step: 1 }), LIBRARY, [])).toBe('custom')
  })

  it('is Screen off in a screen-off entry', () => {
    expect(scheduleStepPayload(running({ entry: 1, kind: 'screen_off', step: null }), LIBRARY, KITCHEN)).toBe('Screen off')
  })

  it('is Paused while paused, whatever the entry is', () => {
    expect(scheduleStepPayload(running({ paused_by: 'manual' }), LIBRARY, KITCHEN)).toBe('Paused')
    expect(scheduleStepPayload(running({ paused_by: 'night', entry: 1, kind: 'screen_off', step: null }), LIBRARY, KITCHEN)).toBe('Paused')
  })

  it('is empty in a gap, with no schedule, and when the step or schedule can\'t be found', () => {
    expect(scheduleStepPayload(running({ entry: null, kind: null, step: null, window_start: null }), LIBRARY, KITCHEN)).toBe('')
    expect(scheduleStepPayload(state(), LIBRARY, KITCHEN)).toBe('')
    expect(scheduleStepPayload(running({ step: 9 }), LIBRARY, KITCHEN)).toBe('')
    expect(scheduleStepPayload(running({ entry: 7 }), LIBRARY, KITCHEN)).toBe('')
    expect(scheduleStepPayload(running(), [], KITCHEN)).toBe('')
  })
})

describe('scheduleStepPayload with a scene step', () => {
  const library = [{ id: 'party', name: 'Party', entries: [{ days: ['mon' as const], from: '07:00', to: '09:00', action: { type: 'playlist' as const, steps: [{ view: 'scene' as const, scene: 'birthday', seconds: 60 }] } }], overrides: [] }]
  const on = (scenes: { id: string, name: string }[]) => scheduleStepPayload(running({ id: 'party', step: 0 }), library, [], scenes)

  it('is the name of the scene', () => {
    expect(on([{ id: 'birthday', name: 'Birthday' }])).toBe('Birthday')
  })

  it('is Scene when the scene has gone', () => {
    expect(on([])).toBe('Scene')
  })
})

describe('scheduleStepPayload with an override', () => {
  it('reads the step from the override\'s entries when the run is an override\'s', () => {
    expect(scheduleStepPayload(running({ override: 'christmas', entry: 0, step: 1 }), LIBRARY, KITCHEN)).toBe('week')
    expect(scheduleStepPayload(running({ override: 'gone', entry: 0, step: 0 }), LIBRARY, KITCHEN)).toBe('')
  })
})

describe('scheduleOverridePayload', () => {
  it('is the name of the override in charge', () => {
    expect(topicFor('hallway', SCHEDULE_OVERRIDE_TOPIC)).toBe('wallcal/hallway/schedule/override/state')
    expect(scheduleOverridePayload(running({ override: 'christmas', entry: 0 }), LIBRARY)).toBe('Christmas Day')
  })

  it('is empty for the week\'s entries, with no schedule, and when the override or schedule can\'t be found', () => {
    expect(scheduleOverridePayload(running(), LIBRARY)).toBe('')
    expect(scheduleOverridePayload(state(), LIBRARY)).toBe('')
    expect(scheduleOverridePayload(running({ override: 'gone' }), LIBRARY)).toBe('')
    expect(scheduleOverridePayload(running({ override: 'christmas' }), [])).toBe('')
  })
})

describe('piScreenSchedulePayload', () => {
  it('is the windows as ISO instants with the time it was made', () => {
    const windows = [{ start: new Date('2026-10-28T21:00:00Z'), end: new Date('2026-10-29T05:30:00Z'), wake_on_presence: true }]

    expect(JSON.parse(piScreenSchedulePayload(windows, new Date('2026-10-28T12:00:00Z')))).toEqual({
      windows: [{ start: '2026-10-28T21:00:00.000Z', end: '2026-10-29T05:30:00.000Z', wake_on_presence: true }],
      generated_at: '2026-10-28T12:00:00.000Z',
    })
  })

  it('has an empty list of windows for none', () => {
    expect(JSON.parse(piScreenSchedulePayload([], new Date('2026-10-28T12:00:00Z')))).toEqual({ windows: [], generated_at: '2026-10-28T12:00:00.000Z' })
  })
})

describe('the monitor\'s input', () => {
  it('reads wall and other from pi/screen/input, exactly, and nothing else', () => {
    expect(parseScreenInputPayload('wall')).toBe('wall')
    expect(parseScreenInputPayload('other')).toBe('other')
    for (const payload of ['', 'WALL', 'Wall', 'wall ', ' other', 'unknown', 'hdmi2', 'ON']) expect(parseScreenInputPayload(payload), JSON.stringify(payload)).toBeNull()
  })

  it('words the warning for a payload that is not an input, quoting at most 60 characters of it', () => {
    expect(screenInputPayloadReason('hdmi2')).toBe(`${PI_SCREEN_INPUT_TOPIC}: must be wall or other (got "hdmi2")`)
    expect(screenInputPayloadReason('x'.repeat(100))).toBe(`${PI_SCREEN_INPUT_TOPIC}: must be wall or other (got "${'x'.repeat(60)}…")`)
  })

  it('publishes wall, other or unknown on monitor_input/state', () => {
    expect(MONITOR_INPUT_TOPIC).toBe('monitor_input/state')
    expect(monitorInputPayload({ monitor_input: 'wall' })).toBe('wall')
    expect(monitorInputPayload({ monitor_input: 'other' })).toBe('other')
    expect(monitorInputPayload({ monitor_input: null })).toBe('unknown')
  })

  it('does not count monitor_input/state among the state topics, as it has no command of its own', () => {
    expect(STATE_TOPICS).not.toContain(MONITOR_INPUT_TOPIC)
    expect(Object.keys(statePayloads(defaultDisplayState(), new Date('2026-10-28T12:00:00Z'), 'Europe/London', 'monday'))).not.toContain(MONITOR_INPUT_TOPIC)
  })
})

describe('the shared photo topics', () => {
  const ID = 'a'.repeat(64)

  it('puts the set topic and the retained state topic under the display', () => {
    expect(topicFor('hallway', SHARED_SET_TOPIC)).toBe('wallcal/hallway/shared/set')
    expect(topicFor('hallway', SHARED_STATE_TOPIC)).toBe('wallcal/hallway/shared/state')
  })

  it('turns OFF into end_shared, and only exactly OFF', () => {
    expect(parseSharedPayload('OFF')).toEqual({ ok: true, command: { type: 'end_shared' } })
    for (const payload of ['off', 'ON', ' OFF', '']) expect(parseSharedPayload(payload).ok, JSON.stringify(payload)).toBe(false)
  })

  it('turns a bare array of ids into show_shared, with the defaults of the command', () => {
    expect(parseSharedPayload(JSON.stringify([ID]))).toEqual({ ok: true, command: { type: 'show_shared', photos: [ID], wake: true } })
  })

  it('turns an object into show_shared with its minutes (a number or null) and wake', () => {
    expect(parseSharedPayload(JSON.stringify({ photos: [ID], minutes: 15 }))).toEqual({ ok: true, command: { type: 'show_shared', photos: [ID], minutes: 15, wake: true } })
    expect(parseSharedPayload(JSON.stringify({ photos: [ID], minutes: null, wake: false }))).toEqual({ ok: true, command: { type: 'show_shared', photos: [ID], minutes: null, wake: false } })
  })

  it('refuses what the command refuses, naming the field and quoting the payload', () => {
    const reasonFor = (payload: string): string => {
      const parsed = parseSharedPayload(payload)
      if (parsed.ok) throw new Error(`accepted ${payload}`)
      return parsed.reason
    }

    expect(reasonFor('[]')).toMatch(/^shared\/set: photos /)
    expect(reasonFor(JSON.stringify({ photos: ['nope'] }))).toMatch(/^shared\/set: photos\.0 /)
    expect(reasonFor(JSON.stringify({ photos: [ID], minutes: 0 }))).toMatch(/^shared\/set: minutes /)
    expect(reasonFor(JSON.stringify({ photos: [ID], minutes: 1441 }))).toMatch(/^shared\/set: minutes /)
    expect(reasonFor(JSON.stringify({ photos: [ID], extra: 1 }))).toMatch(/^shared\/set: /)
    expect(reasonFor(JSON.stringify({ photos: Array.from({ length: 21 }, () => ID) }))).toMatch(/^shared\/set: photos /)
  })

  it('does not take a type from the payload, and refuses what is not an object or array', () => {
    expect(parseSharedPayload(JSON.stringify({ type: 'end_shared', photos: [ID] }))).toMatchObject({ ok: true, command: { type: 'show_shared' } })
    for (const payload of ['not json', 'null', '3', '"text"']) expect(parseSharedPayload(payload).ok, payload).toBe(false)
  })

  it('says ON while a share holds the wall, and OFF otherwise', () => {
    const share = { photos: [ID], index: 0, until: null, restore_view: null, restore_screen: false }

    expect(sharedStatePayload(state({ shared: share }))).toBe('ON')
    expect(sharedStatePayload(state({ shared: null }))).toBe('OFF')
  })
})
