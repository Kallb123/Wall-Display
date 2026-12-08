import { describe, expect, it } from 'vitest'
import { readMonitor } from '../../../server/monitor/parse'

const entity = (state: unknown, attributes?: unknown) => ({ entity_id: 'media_player.kitchen_monitor', state, attributes })

describe('readMonitor', () => {
  it.each(['off', 'standby', 'OFF'])('reads %j as off, with no input', (state) => {
    expect(readMonitor(entity(state, { source: 'HDMI' }), 'HDMI')).toEqual({ power: 'off', input: null, app: null })
  })

  it.each(['unavailable', 'unknown', '', 5, null, undefined])('reads the state %j as not known', (state) => {
    expect(readMonitor(entity(state, { source: 'HDMI' }), 'HDMI')).toEqual({ power: null, input: null, app: null })
  })

  it.each([undefined, null, 'on', 5, []])('reads %j, which is not an entity state, as not known', (raw) => {
    expect(readMonitor(raw, 'HDMI')).toEqual({ power: null, input: null, app: null })
  })

  it.each(['on', 'playing', 'paused', 'idle', 'buffering'])('reads %j as on', (state) => {
    expect(readMonitor(entity(state), 'HDMI').power).toBe('on')
  })

  it('says wall when the source is the wall source, ignoring case and spaces', () => {
    for (const source of ['HDMI', 'hdmi', ' Hdmi ']) {
      expect(readMonitor(entity('on', { source, app_name: 'Netflix' }), 'HDMI')).toEqual({ power: 'on', input: 'wall', app: null })
    }
    expect(readMonitor(entity('playing', { source: 'HDMI1' }), ' hdmi1')).toMatchObject({ input: 'wall' })
  })

  it('says other for any other source, with the app name when there is one', () => {
    expect(readMonitor(entity('on', { source: 'TV', app_name: 'YouTube' }), 'HDMI')).toEqual({ power: 'on', input: 'other', app: 'YouTube' })
    expect(readMonitor(entity('on', { source: 'HDMI2' }), 'HDMI1')).toEqual({ power: 'on', input: 'other', app: null })
    expect(readMonitor(entity('on', { source: 'Netflix', app_name: '  ' }), 'HDMI')).toEqual({ power: 'on', input: 'other', app: null })
    expect(readMonitor(entity('on', { source: 'Netflix', app_name: 7 }), 'HDMI')).toEqual({ power: 'on', input: 'other', app: null })
  })

  it('says nothing about the input when there is no source', () => {
    for (const attributes of [undefined, null, {}, { source: '' }, { source: 3 }, [], { app_name: 'YouTube' }]) {
      expect(readMonitor(entity('on', attributes), 'HDMI')).toEqual({ power: 'on', input: null, app: null })
    }
  })
})
