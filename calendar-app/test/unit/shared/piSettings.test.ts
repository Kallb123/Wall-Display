import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import { parsePiSettingsResult, parsePiSettingsState, piSettingsChangeSchema, readPiCameraLight, writePiCameraLight } from '../../../shared/piSettings'
import type { PiSettingsState } from '../../../shared/piSettings'
import { piCameraLightChange, piCameraLightDraft, piCameraLightReset, piFieldProblem, piFieldsChanges, piFieldsDraft, piAgentGroups, piGroupRemotePaths, piPresenceGroups, piRemoteCount, piResultOutcome, piScaleProblem, piSourceLabel } from '../../../app/utils/piSettings'

const contract = JSON.parse(readFileSync(fileURLToPath(new URL('../../../../contracts/mqtt.json', import.meta.url)), 'utf8')) as { topics: Record<string, { examples: string[], invalid_examples: string[] }> }

function state(light: unknown, source: 'default' | 'file' | 'remote' = 'file'): PiSettingsState {
  return {
    schema: 1,
    revision: 5,
    agent_version: '0.9.0',
    editable: true,
    available: { sensors: { button: false, presence: true, light: false }, inputs: [{ id: 'radar', type: 'ld2420_uart' }, { id: 'cam', type: 'camera' }] },
    values: { 'presence.inputs.cam.light': light, 'fallback.enabled': true },
    source: { 'presence.inputs.cam.light': source, 'fallback.enabled': 'remote' },
  }
}

describe('reading the agent\'s settings messages', () => {
  it('reads every example in the contract, and none of the invalid ones', () => {
    for (const [topic, parse] of [['pi/settings/state', parsePiSettingsState], ['pi/settings/result', parsePiSettingsResult]] as const) {
      for (const example of contract.topics[topic]!.examples) expect(parse(example), example).not.toBeNull()
      for (const example of contract.topics[topic]!.invalid_examples) expect(parse(example), example).toBeNull()
    }
  })

  it('wants something to change, and no more than 100 settings', () => {
    expect(piSettingsChangeSchema.safeParse({ base_revision: 1 }).success).toBe(false)
    expect(piSettingsChangeSchema.safeParse({ base_revision: 1, reset: ['light.report_seconds'] }).success).toBe(true)
    const many = Object.fromEntries(Array.from({ length: 101 }, (_, index) => [`x.${index}`, 1]))
    expect(piSettingsChangeSchema.safeParse({ base_revision: 1, changes: many }).success).toBe(false)
  })
})

describe('a camera\'s light', () => {
  it('reads false, true and an object, and writes only what was given', () => {
    expect(readPiCameraLight(false)).toEqual({ on: false })
    expect(readPiCameraLight(true)).toEqual({ on: true, scale: null, gain_unity: null })
    expect(readPiCameraLight({ scale: 1.3, gain_unity: null })).toEqual({ on: true, scale: 1.3, gain_unity: null })
    expect(writePiCameraLight({ on: false })).toBe(false)
    expect(writePiCameraLight({ on: true, scale: null, gain_unity: null })).toBe(true)
    expect(writePiCameraLight({ on: true, scale: 1.3, gain_unity: 32 })).toEqual({ scale: 1.3, gain_unity: 32 })
  })

  it('starts the form from what the agent runs with', () => {
    expect(piCameraLightDraft(state(false))).toEqual({ on: false, scale: '' })
    expect(piCameraLightDraft(state({ scale: 1.3, gain_unity: null }))).toEqual({ on: true, scale: '1.3' })
    expect(piCameraLightDraft({ ...state(false), available: { ...state(false).available, inputs: [] } })).toBeNull()
  })

  it('sends a change only when the form differs, keeping the camera\'s gain_unity', () => {
    const now = state({ scale: 1, gain_unity: 32 })
    expect(piCameraLightChange(now, { on: true, scale: '' })).toBeNull()
    expect(piCameraLightChange(now, { on: true, scale: '1' })).toBeNull()
    expect(piCameraLightChange(now, { on: true, scale: '1.3' })).toEqual({ base_revision: 5, changes: { 'presence.inputs.cam.light': { scale: 1.3, gain_unity: 32 } }, reset: [] })
    expect(piCameraLightChange(now, { on: false, scale: '1.3' })).toEqual({ base_revision: 5, changes: { 'presence.inputs.cam.light': false }, reset: [] })
    expect(piCameraLightChange(state(false), { on: true, scale: '' })).toEqual({ base_revision: 5, changes: { 'presence.inputs.cam.light': true }, reset: [] })
    expect(piCameraLightChange(state(false), { on: true, scale: 'abc' })).toBeNull()
  })

  it('checks the scale, and puts the light back to the file\'s', () => {
    expect(piScaleProblem({ on: true, scale: '0' })).toBe('A number above 0, such as 1.3')
    expect(piScaleProblem({ on: true, scale: ' ' })).toBeNull()
    expect(piScaleProblem({ on: false, scale: 'abc' })).toBeNull()
    expect(piCameraLightReset(state(true, 'remote'))).toEqual({ base_revision: 5, changes: {}, reset: ['presence.inputs.cam.light'] })
  })
})

describe('what the Pi section says', () => {
  it('names where a setting comes from, and counts the ones changed here', () => {
    expect(piSourceLabel('remote')).toBe('Changed here')
    expect(piSourceLabel('file')).toBe('From the Pi\'s config file')
    expect(piSourceLabel(undefined)).toBe('The agent\'s default')
    expect(piRemoteCount(state(true, 'remote'))).toBe(2)
  })

  it('says how the agent answered', () => {
    expect(piResultOutcome({ request_id: 'a', ok: true, revision: 6, applied: 'reloading', errors: [] })).toMatchObject({ tone: 'note', text: 'Saved. The agent is restarting to use it, which takes a few seconds.' })
    expect(piResultOutcome({ request_id: 'a', ok: true, revision: 6, applied: 'unchanged', errors: [] }).text).toBe('Saved. The agent already runs with that.')
    expect(piResultOutcome({ request_id: 'a', ok: false, revision: 5, applied: null, errors: [{ path: 'presence.inputs.cam.light', message: 'scale: must be a number' }, { path: null, message: 'stale' }] }))
      .toEqual({ tone: 'error', text: 'The Pi agent didn\'t take that', problems: ['presence.inputs.cam.light: scale: must be a number', 'stale'] })
  })
})

describe('the presence fields', () => {
  const VALUES = { 'presence.hold_ms': 500, 'presence.distance_report_m': 0.1, 'presence.fusion.mode': 'any', 'presence.fusion.hold_ms': 0, 'presence.fusion.confirm_window_s': 5, 'presence.fusion.unconfirmable': 'trust_trigger', 'presence.fusion.veto_after_s': null, 'presence.fusion.on_score': 1, 'presence.fusion.off_score': 0.4, 'presence.inputs.radar.hold_ms': 500, 'presence.inputs.radar.roles': null, 'presence.inputs.radar.weight': null, 'presence.inputs.radar.decay_s': 5, 'presence.inputs.radar.min_m': 0, 'presence.inputs.radar.max_m': 11.2, 'presence.inputs.radar.thresholds': null, 'presence.inputs.radar.trust_within_m': null, 'presence.inputs.door.hold_ms': 500, 'presence.inputs.door.roles': ['trigger', 'hold'], 'presence.inputs.door.weight': null, 'presence.inputs.door.decay_s': 5, 'presence.inputs.z.hold_ms': 500, 'presence.inputs.z.roles': null, 'presence.inputs.z.weight': null, 'presence.inputs.z.decay_s': 5, 'presence.inputs.z.stale_after_s': null }
  const several: PiSettingsState = {
    ...state(false),
    available: { sensors: { button: false, presence: true, light: false }, inputs: [{ id: 'radar', type: 'ld2420_uart' }, { id: 'door', type: 'gpio' }, { id: 'z', type: 'mqtt' }] },
    values: VALUES,
    source: { 'presence.hold_ms': 'remote', 'presence.fusion.mode': 'file', 'presence.inputs.door.roles': 'remote' },
  }
  const paths = (mode: string) => piPresenceGroups(several, { 'presence.fusion.mode': mode }).map(group => [group.title, group.fields.map(field => field.path.replace(/^presence\./, ''))])

  it('shows the fields that go with the combining mode, and never the thresholds', () => {
    expect(paths('any')).toEqual([
      ['Presence', ['hold_ms', 'distance_report_m']],
      ['Combining the sensors', ['fusion.mode', 'fusion.hold_ms']],
      ['radar · LD2420 radar', ['inputs.radar.hold_ms', 'inputs.radar.min_m', 'inputs.radar.max_m', 'inputs.radar.roles']],
      ['door · GPIO sensor', ['inputs.door.hold_ms', 'inputs.door.roles']],
      ['z · MQTT sensor', ['inputs.z.hold_ms', 'inputs.z.stale_after_s', 'inputs.z.roles']],
    ])
    expect(paths('confirm')[1]).toEqual(['Combining the sensors', ['fusion.mode', 'fusion.hold_ms', 'fusion.confirm_window_s', 'fusion.unconfirmable', 'fusion.veto_after_s']])
    expect(paths('confirm')[2]![1]).toContain('inputs.radar.trust_within_m')
    expect(paths('score')[3]).toEqual(['door · GPIO sensor', ['inputs.door.hold_ms', 'inputs.door.roles', 'inputs.door.weight', 'inputs.door.decay_s']])
  })

  it('shows only the hold for a single input that is not a radar, and nothing without presence', () => {
    const one: PiSettingsState = { ...several, available: { ...several.available, inputs: [{ id: 'door', type: 'gpio' }] }, values: { 'presence.hold_ms': 500, 'presence.inputs.door.hold_ms': 500 } }
    expect(piPresenceGroups(one, {}).map(group => group.fields.map(field => field.path))).toEqual([['presence.hold_ms'], ['presence.inputs.door.hold_ms']])
    expect(piPresenceGroups({ ...several, available: { ...several.available, inputs: [] }, values: {} }, {})).toEqual([])
  })

  it('sends only what changed, an empty number as null and no roles as the default', () => {
    const draft = piFieldsDraft(several)
    expect(draft['presence.hold_ms']).toBe('500')
    expect(draft['presence.fusion.veto_after_s']).toBe('')
    expect(draft['presence.inputs.door.roles']).toEqual(['trigger', 'hold'])
    expect(piFieldsChanges(several, draft)).toEqual({})

    expect(piFieldsChanges(several, { ...draft, 'presence.hold_ms': '750', 'presence.inputs.radar.hold_ms': '', 'presence.inputs.door.roles': null, 'presence.inputs.radar.roles': ['hold', 'trigger'] }))
      .toEqual({ 'presence.hold_ms': 750, 'presence.inputs.radar.hold_ms': null, 'presence.inputs.door.roles': null, 'presence.inputs.radar.roles': ['trigger', 'hold'] })
    expect(piFieldsChanges(several, { ...draft, 'presence.hold_ms': '-1' })).toBeNull()
  })

  it('checks numbers against their ranges', () => {
    const hold = { kind: 'number' as const, key: 'hold_ms', label: 'Hold', hint: '', integer: true, min: 0, max: 10_000 }
    expect(piFieldProblem(hold, '1.5')).toBe('A whole number')
    expect(piFieldProblem(hold, '10001')).toBe('At most 10000')
    expect(piFieldProblem(hold, 'x')).toBe('A number')
    expect(piFieldProblem({ ...hold, integer: false, min: undefined, above: 0 }, '0')).toBe('More than 0')
    expect(piFieldProblem(hold, '')).toBeNull()
  })

  it('finds a group\'s settings that were changed here', () => {
    const groups = piPresenceGroups(several, {})
    expect(piGroupRemotePaths(several, groups[0]!)).toEqual(['presence.hold_ms'])
    expect(piGroupRemotePaths(several, groups[3]!)).toEqual(['presence.inputs.door.roles'])
  })
})

describe('the camera fields', () => {
  const camera: PiSettingsState = {
    ...state(false),
    available: { sensors: { button: false, presence: true, light: false }, inputs: [{ id: 'cam', type: 'camera' }] },
    values: { 'presence.hold_ms': 500, 'presence.inputs.cam.hold_ms': 500, 'presence.inputs.cam.off_hours': { from: '23:00', to: '06:30' }, 'presence.inputs.cam.pause_when_ignored': true, 'presence.inputs.cam.dark_luma': 25, 'presence.inputs.cam.screen_settle_s': 15, 'presence.inputs.cam.motion.fps': 5, 'presence.inputs.cam.motion.min_frames': 2, 'presence.inputs.cam.person.enabled': true, 'presence.inputs.cam.person.max_per_minute': 30, 'presence.inputs.cam.light': false, 'presence.inputs.cam.motion.mask': [] },
    source: {},
  }

  it('lists the camera\'s settings under its input, but not its light or its mask', () => {
    const groups = piPresenceGroups(camera, {})
    expect(groups[1]!.fields.map(field => field.path.replace('presence.inputs.cam.', ''))).toEqual(['hold_ms', 'off_hours', 'pause_when_ignored', 'dark_luma', 'screen_settle_s', 'motion.fps', 'motion.min_frames', 'person.enabled', 'person.max_per_minute'])
  })

  it('reads and sends off hours and the person switch', () => {
    const draft = piFieldsDraft(camera)
    expect(draft['presence.inputs.cam.off_hours']).toEqual(['23:00', '06:30'])
    expect(draft['presence.inputs.cam.person.enabled']).toBe('true')
    expect(piFieldsChanges(camera, draft)).toEqual({})
    expect(piFieldsChanges(camera, { ...draft, 'presence.inputs.cam.off_hours': ['', ''], 'presence.inputs.cam.person.enabled': 'false' }))
      .toEqual({ 'presence.inputs.cam.off_hours': null, 'presence.inputs.cam.person.enabled': false })
    expect(piFieldsChanges(camera, { ...draft, 'presence.inputs.cam.off_hours': ['22:00', '07:00'] })).toEqual({ 'presence.inputs.cam.off_hours': { from: '22:00', to: '07:00' } })
  })

  it('sends the time to ignore movement after the screen switches, and refuses one out of range', () => {
    const draft = piFieldsDraft(camera)
    const path = 'presence.inputs.cam.screen_settle_s'
    expect(draft[path]).toBe('15')
    expect(piFieldsChanges(camera, { ...draft, [path]: '25' })).toEqual({ [path]: 25 })
    const field = piPresenceGroups(camera, {})[1]!.fields.find(candidate => candidate.path === path)!
    expect(piFieldProblem(field, '61')).not.toBeNull()
    expect(piFieldProblem(field, '0')).toBeNull()
  })

  it('wants both times of a window, and two different ones', () => {
    const window = { kind: 'window' as const, key: 'off_hours', label: '', hint: '' }
    expect(piFieldProblem(window, ['22:00', ''])).toBe('Both times, or neither')
    expect(piFieldProblem(window, ['22:00', '22:00'])).toBe('Two different times')
    expect(piFieldProblem(window, ['', ''])).toBeNull()
  })
})

describe('the agent\'s other settings', () => {
  const VALUES = { 'button.bounce_ms': 30, 'button.double_press_ms': 400, 'button.long_press_ms': 1000, 'light.sample_ms': 1000, 'light.change_percent': 10, 'light.change_lux': 0.5, 'light.report_seconds': 30, 'fallback.enabled': true, 'fallback.timeout_minutes': 5, 'fallback.off_after_minutes': 10, 'screen.poll_seconds': 60, 'screen.command_timeout_seconds': 10, 'diagnostics_interval_seconds': 60 }
  const agent = (sensors: { button: boolean, light: boolean }, light: unknown = false): PiSettingsState => ({
    ...state(light),
    available: { sensors: { ...sensors, presence: true }, inputs: [{ id: 'cam', type: 'camera' }] },
    values: { ...VALUES, 'presence.inputs.cam.light': light },
    source: {},
  })
  const titles = (groups: { title: string, fields: { path: string }[] }[]) => groups.map(group => [group.title, group.fields.map(field => field.path)])

  it('shows the button and the light sensor only when they are on', () => {
    expect(titles(piAgentGroups(agent({ button: false, light: false })))).toEqual([
      ['Without the app', ['fallback.enabled', 'fallback.timeout_minutes', 'fallback.off_after_minutes']],
      ['Screen and diagnostics', ['screen.poll_seconds', 'screen.command_timeout_seconds', 'diagnostics_interval_seconds']],
    ])
    expect(titles(piAgentGroups(agent({ button: true, light: true }))).slice(0, 2)).toEqual([
      ['Button', ['button.bounce_ms', 'button.double_press_ms', 'button.long_press_ms']],
      ['Light', ['light.sample_ms', 'light.change_percent', 'light.change_lux', 'light.report_seconds']],
    ])
  })

  it('shows the light\'s reporting, but not its sampling, when the camera estimates the light', () => {
    expect(titles(piAgentGroups(agent({ button: false, light: false }, { scale: 1, gain_unity: null })))[0]).toEqual(['Light', ['light.change_percent', 'light.change_lux', 'light.report_seconds']])
  })

  it('sends the fallback switch and a number like the presence fields', () => {
    const now = agent({ button: false, light: false })
    const draft = piFieldsDraft(now)
    expect(piFieldsChanges(now, { ...draft, 'fallback.enabled': 'false', 'screen.poll_seconds': '0' })).toEqual({ 'fallback.enabled': false, 'screen.poll_seconds': 0 })
  })
})
