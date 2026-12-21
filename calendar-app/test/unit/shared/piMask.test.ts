import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import { parsePiSnapshot } from '../../../shared/piSettings'
import type { PiSettingsState } from '../../../shared/piSettings'
import { PI_MASK_MAX_POLYGONS, piMaskCanAdd, piMaskChanges, piMaskFraction, piMaskOf, piMaskPath, piMaskSvgPoints, readPiMask } from '../../../app/utils/piMask'

// The camera's motion mask on the Pi panel (issue 219), and the snapshot it is drawn on.

const contract = JSON.parse(readFileSync(fileURLToPath(new URL('../../../../contracts/mqtt.json', import.meta.url)), 'utf8')) as { topics: Record<string, { examples: string[], invalid_examples: string[] }> }

const WINDOW = [[0.7, 0], [1, 0], [1, 0.4], [0.7, 0.4]]

function state(mask: unknown, camera = true): PiSettingsState {
  return {
    schema: 1,
    revision: 5,
    agent_version: '0.9.0',
    editable: true,
    available: { sensors: { button: false, presence: true, light: false }, inputs: camera ? [{ id: 'cam', type: 'camera' }] : [] },
    values: camera ? { 'presence.inputs.cam.motion.mask': mask } : {},
    source: {},
  }
}

describe('the motion mask', () => {
  it('is the camera input\'s motion.mask', () => {
    expect(piMaskPath(state([]))).toBe('presence.inputs.cam.motion.mask')
    expect(piMaskPath(state([], false))).toBeNull()
    expect(piMaskOf(state([WINDOW]))).toEqual([WINDOW])
    expect(piMaskOf(state([], false))).toEqual([])
  })

  it.each([null, 'x', [1], [[1]], [[[0, 'a']]], [[[0, 1, 2]]]])('reads %j as no mask', (value) => {
    expect(readPiMask(value)).toEqual([])
  })

  it('is only sent when it changed', () => {
    expect(piMaskChanges(state([WINDOW]), [WINDOW])).toEqual({})
    expect(piMaskChanges(state([WINDOW]), [])).toEqual({ 'presence.inputs.cam.motion.mask': [] })
    expect(piMaskChanges(state([]), [WINDOW])).toEqual({ 'presence.inputs.cam.motion.mask': [WINDOW] })
    expect(piMaskChanges(state([], false), [WINDOW])).toEqual({})
  })

  it('keeps points within the frame, to four places', () => {
    expect([piMaskFraction(-0.2), piMaskFraction(1.3), piMaskFraction(0.123456)]).toEqual([0, 1, 0.1235])
  })

  it('stops at the agent\'s limit of areas', () => {
    expect(piMaskCanAdd(Array.from({ length: PI_MASK_MAX_POLYGONS - 1 }, () => WINDOW as [number, number][]))).toBe(true)
    expect(piMaskCanAdd(Array.from({ length: PI_MASK_MAX_POLYGONS }, () => WINDOW as [number, number][]))).toBe(false)
  })

  it('draws on the picture in pixels', () => {
    expect(piMaskSvgPoints(WINDOW as [number, number][], 480, 270)).toBe('336,0 480,0 480,108 336,108')
  })
})

describe('the snapshot answer', () => {
  it('takes the contract\'s examples and refuses its invalid ones', () => {
    const topic = contract.topics['pi/camera/snapshot']!
    for (const example of topic.examples) expect(parsePiSnapshot(example), example).not.toBeNull()
    for (const example of topic.invalid_examples) expect(parsePiSnapshot(example), example).toBeNull()
  })
})
