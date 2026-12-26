import { describe, expect, it } from 'vitest'
import {
  checkDisplayValues,
  foldStoredMonthStyle,
  checkSharedValues,
  keepDisplayOverridesThatFit,
  keepSharedOverridesThatFit,
  parseDisplayUpdate,
  parseSharedUpdate,
  readDisplayPreferences,
  readSharedPreferences,
  writeDisplayPreferences,
  writeOverrides,
  writePersonPreferences,
  writeSharedPreferences,
  validateDisplayOverrides,
  validateSharedOverrides,
} from '../../../server/settings/preferences'
import { createConfigSchema } from '../../../server/config/schema'
import { ALARM, parsedConfig, PHOTOS, rawConfig } from './helpers'

/** `raw` after `write`, parsed as the config would be. */
function afterWriting(raw: Record<string, unknown>, write: (raw: Record<string, unknown>) => void) {
  const copy = structuredClone(raw)
  write(copy)
  return { raw: copy, config: createConfigSchema('/etc/wallcal').parse(copy) }
}

describe('reading preferences from the config', () => {
  it('gives a display\'s values, with the schema defaults filled in', () => {
    const config = parsedConfig()

    expect(readDisplayPreferences(config.displays[0]!)).toEqual({
      theme: 'light',
      highlight_font: 'caprasimo',
      style: 'soft', styles: {},
      week_start: 'monday',
      month_return_minutes: 15,
      week_hours: { from: 7, to: 21 },
      day_parts: { afternoon: 12, evening: 17 },
      weather_on_dates: { month: true, week: true, week_parts: true, agenda: true },
      weather_animations: {}, wind_above: null, wind_unit: null,
      show_locations: true,
      burn_in: true,
      motion: 'off',
      takeover_art: 'behind',
      night_text: 'none',
      orientation: 'auto',
      schedule: null,
      resume_after_minutes: 30,
    })
    expect(readDisplayPreferences(config.displays[1]!).theme).toBe('dark')
  })

  it('gives the shared values, with nulls for what the config leaves out and 60 for the photo interval without a photos block', () => {
    expect(readSharedPreferences(parsedConfig())).toEqual({
      photo_interval_seconds: 60,
      off_after_minutes: 10,
      quiet_hours: null,
      night_action: 'none',
      night_layout: null,
      night_below_lux: null,
      night_above_lux: null,
      min_step: 5,
      smoothing_seconds: 30,
    })
  })

  it('reads the values the config sets', () => {
    const config = parsedConfig({
      ...PHOTOS,
      policies: {
        auto_presence: { off_after_minutes: 20, quiet_hours: { from: '22:00', to: '06:00' } },
        auto_brightness: { night_action: 'night_view', night_layout: 'bedtime', night_below_lux: 3, night_above_lux: 8, min_step: 10, smoothing_seconds: 0 },
      },
    })

    expect(readSharedPreferences(config)).toEqual({
      photo_interval_seconds: 30,
      off_after_minutes: 20,
      quiet_hours: { from: '22:00', to: '06:00' },
      night_action: 'night_view',
      night_layout: 'bedtime',
      night_below_lux: 3,
      night_above_lux: 8,
      min_step: 10,
      smoothing_seconds: 0,
    })
  })
})

describe('reading an update', () => {
  it('takes a layout of the user\'s, a pre-made one or null for the dark, and nothing else', () => {
    for (const layout of ['bedtime', 'premade:agenda', null]) expect(parseSharedUpdate({ set: { night_layout: layout } })).toEqual({ ok: true, set: { night_layout: layout } })
    for (const layout of ['premade:nope', 'Bed time', '', 3]) expect(parseSharedUpdate({ set: { night_layout: layout } }), String(layout)).toMatchObject({ ok: false, fields: { night_layout: expect.any(String) } })
  })

  it('takes set, and keeps the values the schema gives back', () => {
    expect(parseDisplayUpdate({ set: { theme: 'dark', week_hours: { from: 6, to: 22 } } })).toEqual({
      ok: true,
      set: { theme: 'dark', week_hours: { from: 6, to: 22 } },
    })
    expect(parseDisplayUpdate({ set: {} })).toEqual({ ok: true, set: {} })
  })

  it('saves a weather_on_dates as all four keys, the ones left out being on', () => {
    expect(parseDisplayUpdate({ set: { weather_on_dates: { agenda: false } } })).toEqual({
      ok: true,
      set: { weather_on_dates: { month: true, week: true, week_parts: true, agenda: false } },
    })
  })

  it('saves show_locations as a boolean, and refuses anything else', () => {
    expect(parseDisplayUpdate({ set: { show_locations: false } })).toEqual({ ok: true, set: { show_locations: false } })
    expect(parseDisplayUpdate({ set: { show_locations: 'no' } })).toEqual({ ok: false, fields: { show_locations: 'must be a boolean' } })
  })

  it('saves a schedule id, or null for none, and a resume_after_minutes from 1 to 1440', () => {
    expect(parseDisplayUpdate({ set: { schedule: 'weekdays', resume_after_minutes: 90 } })).toEqual({ ok: true, set: { schedule: 'weekdays', resume_after_minutes: 90 } })
    expect(parseDisplayUpdate({ set: { schedule: null } })).toEqual({ ok: true, set: { schedule: null } })
    expect(parseDisplayUpdate({ set: { resume_after_minutes: 1 } })).toMatchObject({ ok: true })
    expect(parseDisplayUpdate({ set: { resume_after_minutes: 1440 } })).toMatchObject({ ok: true })
  })

  it.each([
    ['a resume_after_minutes of 0', { resume_after_minutes: 0 }, 'resume_after_minutes'],
    ['a resume_after_minutes of 1441', { resume_after_minutes: 1441 }, 'resume_after_minutes'],
    ['a resume_after_minutes with a fraction', { resume_after_minutes: 1.5 }, 'resume_after_minutes'],
    ['a resume_after_minutes that is a string', { resume_after_minutes: '30' }, 'resume_after_minutes'],
    ['a schedule with capitals', { schedule: 'Weekdays' }, 'schedule'],
    ['a schedule with a space', { schedule: 'week days' }, 'schedule'],
    ['an empty schedule', { schedule: '' }, 'schedule'],
    ['a schedule that starts with a hyphen', { schedule: '-a' }, 'schedule'],
    ['a schedule that is a number', { schedule: 3 }, 'schedule'],
  ])('refuses %s', (_name, set, key) => {
    expect(parseDisplayUpdate({ set })).toEqual({ ok: false, fields: { [key]: expect.any(String) } })
  })

  it('accepts null for the shared values the config can leave out', () => {
    expect(parseSharedUpdate({ set: { quiet_hours: null, night_below_lux: null, night_above_lux: null } })).toMatchObject({ ok: true })
  })

  it.each([
    ['not an object', 'theme', { _: expect.stringContaining('object') }],
    ['an array', [], { _: expect.stringContaining('object') }],
    ['null', null, { _: expect.stringContaining('object') }],
    ['an unknown top-level key', { set: {}, extra: 1 }, { extra: expect.any(String) }],
    ['set that is not an object', { set: 'x' }, { _: expect.stringContaining('"set"') }],
    ['no set', {}, { _: expect.stringContaining('"set"') }],
    ['reset, which is gone now the config is in the database', { set: {}, reset: ['theme'] }, { reset: expect.stringContaining('use "set"') }],
    ['an unknown key in set', { set: { colour: 'red' } }, { colour: expect.stringContaining('not a preference') }],
    ['a key that is not editable here (default_view)', { set: { default_view: 'week' } }, { default_view: expect.any(String) }],
    ['a wrong type', { set: { burn_in: 'yes' } }, { burn_in: 'must be a boolean' }],
    ['a highlight font that is not bundled', { set: { highlight_font: 'papyrus' } }, { highlight_font: expect.stringContaining('must be one of caprasimo, figtree') }],
    ['a motion that is not off or subtle', { set: { motion: 'lots' } }, { motion: 'must be one of off, subtle' }],
    ['a weather animation that is not in the library', { set: { weather_animations: { rainy: 'frogs' } } }, { weather_animations: 'rainy must be one of raindrops, snowfall, confetti' }],
    ['a weather animation for no known weather', { set: { weather_animations: { drizzle: 'raindrops' } } }, { weather_animations: 'has no "drizzle" setting' }],
    ['a takeover_art that is not a place', { set: { takeover_art: 'under' } }, { takeover_art: 'must be one of behind, over_in_portrait, over' }],
    ['a wrong enum value', { set: { theme: 'blue' } }, { theme: 'must be one of light, dark' }],
    ['a number out of range', { set: { month_return_minutes: 0 } }, { month_return_minutes: expect.any(String) }],
    ['a wind threshold below zero', { set: { wind_above: -1 } }, { wind_above: 'must be from 0 to 200' }],
    ['a wind unit there is none of', { set: { wind_unit: 'furlongs' } }, { wind_unit: expect.stringContaining('mph, km/h, m/s, kn') }],
    ['a fraction', { set: { month_return_minutes: 1.5 } }, { month_return_minutes: expect.any(String) }],
    ['a week_hours with from at or after to', { set: { week_hours: { from: 10, to: 10 } } }, { week_hours: expect.stringContaining('before') }],
    ['a week_hours out of range', { set: { week_hours: { from: 0, to: 25 } } }, { week_hours: expect.stringContaining('to must be from 1 to 24') }],
    ['a week_hours with an extra key', { set: { week_hours: { from: 1, to: 2, x: 3 } } }, { week_hours: expect.stringContaining('"x"') }],
    ['a day_parts with afternoon at or after evening', { set: { day_parts: { afternoon: 17, evening: 17 } } }, { day_parts: expect.stringContaining('before') }],
    ['a day_parts out of range', { set: { day_parts: { afternoon: 0, evening: 17 } } }, { day_parts: expect.stringContaining('afternoon must be from 1 to 22') }],
    ['a day_parts with an extra key', { set: { day_parts: { afternoon: 12, evening: 17, x: 3 } } }, { day_parts: expect.stringContaining('"x"') }],
    ['a weather_on_dates that is not an object', { set: { weather_on_dates: true } }, { weather_on_dates: expect.any(String) }],
    ['a weather_on_dates with a value that is not true or false', { set: { weather_on_dates: { month: 'yes' } } }, { weather_on_dates: 'month must be a boolean' }],
    ['a weather_on_dates with an extra key', { set: { weather_on_dates: { month: true, day: true } } }, { weather_on_dates: expect.stringContaining('"day"') }],
  ])('refuses %s', (_name, body, fields) => {
    expect(parseDisplayUpdate(body)).toEqual({ ok: false, fields })
  })

  it('refuses shared values that are wrong, naming each key', () => {
    const result = parseSharedUpdate({ set: { photo_interval_seconds: 4, quiet_hours: { from: '25:00', to: '06:00' }, min_step: 51, smoothing_seconds: -1, night_below_lux: 0, night_action: 'sleep', off_after_minutes: 0 } })

    expect(result.ok).toBe(false)
    expect(Object.keys((result as { fields: object }).fields).sort()).toEqual(['min_step', 'night_action', 'night_below_lux', 'off_after_minutes', 'photo_interval_seconds', 'quiet_hours', 'smoothing_seconds'])
    expect((result as { fields: Record<string, string> }).fields.quiet_hours).toContain('24-hour time')
  })

  it('refuses quiet hours that start and end at the same time', () => {
    const result = parseSharedUpdate({ set: { quiet_hours: { from: '22:00', to: '22:00' } } })

    expect(result).toMatchObject({ ok: false, fields: { quiet_hours: expect.stringContaining('must differ') } })
  })
})

describe('the rules across keys', () => {
  const base = readSharedPreferences(parsedConfig(PHOTOS))
  const shared = (changes: Partial<typeof base>) => ({ ...base, ...changes })

  it('needs night_below_lux for a night action', () => {
    expect(checkSharedValues(shared({ night_action: 'night_view' }), { photos: true }, [])).toEqual({ night_below_lux: expect.stringContaining('night_action is night_view') })
    expect(checkSharedValues(shared({ night_action: 'screen_off', night_below_lux: 5 }), { photos: true }, [])).toEqual({})
    expect(checkSharedValues(shared({ night_below_lux: 5 }), { photos: true }, [])).toEqual({})
  })

  it('needs night_below_lux for night_above_lux, and more than it', () => {
    expect(checkSharedValues(shared({ night_above_lux: 9 }), { photos: true }, [])).toEqual({ night_above_lux: expect.stringContaining('needs night_below_lux') })
    expect(checkSharedValues(shared({ night_below_lux: 9, night_above_lux: 9 }), { photos: true }, [])).toEqual({ night_above_lux: expect.stringContaining('more than night_below_lux') })
    expect(checkSharedValues(shared({ night_below_lux: 9, night_above_lux: 4 }), { photos: true }, [])).toEqual({ night_above_lux: expect.stringContaining('more than night_below_lux') })
    expect(checkSharedValues(shared({ night_below_lux: 4, night_above_lux: 9 }), { photos: true }, [])).toEqual({})
  })

  it('refuses quiet hours from and to the same time', () => {
    expect(checkSharedValues(shared({ quiet_hours: { from: '07:00', to: '07:00' } }), { photos: true }, [])).toEqual({ quiet_hours: expect.stringContaining('must differ') })
    expect(checkSharedValues(shared({ quiet_hours: { from: '22:00', to: '07:00' } }), { photos: true }, [])).toEqual({})
  })

  it('refuses a photo interval without a photos block, and says nothing when it is not saved', () => {
    expect(checkSharedValues(base, { photos: false }, ['photo_interval_seconds'])).toEqual({ photo_interval_seconds: expect.stringContaining('no "photos" block') })
    expect(checkSharedValues(base, { photos: false }, [])).toEqual({})
  })

  it('refuses night_text next_alarm without an alarm block', () => {
    const values = readDisplayPreferences(parsedConfig().displays[0]!)

    expect(checkDisplayValues({ ...values, night_text: 'next_alarm' }, { alarm: false })).toEqual({ night_text: expect.stringContaining('no "alarm" block') })
    expect(checkDisplayValues({ ...values, night_text: 'next_alarm' }, { alarm: true })).toEqual({})
    expect(checkDisplayValues({ ...values, night_text: 'first_event' }, { alarm: false })).toEqual({})
  })

  it('checks the result with the config\'s other values, so a change to one can break a rule', () => {
    const config = parsedConfig({ policies: { auto_brightness: { night_action: 'night_view', night_below_lux: 5 } } })

    // The saved night_below_lux null would leave the config's night_action with nothing to go on.
    expect(validateSharedOverrides(config, { night_below_lux: null })).toEqual({ night_below_lux: expect.any(String) })
    expect(validateSharedOverrides(config, { night_action: 'none', night_below_lux: null })).toEqual({})
  })

  it('validates a display\'s overrides against its alarm block', () => {
    const withAlarm = parsedConfig(ALARM)

    expect(validateDisplayOverrides(withAlarm.displays[0]!, { night_text: 'next_alarm' }, { alarm: true })).toEqual({})
    expect(validateDisplayOverrides(parsedConfig().displays[0]!, { night_text: 'next_alarm' }, { alarm: false })).toEqual({ night_text: expect.any(String) })
  })
})

describe('keeping the stored keys that still fit', () => {
  it('ignores an unknown key and a bad value, and says why', () => {
    const config = parsedConfig(ALARM)

    const { kept, ignored } = keepDisplayOverridesThatFit({ theme: 'dark', month_return_minutes: 0, default_view: 'week', week_hours: { from: 9, to: 9 }, day_parts: { afternoon: 18, evening: 6 } }, config.displays[0]!, { alarm: true })

    expect(kept).toEqual({ theme: 'dark' })
    expect(ignored.map(item => item.key).sort()).toEqual(['day_parts', 'default_view', 'month_return_minutes', 'week_hours'])
  })

  it('ignores night_text next_alarm once the alarm block is gone', () => {
    const { kept, ignored } = keepDisplayOverridesThatFit({ night_text: 'next_alarm', burn_in: false }, parsedConfig().displays[0]!, { alarm: false })

    expect(kept).toEqual({ burn_in: false })
    expect(ignored).toEqual([{ key: 'night_text', reason: expect.stringContaining('no "alarm" block') }])
  })

  it('lets a night action in with the threshold it needs, whatever order they were stored in', () => {
    const { kept, ignored } = keepSharedOverridesThatFit({ night_below_lux: 4, night_action: 'screen_off' }, parsedConfig())

    expect(kept).toEqual({ night_action: 'screen_off', night_below_lux: 4 })
    expect(ignored).toEqual([])
  })

  it('ignores a night action whose threshold is not there, and the photo interval without a photos block', () => {
    const { kept, ignored } = keepSharedOverridesThatFit({ night_action: 'screen_off', photo_interval_seconds: 20, min_step: 7 }, parsedConfig())

    expect(kept).toEqual({ min_step: 7 })
    expect(ignored.map(item => item.key).sort()).toEqual(['night_action', 'photo_interval_seconds'])
  })
})

describe('style preferences', () => {
  it('saves styles as the partial map, and an empty one to clear every per-view choice', () => {
    expect(parseDisplayUpdate({ set: { style: 'classic', styles: { week: 'classic' } } })).toEqual({ ok: true, set: { style: 'classic', styles: { week: 'classic' } } })
    expect(parseDisplayUpdate({ set: { styles: {} } })).toEqual({ ok: true, set: { styles: {} } })
  })

  it('refuses a style that does not exist, a view that has none, and month_style as a key', () => {
    expect(parseDisplayUpdate({ set: { style: 'chunky' } })).toMatchObject({ ok: false, fields: { style: expect.stringContaining('must be one of soft, classic') } })
    expect(parseDisplayUpdate({ set: { styles: { photo: 'classic' } } })).toMatchObject({ ok: false, fields: { styles: 'has no "photo" setting' } })
    expect(parseDisplayUpdate({ set: { styles: { week: 'chunky' } } })).toMatchObject({ ok: false, fields: { styles: expect.stringContaining('week must be one of soft, classic') } })
    expect(parseDisplayUpdate({ set: { month_style: 'classic' } })).toMatchObject({ ok: false, fields: { month_style: 'is not a preference that can be changed here' } })
  })

  it('reads the config\'s style and per-view styles, the month_style alias folded in', () => {
    const config = parsedConfig({ displays: [{ id: 'hallway', name: 'Hallway', style: 'classic', styles: { week: 'soft' } }, { id: 'kitchen', name: 'Kitchen', month_style: 'classic' }] })

    expect(readDisplayPreferences(config.displays[0]!)).toMatchObject({ style: 'classic', styles: { week: 'soft' } })
    expect(readDisplayPreferences(config.displays[1]!)).toMatchObject({ style: 'soft', styles: { month: 'classic' } })
  })

  it('reads a stored month_style as styles.month, under any stored styles', () => {
    expect(foldStoredMonthStyle({ theme: 'dark', month_style: 'classic' })).toEqual({ theme: 'dark', styles: { month: 'classic' } })
    expect(foldStoredMonthStyle({ month_style: 'classic', styles: { week: 'classic' } })).toEqual({ styles: { month: 'classic', week: 'classic' } })
    expect(foldStoredMonthStyle({ month_style: 'classic', styles: { month: 'soft' } })).toEqual({ styles: { month: 'soft' } })
    expect(foldStoredMonthStyle({ theme: 'dark' })).toEqual({ theme: 'dark' })
  })

  it('leaves a stored month_style that is not a style to be ignored', () => {
    const { kept, ignored } = keepDisplayOverridesThatFit({ month_style: 'chunky' }, parsedConfig().displays[0]!, { alarm: false })

    expect(kept).toEqual({})
    expect(ignored.map(item => item.key)).toEqual(['month_style'])
  })

  it('keeps a stored month_style as styles.month when loading', () => {
    const { kept, ignored } = keepDisplayOverridesThatFit({ theme: 'dark', month_style: 'classic' }, parsedConfig().displays[0]!, { alarm: false })

    expect(kept).toEqual({ theme: 'dark', styles: { month: 'classic' } })
    expect(ignored).toEqual([])
  })

  it('writes styles over the config\'s, replacing its per-view choices and its older month_style', () => {
    const raw = rawConfig({}, { styles: { week: 'classic' }, month_style: 'classic' })

    const { raw: after, config } = afterWriting(raw, next => writeDisplayPreferences(next, 'hallway', { style: 'classic', styles: { week: 'soft' } }))

    expect(config.displays[0]).toMatchObject({ style: 'classic', styles: { week: 'soft' } })
    expect(config.displays[0]!.styles).not.toHaveProperty('month')
    expect((after.displays as Record<string, unknown>[])[0]).not.toHaveProperty('month_style')
    expect((raw.displays as Record<string, unknown>[])[0]).toHaveProperty('month_style', 'classic')
  })
})

describe('the schedule preferences in the config', () => {
  it('reads a display\'s schedule and resume_after_minutes, and writes null for no schedule', () => {
    const config = parsedConfig({}, { schedule: 'weekdays', resume_after_minutes: 10 })

    expect(readDisplayPreferences(config.displays[0]!)).toMatchObject({ schedule: 'weekdays', resume_after_minutes: 10 })
    const { config: after } = afterWriting(rawConfig({}, { schedule: 'weekdays' }), raw => writeDisplayPreferences(raw, 'hallway', { schedule: null, resume_after_minutes: 120 }))
    expect(after.displays[0]).toMatchObject({ schedule: null, resume_after_minutes: 120 })
  })

  it('refuses a config with a bad schedule id or resume_after_minutes', () => {
    expect(() => parsedConfig({}, { schedule: 'Bad Id' })).toThrow()
    expect(() => parsedConfig({}, { resume_after_minutes: 0 })).toThrow()
    expect(() => parsedConfig({}, { resume_after_minutes: 1441 })).toThrow()
  })
})

describe('writing preferences into the config as written', () => {
  it('writes a display\'s values into that display only, leaving the rest as written', () => {
    const raw = rawConfig(PHOTOS)

    const { raw: after, config } = afterWriting(raw, next => writeDisplayPreferences(next, 'hallway', { theme: 'dark', week_hours: { from: 6, to: 22 }, day_parts: { afternoon: 11, evening: 18 }, weather_on_dates: { month: false, week: true, week_parts: true, agenda: false }, weather_animations: {}, wind_above: null, wind_unit: null, burn_in: false }))

    expect(config.displays[0]).toMatchObject({ id: 'hallway', theme: 'dark', burn_in: false, week_hours: { from: 6, to: 22 }, day_parts: { afternoon: 11, evening: 18 }, week_start: 'monday', weather_on_dates: { month: false, week: true, week_parts: true, agenda: false } })
    // Only what was written: the defaults stay out of the stored config.
    expect((after.displays as unknown[])[0]).toEqual({ id: 'hallway', name: 'Hallway', theme: 'dark', week_hours: { from: 6, to: 22 }, day_parts: { afternoon: 11, evening: 18 }, weather_on_dates: { month: false, week: true, week_parts: true, agenda: false }, weather_animations: {}, wind_above: null, wind_unit: null, burn_in: false })
    expect((after.displays as unknown[])[1]).toEqual((raw.displays as unknown[])[1])
    expect(raw).toEqual(rawConfig(PHOTOS))
  })

  it('throws for a display or person the config does not have', () => {
    expect(() => writeDisplayPreferences(rawConfig(), 'attic', { theme: 'dark' })).toThrow(/no display "attic"/)
    expect(() => writePersonPreferences(rawConfig(), 'nobody', { colour: '#000000' })).toThrow(/no person "nobody"/)
  })

  it('writes the shared values into the photos and policies blocks, making the policy blocks it needs', () => {
    const { raw, config } = afterWriting(rawConfig(PHOTOS), next => writeSharedPreferences(next, { photo_interval_seconds: 20, off_after_minutes: 3, min_step: 9 }))

    expect(config.photos).toMatchObject({ interval_seconds: 20 })
    expect(config.policies.auto_presence.off_after_minutes).toBe(3)
    expect(raw.policies).toEqual({ auto_presence: { off_after_minutes: 3 }, auto_brightness: { min_step: 9 } })
  })

  it('sets and clears the optional policy values, null meaning not set', () => {
    const policies = { auto_presence: { quiet_hours: { from: '22:00', to: '06:00' } }, auto_brightness: { night_action: 'night_view', night_layout: 'bedtime', night_below_lux: 5, night_above_lux: 12 } }

    const { config: cleared } = afterWriting(rawConfig({ policies }), raw => writeSharedPreferences(raw, { quiet_hours: null, night_action: 'none', night_layout: null, night_below_lux: null, night_above_lux: null }))
    expect(cleared.policies.auto_presence.quiet_hours).toBeUndefined()
    expect(cleared.policies.auto_brightness.night_below_lux).toBeUndefined()
    expect(cleared.policies.auto_brightness.night_above_lux).toBeUndefined()
    expect(cleared.policies.auto_brightness.night_action).toBe('none')
    expect(cleared.policies.auto_brightness.night_layout).toBeUndefined()

    const { config: set } = afterWriting(rawConfig(), raw => writeSharedPreferences(raw, { quiet_hours: { from: '23:00', to: '05:00' }, night_below_lux: 2, min_step: 9, smoothing_seconds: 12, night_action: 'screen_off' }))
    expect(set.policies.auto_presence.quiet_hours).toEqual({ from: '23:00', to: '05:00' })
    expect(set.policies.auto_brightness).toMatchObject({ night_below_lux: 2, min_step: 9, smoothing_seconds: 12, night_action: 'screen_off' })
    expect(set.policies.auto_brightness.curve).toHaveLength(3)
  })

  it('does not invent a photos block for a photo interval', () => {
    const { config } = afterWriting(rawConfig(), raw => writeSharedPreferences(raw, { photo_interval_seconds: 20 }))

    expect(config.photos).toBeUndefined()
  })

  it('writes a person\'s colour and initial', () => {
    const { config } = afterWriting(rawConfig(), raw => writePersonPreferences(raw, 'mum', { colour: '#5F94C4', initial: 'S' }))

    expect(config.people[0]).toMatchObject({ colour: '#5F94C4', initial: 'S' })
  })

  it('writes saved overrides for the displays and people the config has, and skips the rest', () => {
    const { config } = afterWriting(rawConfig(), raw => writeOverrides(raw, {
      displays: { kitchen: { theme: 'light' }, attic: { theme: 'dark' } },
      shared: { off_after_minutes: 4 },
      people: { mum: { initial: 'S' }, nobody: { initial: 'N' } },
    }))

    expect(config.displays.map(display => display.theme)).toEqual(['light', 'light'])
    expect(config.policies.auto_presence.off_after_minutes).toBe(4)
    expect(config.people[0]!.initial).toBe('S')
  })
})
