import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import { parsePiSettingsResult, parsePiSettingsState, piSettingsChangeSchema, readPiCameraLight, writePiCameraLight } from '../../../shared/piSettings'
import type { PiSettingsState } from '../../../shared/piSettings'
import { piCameraLightChange, piCameraLightDraft, piCameraLightReset, piRemoteCount, piResultOutcome, piScaleProblem, piSourceLabel } from '../../../app/utils/piSettings'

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
