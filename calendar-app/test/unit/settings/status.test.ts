import { describe, expect, it } from 'vitest'
import { defaultDisplayState } from '../../../server/control/commands'
import type { MqttBridgeStatus } from '../../../server/mqtt/client'
import { calendarStatuses, connectionsStatus, discoveryProblem, displayStatuses, photosStatus } from '../../../server/settings/status'
import { ensureCalendarRow, recordSyncStatus, replaceCalendarEvents } from '../../../server/sources/store'
import type { NormalisedEvent } from '../../../server/sources/types'
import { migratedMemoryDb } from '../db/helpers'
import { calendarConfig, PEOPLE, resolverFor } from '../sources/helpers'

const NOW = new Date('2026-10-28T12:00:00Z')
const ICS_URL = 'https://calendar.example.com/private/abcdef-secret-token/basic.ics'

function event(title: string, startAt: Date): NormalisedEvent {
  return { uid: `${title}@example.com`, recurrenceId: '', title, description: null, location: null, startAt, endAt: new Date(startAt.getTime() + 3_600_000), allDay: false, startDate: null, endDate: null }
}

describe('calendarStatuses', () => {
  function setup() {
    const { db } = migratedMemoryDb()
    const family = calendarConfig({ source: { type: 'ics', url: ICS_URL, poll_seconds: 120 } })
    const work = calendarConfig({ id: 'work', name: undefined, person: 'dad', detect_people: false, detect_in: ['title'], source: { type: 'ics', url: ICS_URL, poll_seconds: 300 } })
    const calendars = [family, work]
    for (const calendar of calendars) ensureCalendarRow(db, calendar, PEOPLE)
    return { db, calendars, family, work }
  }
  const statuses = (args: ReturnType<typeof setup>, canSync: (calendar: { id: string }) => boolean = () => true) =>
    calendarStatuses({ db: args.db, config: { calendars: args.calendars, people: PEOPLE, groups: [], timezone: 'Europe/London' }, now: NOW, canSync })

  it('shows a calendar that has not been tried yet with nulls and a count of 0', () => {
    const [family] = statuses(setup())

    expect(family).toEqual({
      id: 'family',
      name: 'Family',
      person: { id: 'home', name: 'Household', initial: 'H', colour: '#D9A93F' },
      icon: null,
      detect_people: true,
      detect_in: ['title', 'description'],
      source_type: 'ics',
      poll_seconds: 120,
      syncing: true,
      last_attempt_at: null,
      last_success_at: null,
      last_error: null,
      event_count: 0,
      fallbacks: [],
    })
  })

  it('reports each calendar in config order, naming one after its id when it has no name', () => {
    const result = statuses(setup())

    expect(result.map(({ id, name, detect_people, detect_in, poll_seconds }) => ({ id, name, detect_people, detect_in, poll_seconds }))).toEqual([
      { id: 'family', name: 'Family', detect_people: true, detect_in: ['title', 'description'], poll_seconds: 120 },
      { id: 'work', name: 'work', detect_people: false, detect_in: ['title'], poll_seconds: 300 },
    ])
    expect(result[1]!.person.id).toBe('dad')
  })

  it('carries the sync status as ISO times, the last error and the event count', () => {
    const args = setup()
    recordSyncStatus(args.db, 'family', { lastAttemptAt: new Date('2026-10-28T11:58:00Z'), lastSuccessAt: new Date('2026-10-28T11:56:00Z'), lastError: 'HTTP 503 Service Unavailable', eventCount: 42 })
    recordSyncStatus(args.db, 'work', { lastAttemptAt: new Date('2026-10-28T11:58:00Z'), lastSuccessAt: new Date('2026-10-28T11:58:00Z'), eventCount: 7 })

    const [family, work] = statuses(args)

    expect(family).toMatchObject({ last_attempt_at: '2026-10-28T11:58:00.000Z', last_success_at: '2026-10-28T11:56:00.000Z', last_error: 'HTTP 503 Service Unavailable', event_count: 42 })
    expect(work).toMatchObject({ last_error: null, event_count: 7 })
  })

  it('says whether the source type can be synced', () => {
    const [family, work] = statuses(setup(), calendar => calendar.id === 'family')

    expect([family!.syncing, work!.syncing]).toEqual([true, false])
  })

  it('lists the events that fell back to the default person, only for a calendar that detects people', () => {
    const args = setup()
    const soon = new Date('2026-10-30T10:00:00Z')
    replaceCalendarEvents(args.db, 'family', [event('Dentist', soon), event('Isla: ballet', soon)], resolverFor())
    replaceCalendarEvents(args.db, 'work', [event('Standup', soon)], resolverFor({ id: 'work', person: 'dad', detect_people: false }))

    const [family, work] = statuses(args)

    expect(family!.fallbacks).toEqual([{ title: 'Dentist', start: '2026-10-30T10:00:00.000Z', all_day: false, start_date: null, occurrences: 1 }])
    expect(work!.fallbacks).toEqual([])
  })

  it('includes no feed address, whatever the source', () => {
    const args = setup()
    recordSyncStatus(args.db, 'family', { lastSuccessAt: NOW, eventCount: 1, etag: '"abc"', lastModified: 'Wed, 28 Oct 2026 11:00:00 GMT' })

    const text = JSON.stringify(statuses(args))

    expect(text).not.toContain('example.com')
    expect(text).not.toContain('secret-token')
    expect(text).not.toContain('abc')
  })
})

describe('displayStatuses', () => {
  const displays = [
    { id: 'hallway', name: 'Hallway', theme: 'light' as const, style: 'soft' as const, styles: {} },
    { id: 'kitchen', name: 'Kitchen', theme: 'dark' as const, style: 'classic' as const, styles: { week: 'soft' as const } },
  ]
  const getState = (id: string) => ({ ...defaultDisplayState(), brightness: id === 'hallway' ? 80 : 20 })
  const counts = (id: string) => ({ display: id === 'hallway' ? 1 : 0, remote: id === 'hallway' ? 2 : 0 })

  it('combines each display\'s config, state, sockets and MQTT link, in config order', () => {
    const mqtt: MqttBridgeStatus[] = [
      { displayId: 'kitchen', state: 'connecting', lastError: 'connect ECONNREFUSED 10.0.0.2:1883', screenBackend: null },
      { displayId: 'hallway', state: 'connected', lastError: null, screenBackend: 'cec' },
    ]

    expect(displayStatuses({ displays, getState, counts, mqtt })).toEqual([
      { id: 'hallway', name: 'Hallway', theme: 'light', style: 'soft', styles: { month: 'soft', week: 'soft', week_parts: 'soft', agenda: 'soft', days: 'soft', today: 'soft', stars: 'soft' }, state: getState('hallway'), sockets: { display: 1, remote: 2 }, mqtt: 'connected', mqtt_error: null, monitor: null, pi_screen_backend: 'cec' },
      { id: 'kitchen', name: 'Kitchen', theme: 'dark', style: 'classic', styles: { month: 'classic', week: 'soft', week_parts: 'classic', agenda: 'classic', days: 'classic', today: 'classic', stars: 'classic' }, state: getState('kitchen'), sockets: { display: 0, remote: 0 }, mqtt: 'connecting', mqtt_error: 'connect ECONNREFUSED 10.0.0.2:1883', monitor: null, pi_screen_backend: null },
    ])
  })

  it('gives a display with a monitor block its monitor, with the service\'s last error, and one without it null', () => {
    const result = displayStatuses({
      displays: [
        { ...displays[0]!, monitor: { entity_id: 'media_player.hall_tv', wall_source: 'HDMI', power: true, track_input: false } },
        displays[1]!,
      ],
      getState,
      counts,
      mqtt: undefined,
      monitor: [{ display_id: 'hallway', entity_id: 'media_player.hall_tv', power: null, input: null, app: null, last_success_at: null, last_error: 'Home Assistant refused the access token' }],
    })

    expect(result.map(display => display.monitor)).toEqual([
      { entity_id: 'media_player.hall_tv', wall_source: 'HDMI', power: true, track_input: false, last_error: 'Home Assistant refused the access token' },
      null,
    ])
  })

  it('has no last error for a monitor the service has not started', () => {
    const [result] = displayStatuses({ displays: [{ ...displays[0]!, monitor: { entity_id: 'media_player.hall_tv', wall_source: 'HDMI', power: false, track_input: true } }], getState, counts, mqtt: undefined })

    expect(result!.monitor).toMatchObject({ power: false, last_error: null })
  })

  it('says off, with no error, when there is no MQTT bridge', () => {
    const result = displayStatuses({ displays, getState, counts, mqtt: undefined })

    expect(result.map(display => [display.mqtt, display.mqtt_error])).toEqual([['off', null], ['off', null]])
  })

  it('says off for a display the bridge has no connection for', () => {
    const result = displayStatuses({ displays, getState, counts, mqtt: [{ displayId: 'hallway', state: 'disconnected', lastError: 'Connection refused: Not authorized', screenBackend: null }] })

    expect(result.map(display => display.mqtt)).toEqual(['disconnected', 'off'])
  })
})

describe('connectionsStatus', () => {
  const CHECKED = new Date('2026-10-28T11:59:30Z')
  const links = (...states: MqttBridgeStatus['state'][]): MqttBridgeStatus[] => states.map((state, i) => ({ displayId: `display-${i}`, state, lastError: null, screenBackend: null }))

  it('reports both as off when neither is set up', () => {
    expect(connectionsStatus({ mqtt: undefined, bridge: undefined, displayCount: 2, homeassistant: undefined })).toEqual({
      mqtt: { configured: false, broker: null, discovery: false, connected: 0, total: 0 },
      homeassistant: { configured: false, state: 'off', error: null, checked_at: null },
    })
  })

  it('names the broker by scheme, host and port, and counts the connected displays', () => {
    const { mqtt } = connectionsStatus({ mqtt: { url: 'mqtt://mosquitto:1883', discovery: true }, bridge: links('connected', 'connecting', 'connected'), displayCount: 3, homeassistant: undefined })

    expect(mqtt).toEqual({ configured: true, broker: 'mqtt://mosquitto:1883', discovery: true, connected: 2, total: 3 })
  })

  it('leaves the port off when the URL has none, and keeps the scheme', () => {
    const { mqtt } = connectionsStatus({ mqtt: { url: 'mqtts://broker.example.com', discovery: false }, bridge: links('disconnected'), displayCount: 1, homeassistant: undefined })

    expect(mqtt).toMatchObject({ broker: 'mqtts://broker.example.com', discovery: false, connected: 0, total: 1 })
  })

  it('falls back to the number of displays when configured but the bridge is not there', () => {
    const { mqtt } = connectionsStatus({ mqtt: { url: 'mqtt://mosquitto:1883', discovery: true }, bridge: undefined, displayCount: 2, homeassistant: undefined })

    expect(mqtt).toMatchObject({ connected: 0, total: 2 })
  })

  it('reports Home Assistant as ok with when it was checked', () => {
    const { homeassistant } = connectionsStatus({ mqtt: undefined, bridge: undefined, displayCount: 1, homeassistant: { ok: true, checkedAt: CHECKED } })

    expect(homeassistant).toEqual({ configured: true, state: 'ok', error: null, checked_at: '2026-10-28T11:59:30.000Z' })
  })

  it('reports Home Assistant as error with why', () => {
    const { homeassistant } = connectionsStatus({ mqtt: undefined, bridge: undefined, displayCount: 1, homeassistant: { ok: false, error: 'Home Assistant refused the access token (HTTP 401)', checkedAt: CHECKED } })

    expect(homeassistant).toEqual({ configured: true, state: 'error', error: 'Home Assistant refused the access token (HTTP 401)', checked_at: '2026-10-28T11:59:30.000Z' })
  })
})

describe('discoveryProblem', () => {
  it('is null when MQTT is set up with discovery on', () => {
    expect(discoveryProblem({ discovery: true })).toBeNull()
  })

  it('says MQTT is not set up when there is no mqtt block', () => {
    expect(discoveryProblem(undefined)).toMatch(/^MQTT is not set up/)
  })

  it('says discovery is turned off when it is', () => {
    expect(discoveryProblem({ discovery: false })).toMatch(/discovery is turned off/)
  })
})

describe('photosStatus', () => {
  const API_KEY = 'immich-api-key-1234567890'
  const config = {
    interval_seconds: 45,
    match_orientation: false,
    landscape_only: true,
    cache_max_mb: 512,
    immich: { url: `http://immich.local:2283/reverse/proxy?token=${API_KEY}`, api_key: API_KEY, mode: 'albums' as const, album_ids: ['a'], random: { count: 200, person_ids: [] } },
    local: { path: '/photos' },
    unsplash: undefined,
    feeds: [],
  }
  const running = {
    providers: [
      { id: 'immich', source: 'immich' as const, name: 'Immich', photos: 120, kinds: { photo: 100, animation: 5, video: 15 }, cached: 40, last_success_at: '2026-10-28T11:55:00.000Z', last_error: null },
      { id: 'local', source: 'local' as const, name: 'Local folder', photos: 0, kinds: { photo: 0, animation: 0, video: 0 }, cached: 0, last_success_at: null, last_error: 'The folder does not exist' },
    ],
    cache_bytes: 300 * 1024 * 1024,
    cache_by_kind: { photo: 200 * 1024 * 1024, animation: 10 * 1024 * 1024, video: 90 * 1024 * 1024 },
    transcoding: { available: true, waiting: 3, current: { id: 'immich:v1', kind: 'video' as const, name: 'beach.mp4', feed: 'immich', feed_name: 'Immich' } },
    unplayable: [{ id: 'local:x.mp4', kind: 'video' as const, name: 'x.mp4', feed: 'local', feed_name: 'Local folder', reason: 'could not be read as a video' }],
    unplayable_count: 4,
  }

  // What the service says besides its providers, for a test that has none to report.
  const nothingMore = { cache_bytes: 0, cache_by_kind: { photo: 0, animation: 0, video: 0 }, transcoding: { available: false, waiting: 0, current: null }, unplayable: [], unplayable_count: 0 }

  it('says there is nothing to show when the config has no photos block', () => {
    expect(photosStatus({ config: undefined, status: undefined })).toEqual({ configured: false })
  })

  it('reports photos of the other shape as left out when either switch is on, and shown when neither is', () => {
    const matching = (changes: { match_orientation: boolean, landscape_only: boolean }) => photosStatus({ config: { ...config, ...changes }, status: running })

    expect(matching({ match_orientation: true, landscape_only: false })).toMatchObject({ match_orientation: true })
    expect(matching({ match_orientation: false, landscape_only: true })).toMatchObject({ match_orientation: true })
    expect(matching({ match_orientation: false, landscape_only: false })).toMatchObject({ match_orientation: false })
  })

  it('shows each source with its pool, cached count and last listing, and the cache against its cap', () => {
    expect(photosStatus({ config, status: running })).toEqual({
      configured: true,
      interval_seconds: 45,
      match_orientation: true,
      cache_bytes: 300 * 1024 * 1024,
      cache_max_bytes: 512 * 1024 * 1024,
      cache_by_kind: { photo: 200 * 1024 * 1024, animation: 10 * 1024 * 1024, video: 90 * 1024 * 1024 },
      transcoding: { available: true, waiting: 3, current: { id: 'immich:v1', kind: 'video', name: 'beach.mp4', feed: 'immich', feed_name: 'Immich' } },
      unplayable: [{ id: 'local:x.mp4', kind: 'video', name: 'x.mp4', feed: 'local', feed_name: 'Local folder', reason: 'could not be read as a video' }],
      unplayable_count: 4,
      google_ignored: false,
      providers: [
        { id: 'immich', source: 'immich', name: 'Immich', mode: 'albums', where: 'immich.local:2283', photos: 120, kinds: { photo: 100, animation: 5, video: 15 }, cached: 40, last_success_at: '2026-10-28T11:55:00.000Z', last_error: null },
        { id: 'local', source: 'local', name: 'Local folder', mode: null, where: '/photos', photos: 0, kinds: { photo: 0, animation: 0, video: 0 }, cached: 0, last_success_at: null, last_error: 'The folder does not exist' },
      ],
      feeds: [
        { id: 'immich', name: 'Immich', source: 'immich' },
        { id: 'local', name: 'Local folder', source: 'local' },
      ],
    })
  })

  it('appends the pools to the feeds, and shows no provider that was made for a pool\'s source', () => {
    const status = photosStatus({
      config,
      status: { providers: [...running.providers, { id: '~0123456789abcdef', source: 'unsplash' as const, name: 'Unsplash "lakes"', photos: 30, kinds: { photo: 30, animation: 0, video: 0 }, cached: 0, last_success_at: null, last_error: null }], ...nothingMore },
      pools: [{ id: 'holiday', name: 'Holiday' }, { id: 'pets', name: 'Pets' }],
    })

    expect(status).toMatchObject({
      feeds: [
        { id: 'immich', name: 'Immich', source: 'immich' },
        { id: 'local', name: 'Local folder', source: 'local' },
        { id: 'holiday', name: 'Holiday', source: null, pool: true },
        { id: 'pets', name: 'Pets', source: null, pool: true },
      ],
    })
    expect((status as { providers: { id: string }[] }).providers.map(provider => provider.id)).toEqual(['immich', 'local'])
  })

  it('lists Unsplash and the feeds, each with its own name, source and what it asks for, and never a key', () => {
    const unsplash = { access_key: 'unsplash-SECRET-key', query: 'landscape', content_filter: 'high' as const, count: 60, pick: 'random' as const, refresh_minutes: 60 }
    const feeds = [
      { id: 'mountains', name: 'Mountains', unsplash: { query: 'mountain lake' } },
      { id: 'garden', local: { path: '/photos/garden' } },
      { id: 'holidays', immich: { album_ids: ['b'] } },
      { id: 'art', unsplash: { collections: ['317099', '1234'] } },
      { id: 'wild', unsplash: { topics: ['nature'], pick: 'fixed' as const } },
    ]
    const status = photosStatus({
      config: { ...config, unsplash, feeds },
      status: { providers: [{ id: 'mountains', source: 'unsplash' as const, name: 'Mountains', photos: 60, kinds: { photo: 60, animation: 0, video: 0 }, cached: 3, last_success_at: '2026-10-28T11:00:00.000Z', last_error: null }], ...nothingMore },
    })

    expect(JSON.stringify(status)).not.toContain('unsplash-SECRET-key')
    expect(status).toMatchObject({
      feeds: [
        { id: 'immich', name: 'Immich', source: 'immich' },
        { id: 'local', name: 'Local folder', source: 'local' },
        { id: 'unsplash', name: 'Unsplash', source: 'unsplash' },
        { id: 'mountains', name: 'Mountains', source: 'unsplash' },
        { id: 'garden', name: 'garden', source: 'local' },
        { id: 'holidays', name: 'holidays', source: 'immich' },
        { id: 'art', name: 'art', source: 'unsplash' },
        { id: 'wild', name: 'wild', source: 'unsplash' },
      ],
    })
    const providers = (status as { providers: { id: string, mode: string | null, where: string | null, photos: number }[] }).providers
    expect(providers.map(({ id, mode, where }) => [id, mode, where])).toEqual([
      ['immich', 'albums', 'immich.local:2283'],
      ['local', null, '/photos'],
      ['unsplash', null, 'random: landscape'],
      ['mountains', null, 'random: mountain lake'],
      ['garden', null, '/photos/garden'],
      ['holidays', 'albums', 'immich.local:2283'],
      ['art', null, 'random: collections 317099, 1234'],
      ['wild', null, 'fixed: topics nature'],
    ])
    expect(providers.find(provider => provider.id === 'mountains')!.photos).toBe(60)
  })

  it('names Immich by its host and port alone: no scheme, path, query, credentials or API key', () => {
    const status = photosStatus({
      config: { ...config, immich: { ...config.immich, url: `https://user:${API_KEY}@immich.example.com/path?apikey=${API_KEY}` } },
      status: running,
    })

    expect(JSON.stringify(status)).not.toContain(API_KEY)
    expect(JSON.stringify(status)).not.toContain('user:')
    expect(status).toMatchObject({ providers: [{ id: 'immich', where: 'immich.example.com' }, { id: 'local' }] })
  })

  it('lists only the sources that are set up, Immich first', () => {
    const only = photosStatus({ config: { ...config, immich: undefined }, status: running })

    expect(only).toMatchObject({ configured: true, providers: [{ id: 'local', where: '/photos' }] })
  })

  it('shows zeros before the service has listed anything, or when it is not running', () => {
    const status = photosStatus({ config: { ...config, local: undefined }, status: undefined })

    expect(status).toMatchObject({
      cache_bytes: 0,
      cache_by_kind: { photo: 0, animation: 0, video: 0 },
      transcoding: { available: false, waiting: 0, current: null },
      unplayable: [],
      unplayable_count: 0,
      providers: [{ id: 'immich', photos: 0, kinds: { photo: 0, animation: 0, video: 0 }, cached: 0, last_success_at: null, last_error: null }],
    })
  })

  it('copies the items out by name: nothing else the service holds reaches the page', () => {
    const leaky = { id: 'local:x.mp4', kind: 'video' as const, name: 'x.mp4', feed: 'local', feed_name: 'Local folder', reason: 'took too long', path: '/secret/x.mp4', url: 'http://h/?key=K' }
    const status = photosStatus({ config, status: { ...running, unplayable: [leaky], transcoding: { available: true, waiting: 0, current: { ...leaky } } } })

    expect(JSON.stringify(status)).not.toContain('/secret')
    expect(JSON.stringify(status)).not.toContain('key=K')
    expect(status).toMatchObject({ unplayable: [{ reason: 'took too long' }], transcoding: { current: { id: 'local:x.mp4' } } })
  })

  it('notes a google block, which is accepted and ignored, without listing it as a source', () => {
    const status = photosStatus({ config: { ...config, google: { client_id: 'id.apps.googleusercontent.com', client_secret: 'google-secret' } }, status: running })

    expect(status).toMatchObject({ google_ignored: true })
    expect((status as { providers: { id: string }[] }).providers.map(provider => provider.id)).toEqual(['immich', 'local'])
    expect(JSON.stringify(status)).not.toContain('google-secret')
    expect(JSON.stringify(status)).not.toContain('apps.googleusercontent.com')
  })
})
