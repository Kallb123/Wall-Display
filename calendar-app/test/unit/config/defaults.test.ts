import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { describe, expect, it } from 'vitest'
import { load, loadError, minimalConfig } from './helpers'

describe('defaults', () => {
  it('fills in people', async () => {
    const { config } = await load({ config: minimalConfig() })

    expect(config.timezone).toBe('Europe/London')
    expect(config.people[0]).toEqual({ id: 'mum', name: 'Mum', colour: '#C67139', initial: 'M', aliases: [] })
  })

  it('keeps an explicit initial', async () => {
    const raw = minimalConfig()
    raw.people[0].initial = 'Z'
    const { config } = await load({ config: raw })

    expect(config.people[0]!.initial).toBe('Z')
  })

  it('has no groups unless given, and fills in a group\'s aliases', async () => {
    expect((await load({ config: minimalConfig() })).config.groups).toEqual([])

    const raw = minimalConfig()
    raw.groups = [{ id: 'kids', name: 'Kids', people: ['theo'] }]
    const { config } = await load({ config: raw })

    expect(config.groups).toEqual([{ id: 'kids', name: 'Kids', aliases: [], people: ['theo'] }])
  })

  it('fills in calendars', async () => {
    const { config } = await load({ config: minimalConfig() })

    expect(config.calendars[0]).toEqual({
      id: 'family',
      person: 'mum',
      detect_people: true,
      detect_in: ['title', 'description'],
      strip_names: false,
      rules: [],
      source: { type: 'ics', url: 'https://example.com/family.ics', poll_seconds: 120 },
    })
  })

  it('defaults to no calendars', async () => {
    const raw = minimalConfig()
    delete raw.calendars
    const { config } = await load({ config: raw })

    expect(config.calendars).toEqual([])
  })

  it('fills in displays', async () => {
    const { config } = await load({ config: minimalConfig() })

    expect(config.displays[0]).toEqual({
      id: 'hallway',
      name: 'Hallway',
      theme: 'light',
      highlight_font: 'caprasimo',
      style: 'soft', styles: {},
      month_return_minutes: 15,
      week_start: 'monday',
      burn_in: true,
      motion: 'off',
      takeover_art: 'behind',
      night_text: 'none',
      orientation: 'auto',
      schedule: null,
      resume_after_minutes: 30,
      week_hours: { from: 7, to: 21 },
      day_parts: { afternoon: 12, evening: 17 },
      weather_on_dates: { month: true, week: true, week_parts: true, agenda: true },
      weather_animations: {}, wind_above: null, wind_unit: null,
      show_locations: true,
      schedules: [],
    })
  })

  it('fills in button, policies and leaves optional blocks out', async () => {
    const { config } = await load({ config: minimalConfig() })

    expect(config.button).toEqual({ single: 'next_view', double: 'toggle_photo', long: 'ha' })
    expect(config.policies).toEqual({
      auto_presence: { off_after_minutes: 10 },
      auto_brightness: {
        curve: [{ lux: 0, brightness: 30 }, { lux: 20, brightness: 60 }, { lux: 200, brightness: 100 }],
        min_step: 5,
        smoothing_seconds: 30,
        night_action: 'none',
      },
    })
    expect(config.photos).toBeUndefined()
    expect(config.remote).toBeUndefined()
    expect(config.homeassistant).toBeUndefined()
    expect(config.weather).toBeUndefined()
    expect(config.alarm).toBeUndefined()
  })

  it('takes quiet hours that run through midnight', async () => {
    const raw = minimalConfig()
    raw.policies = { auto_presence: { off_after_minutes: 5, quiet_hours: { from: '22:00', to: '07:00' } } }
    const { config } = await load({ config: raw })

    expect(config.policies.auto_presence).toEqual({ off_after_minutes: 5, quiet_hours: { from: '22:00', to: '07:00' } })
  })

  it('takes an auto brightness curve and night settings as they are written, and fills in the rest', async () => {
    const raw = minimalConfig()
    raw.policies = {
      auto_brightness: {
        curve: [{ lux: 0, brightness: 10 }, { lux: 50, brightness: 100 }],
        min_step: 2,
        smoothing_seconds: 0,
        night_below_lux: 3,
        night_above_lux: 8,
        night_action: 'screen_off',
      },
    }
    const { config } = await load({ config: raw })

    expect(config.policies.auto_brightness).toEqual({
      curve: [{ lux: 0, brightness: 10 }, { lux: 50, brightness: 100 }],
      min_step: 2,
      smoothing_seconds: 0,
      night_below_lux: 3,
      night_above_lux: 8,
      night_action: 'screen_off',
    })
  })

  it('leaves night_above_lux out, for the policy to double night_below_lux', async () => {
    const raw = minimalConfig()
    raw.policies = { auto_brightness: { night_below_lux: 3, night_action: 'night_view' } }
    const { config } = await load({ config: raw })

    expect(config.policies.auto_brightness.night_below_lux).toBe(3)
    expect(config.policies.auto_brightness.night_above_lux).toBeUndefined()
  })

  it('takes a night_below_lux with no night action, and a night action of none', async () => {
    const raw = minimalConfig()
    raw.policies = { auto_brightness: { night_below_lux: 3, night_above_lux: 5 } }
    const { config } = await load({ config: raw })

    expect(config.policies.auto_brightness).toMatchObject({ night_below_lux: 3, night_above_lux: 5, night_action: 'none' })
  })

  it('polls the weather every ten minutes unless told otherwise', async () => {
    const raw = minimalConfig()
    raw.homeassistant = { url: 'http://ha.local', token: 't' }
    raw.weather = { entity_id: 'weather.home' }
    const { config } = await load({ config: raw })

    expect(config.weather).toEqual({ entity_id: 'weather.home', poll_seconds: 600 })
  })

  it('polls the alarm every five minutes unless told otherwise', async () => {
    const raw = minimalConfig()
    raw.homeassistant = { url: 'http://ha.local', token: 't' }
    raw.alarm = { entity_id: 'sensor.phone_next_alarm' }
    const { config } = await load({ config: raw })

    expect(config.alarm).toEqual({ entity_id: 'sensor.phone_next_alarm', poll_seconds: 300 })
  })

  it('keeps burn_in and night_text as set on a display', async () => {
    const raw = minimalConfig()
    raw.displays[0].burn_in = false
    raw.displays[0].night_text = 'first_event'
    const { config } = await load({ config: raw })

    expect(config.displays[0]).toMatchObject({ burn_in: false, night_text: 'first_event' })
  })

  it('keeps motion as set on a display', async () => {
    const raw = minimalConfig()
    raw.displays[0].motion = 'subtle'
    const { config } = await load({ config: raw })

    expect(config.displays[0]!.motion).toBe('subtle')
  })

  it('keeps takeover_art as set on a display', async () => {
    const raw = minimalConfig()
    raw.displays[0].takeover_art = 'over_in_portrait'
    const { config } = await load({ config: raw })

    expect(config.displays[0]!.takeover_art).toBe('over_in_portrait')
  })

  it('keeps orientation as set on a display', async () => {
    const raw = minimalConfig()
    raw.displays[0].orientation = 'portrait'
    const { config } = await load({ config: raw })

    expect(config.displays[0]).toMatchObject({ orientation: 'portrait' })
  })

  it('keeps week_hours as set on a display', async () => {
    const raw = minimalConfig()
    raw.displays[0].week_hours = { from: 0, to: 24 }
    const { config } = await load({ config: raw })

    expect(config.displays[0]!.week_hours).toEqual({ from: 0, to: 24 })
  })

  it('keeps day_parts as set on a display', async () => {
    const raw = minimalConfig()
    raw.displays[0].day_parts = { afternoon: 11, evening: 18 }
    const { config } = await load({ config: raw })

    expect(config.displays[0]!.day_parts).toEqual({ afternoon: 11, evening: 18 })
  })

  it('keeps show_locations as set on a display, and has it on when left out', async () => {
    const raw = minimalConfig()
    expect((await load({ config: raw })).config.displays[0]!.show_locations).toBe(true)
    raw.displays[0].show_locations = false
    expect((await load({ config: raw })).config.displays[0]!.show_locations).toBe(false)
  })

  it('keeps weather_on_dates as set on a display, with the views it leaves out on', async () => {
    const raw = minimalConfig()
    raw.displays[0].weather_on_dates = { week_parts: false, agenda: false }
    const { config } = await load({ config: raw })

    expect(config.displays[0]!.weather_on_dates).toEqual({ month: true, week: true, week_parts: false, agenda: false })
  })

  it('keeps a year of events either side of this month unless told otherwise', async () => {
    const { config } = await load({ config: minimalConfig() })

    expect(config.sync).toEqual({ months_back: 12, months_ahead: 12 })
  })

  it('fills in a partly given sync block', async () => {
    const raw = minimalConfig()
    raw.sync = { months_back: 3 }
    const { config } = await load({ config: raw })

    expect(config.sync).toEqual({ months_back: 3, months_ahead: 12 })
  })

  it('accepts a sync window of none or five years', async () => {
    const raw = minimalConfig()
    raw.sync = { months_back: 0, months_ahead: 60 }
    const { config } = await load({ config: raw })

    expect(config.sync).toEqual({ months_back: 0, months_ahead: 60 })
  })

  it('accepts next_photo for any gesture of the button', async () => {
    const raw = minimalConfig()
    raw.button = { single: 'next_photo', double: 'toggle_photo', long: 'next_photo' }
    const { config } = await load({ config: raw })

    expect(config.button).toEqual({ single: 'next_photo', double: 'toggle_photo', long: 'next_photo' })
  })

  it('fills in partly given blocks', async () => {
    const raw = minimalConfig()
    raw.button = { long: 'toggle_screen' }
    raw.photos = { immich: { url: 'http://immich.local', api_key: 'k' } }
    raw.calendars.push({ id: 'bins', person: 'mum', source: { type: 'homeassistant', entity_id: 'calendar.bins' } })
    raw.homeassistant = { url: 'http://ha.local', token: 't' }
    const { config } = await load({ config: raw })

    expect(config.button).toEqual({ single: 'next_view', double: 'toggle_photo', long: 'toggle_screen' })
    expect(config.photos).toEqual({
      interval_seconds: 60,
      match_orientation: false,
      landscape_only: false,
      cache_max_mb: 2048,
      video: { max_seconds: 60, long: 'trim', loop_short: false, max_height: 1080 },
      immich: { url: 'http://immich.local', api_key: 'k', mode: 'random', album_ids: [], random: { count: 200, person_ids: [] }, videos: false, live_photos: 'still', animations: true },
      feeds: [],
    })
    expect(config.calendars[1]!.source).toEqual({ type: 'homeassistant', entity_id: 'calendar.bins', poll_seconds: 300 })
  })

  it('returns a deeply frozen config', async () => {
    const { config } = await load({ config: minimalConfig() })

    expect(Object.isFrozen(config)).toBe(true)
    expect(Object.isFrozen(config.people[0])).toBe(true)
    expect(Object.isFrozen(config.calendars[0]!.source)).toBe(true)
    expect(() => { (config.people as unknown[]).push({}) }).toThrow()
  })
})

describe('relative file: URLs', () => {
  async function urlFor(url: string) {
    const raw = minimalConfig()
    raw.calendars[0].source.url = url
    const { dir, config } = await load({ config: raw })
    return { dir, url: (config.calendars[0]!.source as { url: string }).url }
  }

  it('resolve from the config file\'s folder, not the working directory', async () => {
    const { dir, url } = await urlFor('file:./fixtures/family.ics')

    expect(url).toBe(pathToFileURL(join(dir, 'fixtures/family.ics')).href)
    expect(url.startsWith('file:///')).toBe(true)
  })

  it('handle .. and bare relative paths', async () => {
    const { dir, url } = await urlFor('file:../other/a.ics')
    expect(url).toBe(pathToFileURL(join(dir, '../other/a.ics')).href)

    const bare = await urlFor('file:a b.ics')
    expect(bare.url).toBe(pathToFileURL(join(bare.dir, 'a b.ics')).href)
  })

  it('keep absolute paths and file:/// URLs', async () => {
    expect((await urlFor('file:/srv/cal/a.ics')).url).toBe('file:///srv/cal/a.ics')
    expect((await urlFor('file:///srv/cal/a.ics')).url).toBe('file:///srv/cal/a.ics')
  })

  it('do not need the file to exist', async () => {
    const { url } = await urlFor('file:./does-not-exist.ics')

    expect(url).toContain('does-not-exist.ics')
  })

  it('are rejected when empty', async () => {
    const raw = minimalConfig()
    raw.calendars[0].source.url = 'file:'

    expect((await loadError({ config: raw })).message).toContain('calendars[0].source.url')
  })
})

describe('WALLCAL_TIMEZONE', () => {
  it('overrides timezone', async () => {
    const raw = minimalConfig()
    raw.timezone = 'Europe/Paris'
    const { config } = await load({ config: raw, env: { WALLCAL_TIMEZONE: 'America/New_York' } })

    expect(config.timezone).toBe('America/New_York')
  })

  it('applies when the file has no timezone', async () => {
    const { config } = await load({ config: minimalConfig(), env: { WALLCAL_TIMEZONE: 'Asia/Tokyo' } })

    expect(config.timezone).toBe('Asia/Tokyo')
  })

  it('is validated, and the error says where the value came from', async () => {
    const error = await loadError({ config: minimalConfig(), env: { WALLCAL_TIMEZONE: 'Nowhere/Land' } })

    expect(error.message).toContain('timezone')
    expect(error.message).toContain('WALLCAL_TIMEZONE')
  })
})

describe('photos.local.path', () => {
  async function pathFor(path: string) {
    const raw = minimalConfig()
    raw.photos = { local: { path } }
    const { dir, config } = await load({ config: raw })
    return { dir, path: config.photos!.local!.path }
  }

  it('resolves from the config file\'s folder, like a relative file: URL', async () => {
    const { dir, path } = await pathFor('./photos')

    expect(path).toBe(join(dir, 'photos'))
  })

  it('handles .. and bare relative paths', async () => {
    const up = await pathFor('../shared/pictures')
    expect(up.path).toBe(join(up.dir, '../shared/pictures'))

    const bare = await pathFor('pictures/family')
    expect(bare.path).toBe(join(bare.dir, 'pictures/family'))
  })

  it('keeps an absolute path, tidied', async () => {
    expect((await pathFor('/photos')).path).toBe('/photos')
    expect((await pathFor('/srv//pictures/./2026/')).path).toBe('/srv/pictures/2026')
  })

  it('does not need the folder to exist', async () => {
    expect((await pathFor('./not-there')).path).toContain('not-there')
  })

  it('is rejected when empty', async () => {
    const raw = minimalConfig()
    raw.photos = { local: { path: '  ' } }

    expect((await loadError({ config: raw })).message).toContain('photos.local.path')
  })
})
