import { describe, expect, it } from 'vitest'
import { applyBrightnessCurve, applyButton, applyGeneral, behaviourSettings } from '../../../server/settings/behaviour'
import { SettingsRefusedError } from '../../../server/settings/refusal'
import type { SettingsChange } from '../../../server/settings/refusal'
import { saveChange } from '../../../server/settings/save'
import { storeWith } from '../config/storeHelpers'
import { rawConfig } from './helpers'

// The time zone, the events kept, the button and the brightness curve.

function setup(extra: Record<string, unknown> = {}) {
  const context = storeWith(rawConfig(extra))
  const save = (build: (raw: ReturnType<typeof context.store.raw>) => SettingsChange) => saveChange(context.store, build)
  const settings = (env: Record<string, string | undefined> = {}) => behaviourSettings(context.store.config(), context.store.raw(), env)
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

describe('behaviourSettings', () => {
  it('reads the defaults', () => {
    expect(setup().settings()).toEqual({
      timezone: 'Europe/London',
      timezone_override: null,
      sync: { months_back: 12, months_ahead: 12 },
      button: { single: 'next_view', double: 'toggle_photo', long: 'ha' },
      brightness_curve: [{ lux: 0, brightness: 30 }, { lux: 20, brightness: 60 }, { lux: 200, brightness: 100 }],
      mqtt: false,
    })
  })

  it('says when WALLCAL_TIMEZONE overrides the saved time zone', () => {
    expect(setup({ timezone: 'Europe/Paris' }).settings({ WALLCAL_TIMEZONE: 'America/New_York' })).toMatchObject({ timezone: 'Europe/Paris', timezone_override: 'America/New_York' })
  })
})

describe('applyGeneral', () => {
  it('saves the time zone and the months kept', () => {
    const { save, settings } = setup()
    save(raw => applyGeneral(raw, { timezone: 'Europe/Paris', sync: { months_back: 3, months_ahead: 24 } }))
    expect(settings()).toMatchObject({ timezone: 'Europe/Paris', sync: { months_back: 3, months_ahead: 24 } })
  })

  it('saves one without the other, leaving it as it was', () => {
    const { save, settings } = setup()
    save(raw => applyGeneral(raw, { timezone: 'Europe/Paris', sync: { months_back: 3, months_ahead: 24 } }))
    save(raw => applyGeneral(raw, { timezone: 'Europe/Rome' }))
    save(raw => applyGeneral(raw, { sync: { months_back: 5, months_ahead: 6 } }))
    expect(settings()).toMatchObject({ timezone: 'Europe/Rome', sync: { months_back: 5, months_ahead: 6 } })
  })

  it('names each wrong field', () => {
    const { save } = setup()
    expect(refusal(() => save(raw => applyGeneral(raw, { timezone: 'Mars/Olympus', sync: { months_back: -1, months_ahead: 61 } }))).fields).toEqual({
      'timezone': 'must be an IANA time zone such as "Europe/London"',
      'sync.months_back': expect.any(String),
      'sync.months_ahead': expect.any(String),
    })
  })
})

describe('applyButton', () => {
  it('saves every gesture, and refuses an unknown action', () => {
    const { save, settings } = setup()
    save(raw => applyButton(raw, { single: 'toggle_screen', double: 'none', long: 'refresh' }))
    expect(settings().button).toEqual({ single: 'toggle_screen', double: 'none', long: 'refresh' })
    expect(Object.keys(refusal(() => save(raw => applyButton(raw, { single: 'dance', double: 'none', long: 'ha' }))).fields)).toEqual(['single'])
  })
})

describe('applyBrightnessCurve', () => {
  it('saves the curve and keeps the rest of the policy', () => {
    const { save, store, settings } = setup({ policies: { auto_brightness: { min_step: 10 } } })
    save(raw => applyBrightnessCurve(raw, { curve: [{ lux: 0, brightness: 10 }, { lux: 100, brightness: 90 }] }))
    expect(settings().brightness_curve).toEqual([{ lux: 0, brightness: 10 }, { lux: 100, brightness: 90 }])
    expect(store.config().policies.auto_brightness.min_step).toBe(10)
  })

  it('refuses a curve whose lux does not go up, or with one point', () => {
    const { save } = setup()
    expect(refusal(() => save(raw => applyBrightnessCurve(raw, { curve: [{ lux: 10, brightness: 10 }, { lux: 5, brightness: 90 }] }))).fields).toEqual({ curve: 'lux must go up from each point to the next' })
    expect(refusal(() => save(raw => applyBrightnessCurve(raw, { curve: [{ lux: 10, brightness: 10 }] }))).fields).toEqual({ curve: 'must have at least two points (a lux and a brightness each)' })
    expect(refusal(() => save(raw => applyBrightnessCurve(raw, { curve: [{ lux: 0, brightness: 10 }, { lux: 5, brightness: 120 }] }))).fields).toEqual({ 'curve[1].brightness': 'must be from 0 to 100' })
  })
})
