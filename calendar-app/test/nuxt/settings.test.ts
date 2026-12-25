import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises } from '@vue/test-utils'
import { mockNuxtImport, mountSuspended } from '@nuxt/test-utils/runtime'
import App from '~/app.vue'
import CalendarsPage from '~/pages/settings/calendars.vue'
import DisplaysPage from '~/pages/settings/displays.vue'
import PhotosPage from '~/pages/settings/photos.vue'
import SchedulesPage from '~/pages/settings/schedules.vue'
import HomeAssistantPage from '~/pages/settings/home-assistant.vue'
import PeoplePage from '~/pages/settings/people.vue'
import SystemPage from '~/pages/settings/system.vue'
import { displayStateSchema } from '../../shared/display'
import type { DisplayState } from '../../shared/display'
import { IMPORT_KINDS } from '../../shared/backup'
import type { ImportPreview } from '../../shared/backup'
import { PIN_ERRORS, PIN_HEADER } from '../../shared/remote'
import type { BehaviourSettings, CalendarStatus, ConnectionsStatus, DiscoveryResult, DisplayStatus, HomeAssistantFeatureSettings, PeopleStatus, PersonPreferences, PhotoProviderSettings, PhotoSourceSettings, PhotosSettingsStatus, PreferencesUpdate, SetupStatus } from '../../shared/settings'

// The settings pages against a pretend server: `$fetch` is replaced by one
// that answers as the real routes do (architecture §7.6, shared/settings.ts),
// and every request it gets is recorded. The looks are in test/visual/settings.spec.ts.

const { fetchMock } = vi.hoisted(() => ({ fetchMock: vi.fn() }))
mockNuxtImport('$fetch', () => fetchMock)

// Wed 28 Oct 2026, 09:41 in London.
const NOW = new Date('2026-10-28T09:41:00Z')

const mum = { id: 'mum', name: 'Mum', initial: 'M', colour: '#C67139' }
const household = { id: 'home', name: 'Household', initial: 'H', colour: '#D9A93F' }

const calendar = (changes: Partial<CalendarStatus> = {}): CalendarStatus => ({
  id: 'family',
  name: 'Family',
  person: household,
  icon: null,
  detect_people: true,
  detect_in: ['title', 'description'],
  source_type: 'ics',
  poll_seconds: 900,
  syncing: true,
  last_attempt_at: '2026-10-28T09:39:00Z',
  last_success_at: '2026-10-28T09:39:00Z',
  last_error: null,
  event_count: 124,
  fallbacks: [],
  ...changes,
})

const display = (changes: Partial<DisplayStatus> = {}): DisplayStatus => ({
  id: 'hallway',
  name: 'Hallway',
  theme: 'light',
  style: 'soft', styles: { month: 'soft', week: 'soft', week_parts: 'soft', agenda: 'soft', days: 'soft', today: 'soft', stars: 'soft' },
  state: displayStateSchema.parse({ view: 'agenda', brightness: 80 }),
  sockets: { display: 1, remote: 2 },
  mqtt: 'connected',
  mqtt_error: null,
  monitor: null,
  pi_screen_backend: null,
  ...changes,
})

const MB = 1024 * 1024

/** A provider whose `kinds` are all stills unless given, so a test that only says how many `photos` it has stays short. */
const provider = (changes: Partial<PhotoProviderSettings> = {}): PhotoProviderSettings => ({
  id: 'immich',
  source: 'immich',
  name: 'Immich',
  mode: 'albums',
  where: 'immich.local:2283',
  photos: 120,
  cached: 40,
  last_success_at: '2026-10-28T09:36:00Z',
  last_error: null,
  ...changes,
  kinds: changes.kinds ?? { photo: changes.photos ?? 120, animation: 0, video: 0 },
})

const photosStatus = (changes: Partial<Extract<PhotosSettingsStatus, { configured: true }>> = {}): PhotosSettingsStatus => ({
  configured: true,
  interval_seconds: 60,
  match_orientation: false,
  cache_bytes: 512 * MB,
  cache_max_bytes: 2048 * MB,
  cache_by_kind: { photo: 400 * MB, animation: 12 * MB, video: 100 * MB },
  transcoding: { available: true, waiting: 0, current: null },
  unplayable: [],
  unplayable_count: 0,
  providers: [provider(), provider({ id: 'local', source: 'local', name: 'Local folder', mode: null, where: '/photos', photos: 8, cached: 8 })],
  feeds: [{ id: 'immich', name: 'Immich', source: 'immich' }, { id: 'local', name: 'Local folder', source: 'local' }],
  google_ignored: false,
  ...changes,
})

const setupStatus = (changes: Partial<SetupStatus> = {}): SetupStatus => ({
  timezone: 'Europe/London',
  sync: { months_back: 12, months_ahead: 12 },
  remote_pin: true,
  displays: [{ id: 'hallway', name: 'Hallway' }, { id: 'kitchen', name: 'Kitchen' }],
  people: [{ ...mum, aliases: ['Mummy'] }],
  groups: [{ id: 'grown-ups', name: 'Grown-ups', aliases: [], people: ['mum'] }],
  homeassistant: { host: 'homeassistant.local:8123' },
  mqtt: { broker: 'mqtt://mosquitto:1883', client_id: 'wallcal', signs_in: true, discovery: true, discovery_prefix: 'homeassistant' },
  button: { single: 'next_view', double: 'toggle_photo', long: 'ha' },
  brightness_curve: [{ lux: 0, brightness: 30 }, { lux: 20, brightness: 60 }, { lux: 200, brightness: 100 }],
  weather: { entity_id: 'weather.home', poll_seconds: 600 },
  alarm: null,
  timers: { poll_seconds: 30, done_seconds: 60, entities: [{ entity_id: 'sensor.kitchen_speaker_timers', displays: ['kitchen'] }, { entity_id: 'timer.pasta', displays: null }] },
  photo_video: { max_seconds: 30, long: 'trim', loop_short: false, max_height: 1080 },
  cameras: [{ id: 'front_door', name: 'Front door', kind: 'video', where: 'go2rtc.local:1984/api/stream.mp4' }],
  triggers: [{
    id: 'doorbell',
    when: { kind: 'state', entity_ids: ['binary_sensor.front_doorbell'], from: null, to: ['on'] },
    displays: null,
    actions: [{ type: 'set_camera', camera: 'front_door', seconds: 120, wake: true }, { type: 'set_overlay', overlay: { text: 'Someone is at the door', ttl: 120 } }],
  }],
  ...changes,
})

const featureSettings = (changes: Partial<HomeAssistantFeatureSettings> = {}): HomeAssistantFeatureSettings => ({
  homeassistant: true,
  displays: [{ id: 'hallway', name: 'Hallway' }, { id: 'kitchen', name: 'Kitchen' }],
  weather: { entity_id: 'weather.home', poll_seconds: 600 },
  alarm: null,
  timers: { poll_seconds: 30, done_seconds: 60, entities: [{ entity_id: 'sensor.kitchen_speaker_timers', displays: ['kitchen'] }, { entity_id: 'timer.pasta', displays: null }] },
  cameras: [{ id: 'front_door', name: 'Front door', kind: 'auto', shown_as: 'video', where: 'go2rtc.local:1984/api/stream.mp4' }],
  triggers: [{
    id: 'doorbell',
    when: { entity_id: ['binary_sensor.front_doorbell'], to: ['on'] },
    actions: [{ type: 'set_camera', camera: 'front_door', seconds: 120, wake: true }, { type: 'set_overlay', overlay: { text: 'Someone is at the door', ttl: 120 } }],
  }],
  ...changes,
})

const photoSourceSettings = (changes: Partial<NonNullable<PhotoSourceSettings['photos']>> = {}, share: Partial<PhotoSourceSettings['share']> = {}): PhotoSourceSettings => ({
  photos: {
    interval_seconds: 60,
    match_orientation: false,
    cache_max_mb: 2048,
    video: { max_seconds: 60, long: 'trim', loop_short: false, max_height: 1080 },
    immich: {
      where: 'immich.local:2283',
      api_key: 'saved',
      mode: null,
      album_ids: ['b1f2'],
      random: { count: 200, person_ids: [], taken_after: null, taken_before: null },
      videos: false,
      live_photos: 'still',
      animations: true,
    },
    unsplash: null,
    local: { path: '/srv/photos', videos: false, animations: true },
    feeds: [{ id: 'family', name: 'Family', source: 'immich', immich: { album_ids: ['c3'], random: { count: 50 } } }],
    ...changes,
  },
  share: { enabled: true, hold_minutes: 5, keep_days: 90, max_mb: 2000, max_video_seconds: 120, ...share },
})

const behaviourSettings = (changes: Partial<BehaviourSettings> = {}): BehaviourSettings => ({
  timezone: 'Europe/London',
  timezone_override: null,
  sync: { months_back: 12, months_ahead: 12 },
  button: { single: 'next_view', double: 'toggle_photo', long: 'ha' },
  brightness_curve: [{ lux: 0, brightness: 30 }, { lux: 20, brightness: 60 }, { lux: 200, brightness: 100 }],
  mqtt: true,
  ...changes,
})

const connections = (changes: { mqtt?: Partial<ConnectionsStatus['mqtt']>, homeassistant?: Partial<ConnectionsStatus['homeassistant']> } = {}): ConnectionsStatus => ({
  mqtt: { configured: true, broker: 'mqtt://mosquitto:1883', discovery: true, connected: 2, total: 2, ...changes.mqtt },
  homeassistant: { configured: false, state: 'off', error: null, checked_at: null, ...changes.homeassistant },
})

// What the pretend server holds, and what it was asked.
let calendars: CalendarStatus[]
let displays: DisplayStatus[]
let status: ConnectionsStatus
let photos: PhotosSettingsStatus
let setup: SetupStatus
let features: HomeAssistantFeatureSettings
let behaviour: BehaviourSettings
let photoSources: PhotoSourceSettings
/** Whether reading the photo settings fails. */
let photoSourcesFail = false
/** The bodies of the feature and behaviour writes, by method and address. */
let sent: { method: string, url: string, body: unknown }[]
/** What the pretend server answers a feature or behaviour write with; by default the settings as they are, as if saved. */
let featureWrite: (method: string, url: string, body: unknown) => unknown
let schedules: { id: string, name: string, entries: unknown[] }[]
let people: PeopleStatus
let pin: string | null
let lockedOut: boolean
let unreachable: boolean
let requests: { method: string, url: string, pin: string | null }[]
let discovery: () => DiscoveryResult
let refreshed: () => void
/** Held, like `holdRefresh`, for the Photos tab's refresh. */
let holdPhotosRefresh: Promise<void> | null
/** Holds /api/refresh's answer until it is let go, for a test that looks at the page meanwhile. */
let holdRefresh: Promise<void> | null

/** A failed request as `$fetch` throws it: the status, and the body the server's errors carry. */
function refusal(code: number, message: string) {
  return Object.assign(new Error(`${code}`), { statusCode: code, data: { statusCode: code, message } })
}

interface Options { method?: string, headers?: Record<string, string>, body?: unknown }

/** The pretend server's save of a person's colour or initial, as the real route does it (keys only, no checks beyond the colour's form). */
function savePerson(id: string, body: PreferencesUpdate<PersonPreferences>): PeopleStatus {
  const entry = people.people.find(person => person.id === id)
  if (!entry) throw refusal(404, `Unknown person "${id}"`)
  if (body.set.colour !== undefined && !/^#[0-9a-fA-F]{6}$/.test(body.set.colour)) {
    throw Object.assign(refusal(400, 'Preferences not saved: colour must be a colour like "#C67139"'), { data: { statusCode: 400, message: 'Preferences not saved', data: { fields: { colour: 'must be a colour like "#C67139"' } } } })
  }
  entry.values = { ...entry.values, ...body.set }
  if (body.set.name !== undefined) entry.name = body.set.name
  return structuredClone(people)
}

async function server(url: string, options: Options = {}) {
  const method = options.method ?? 'GET'
  const sentPin = options.headers?.[PIN_HEADER] ?? null
  requests.push({ method, url, pin: sentPin })
  if (unreachable) throw new TypeError('Failed to fetch')

  // Reads are open; every write needs the PIN, if there is one.
  if (method === 'GET') {
    if (url === '/api/settings/calendars') return structuredClone(calendars)
    if (url === '/api/settings/displays') return structuredClone(displays)
    if (url === '/api/settings/connections') return structuredClone(status)
    if (url === '/api/settings/photos') return structuredClone(photos)
    if (url === '/api/settings/setup') return structuredClone(setup)
    if (url === '/api/settings/home-assistant-settings') return structuredClone(features)
    if (url === '/api/settings/behaviour-settings') return structuredClone(behaviour)
    if (url === '/api/settings/photo-settings') {
      if (photoSourcesFail) throw refusal(500, 'boom')
      return structuredClone(photoSources)
    }
    if (url === '/api/settings/connection-settings') return { homeassistant: { url: 'http://homeassistant.local:8123', token: 'saved' }, mqtt: { url: 'mqtt://mosquitto:1883', username: 'saved', password: 'saved', client_id: 'wallcal', discovery: true, discovery_prefix: 'homeassistant' }, pin: 'saved' }
    if (url === '/api/settings/people') return structuredClone(people)
    if (url === '/api/photo-pools') return { configured: true, unsplash_available: false, immich_available: true, immich_media: { videos: false, live_photos: 'still', animations: true }, feeds: structuredClone(photos.configured ? photos.feeds : []), pools: [] }
    if (url === '/api/special-days' || url === '/api/special-day-scenes' || url === '/api/layouts') return []
    if (url === '/api/schedules') return structuredClone(schedules)
    if (url === '/api/displays') return [{ id: 'hallway', name: 'Hallway', theme: 'light', highlight_font: 'caprasimo', style: 'soft', styles: { month: 'soft', week: 'soft', week_parts: 'soft', agenda: 'soft', days: 'soft', today: 'soft', stars: 'soft' }, week_start: 'monday', timezone: 'Europe/London' }]
    throw refusal(404, `Not found: ${url}`)
  }
  if (url === '/api/remote/pin') {
    if (lockedOut) throw refusal(429, PIN_ERRORS.locked)
    if (sentPin !== pin) throw refusal(401, PIN_ERRORS.wrong)
    return undefined
  }
  if (lockedOut) throw refusal(429, PIN_ERRORS.locked)
  if (pin !== null && sentPin === null) throw refusal(401, PIN_ERRORS.missing)
  if (pin !== null && sentPin !== pin) throw refusal(401, PIN_ERRORS.wrong)
  if (url === '/api/refresh') {
    await holdRefresh
    refreshed()
    return { calendars: [] }
  }
  if (url === '/api/settings/discovery') return discovery()
  if (method === 'PUT' && url.startsWith('/api/settings/people/')) return savePerson(decodeURIComponent(url.slice('/api/settings/people/'.length)), options.body as PreferencesUpdate<PersonPreferences>)
  if (/^\/api\/settings\/(general|button|brightness-curve|weather|alarm|timers|cameras|triggers|share)(\/|$)/.test(url) || /^\/api\/settings\/photos(\/(immich|unsplash|local|feeds)(\/|$)|$)/.test(url)) {
    // As JSON, as it would go over the wire (a form's draft may be reactive).
    sent.push({ method, url, body: options.body === undefined ? undefined : JSON.parse(JSON.stringify(options.body)) })
    return featureWrite(method, url, options.body)
  }
  if (url === '/api/settings/export') {
    sent.push({ method, url, body: options.body === undefined ? undefined : JSON.parse(JSON.stringify(options.body)) })
    return new Blob(['zip'], { type: 'application/zip' })
  }
  if (url === '/api/settings/import') {
    const form = options.body as FormData
    const fields = Object.fromEntries([...form.entries()].map(([name, value]) => [name, typeof value === 'string' ? value : `file:${(value as File).name}`]))
    sent.push({ method, url, body: fields })
    const given = JSON.parse(String(fields.secrets)) as Record<string, string>
    const preview: ImportPreview = {
      source: 'backup',
      mode: fields.mode as ImportPreview['mode'],
      exported_at: '2026-12-19T10:00:00.000Z',
      changes: Object.fromEntries(IMPORT_KINDS.map(kind => [kind, { added: [], changed: [], removed: [] }])) as unknown as ImportPreview['changes'],
      missing_secrets: given.homeassistant_token ? [] : ['homeassistant_token'],
      problems: [],
      applied: fields.apply === 'true',
      pi_settings: [{ display_id: 'hallway', count: 3, outcome: fields.apply === 'true' ? 'offline' : null, message: null }],
    }
    preview.changes.layouts = { added: ['Kitchen'], changed: [], removed: ['Study'] }
    preview.changes.art = { added: ['a.webp', 'b.svg'], changed: [], removed: [] }
    return preview
  }
  if (url === '/api/settings/photos/refresh') {
    if (!photos.configured) throw refusal(409, 'Photos are not set up: add a photos block to the config')
    await holdPhotosRefresh
    refreshed()
    return structuredClone(photos)
  }
  throw refusal(404, `Not found: ${url}`)
}

const writes = () => requests.filter(request => request.method === 'POST' && request.url !== '/api/remote/pin')
const gets = (url: string) => requests.filter(request => request.method === 'GET' && request.url === url)

// Every page polls, so one left mounted would go on asking (and listening for the tab) through the next test.
const mounted: { unmount: () => void }[] = []

/** Mounts a tab's page on its own, or the whole app (the shell, with its tab's page in it) when given `App`. */
async function mountAt(page: Parameters<typeof mountSuspended>[0], route: string) {
  const wrapper = await mountSuspended(page, { route })
  mounted.push(wrapper)
  await flushPromises()
  return wrapper
}

beforeEach(() => {
  fetchMock.mockImplementation(server)
  vi.useFakeTimers({ toFake: ['Date'], now: NOW })
  calendars = [calendar()]
  displays = [display()]
  status = connections()
  photos = photosStatus()
  setup = setupStatus()
  features = featureSettings()
  behaviour = behaviourSettings()
  photoSources = photoSourceSettings()
  photoSourcesFail = false
  sent = []
  featureWrite = (_method, url) => structuredClone(['/api/settings/general', '/api/settings/button', '/api/settings/brightness-curve'].includes(url)
    ? behaviour
    : url === '/api/settings/share' || url.startsWith('/api/settings/photos') ? photoSources : features)
  schedules = [{ id: 'kitchen-week', name: 'Kitchen week', entries: [{ days: ['mon', 'tue', 'wed', 'thu', 'fri'], from: '06:30', to: '08:30', action: { type: 'playlist', steps: [{ view: 'agenda', seconds: 120 }, { view: 'month', seconds: 180 }] } }] }]
  people = { people: [
    { id: 'mum', name: 'Mum', values: { name: 'Mum', aliases: ['Mummy'], colour: '#C67139', initial: 'M' } },
    { id: 'theo', name: 'Theo', values: { name: 'Theo', aliases: [], colour: '#5F94C4', initial: 'T' } },
  ], groups: [{ id: 'grown-ups', name: 'Grown-ups', aliases: [], people: ['mum'] }] }
  pin = null
  lockedOut = false
  unreachable = false
  requests = []
  discovery = () => ({ republished: ['hallway'] })
  refreshed = () => {}
  holdRefresh = null
  holdPhotosRefresh = null
  localStorage.clear()
})

afterEach(() => {
  for (const wrapper of mounted.splice(0)) wrapper.unmount()
  vi.useRealTimers()
  vi.restoreAllMocks()
})

describe('the settings shell', () => {
  it.each([
    ['/settings/calendars', 'Calendars'],
    ['/settings/photos', 'Photos'],
    ['/settings/special-days', 'Special days'],
    ['/settings/schedules', 'Schedules'],
    ['/settings/displays', 'Displays'],
    ['/settings/people', 'People'],
    ['/settings/home-assistant', 'Home Assistant'],
    ['/settings/system', 'System'],
  ])('shows the nine tabs, with the one for %s marked as the current page', async (route, active) => {
    const wrapper = await mountAt(App, route)

    expect(wrapper.find('h1').text()).toBe('Settings')
    const tabs = wrapper.findAll('nav a')
    expect(tabs.map(tab => tab.text())).toEqual(['Calendars', 'People', 'Photos', 'Special days', 'Layouts', 'Schedules', 'Displays', 'Home Assistant', 'System'])
    expect(tabs.filter(tab => tab.attributes('aria-current') === 'page').map(tab => tab.text())).toEqual([active])
    expect(tabs.map(tab => tab.attributes('href'))).toEqual(['/settings/calendars', '/settings/people', '/settings/photos', '/settings/special-days', '/settings/layouts', '/settings/schedules', '/settings/displays', '/settings/home-assistant', '/settings/system'])
  })

  it('shows the tab\'s page below the tabs', async () => {
    const photos = await mountAt(App, '/settings/photos')
    expect(photos.find('[data-testid="cache-card"]').exists()).toBe(true)
    expect(photos.findAll('[data-provider]').map(card => card.attributes('data-provider'))).toEqual(['immich', 'local', 'family'])

    const days = await mountAt(App, '/settings/special-days')
    expect(days.find('[data-testid="special-days-page"]').exists()).toBe(true)
    expect(days.find('[data-testid="special-days-list"]').exists()).toBe(true)
    expect(days.find('[data-testid="list-empty"]').text()).toBe('No special days yet.')

    const calendarsTab = await mountAt(App, '/settings/calendars')
    expect(calendarsTab.findAll('[data-testid="calendar-card"]')).toHaveLength(1)
  })

  it('shows the Schedules tab\'s page, with the library, below the tabs', async () => {
    const wrapper = await mountAt(App, '/settings/schedules')

    expect(wrapper.find('[data-testid="schedules-page"]').exists()).toBe(true)
    expect(wrapper.find('[data-testid="schedules-manager"]').exists()).toBe(true)
    expect(wrapper.findAll('[data-testid="schedule-row"]').map(row => row.attributes('data-id'))).toEqual(['kitchen-week'])
    expect((wrapper.find('[data-testid="schedule-name"]').element as HTMLInputElement).value).toBe('Kitchen week')
    expect(wrapper.find('nav a[aria-current="page"]').text()).toBe('Schedules')
    expect(gets('/api/schedules')).toHaveLength(1)
  })

  it('mounts the Schedules page on its own, with its intro', async () => {
    const wrapper = await mountAt(SchedulesPage, '/settings/schedules')

    expect(wrapper.find('[data-testid="schedules-page"]').text()).toContain('Choose which schedule a display runs on the Displays tab.')
    expect(wrapper.findAll('[data-testid="schedule-row"]')).toHaveLength(1)
  })

  it.each([
    ['/settings/setup', '/settings/system'],
    ['/settings/stars', '/settings/people'],
    ['/settings/tiles', '/settings/layouts'],
  ])('sends the old address %s to %s', async (old, tab) => {
    await mountAt(App, old)

    expect(useRouter().currentRoute.value.path).toBe(tab)
  })

  it('opens /settings on the Calendars tab', async () => {
    const wrapper = await mountAt(App, '/settings')

    expect(useRouter().currentRoute.value.path).toBe('/settings/calendars')
    expect(wrapper.find('nav a[aria-current="page"]').text()).toBe('Calendars')
  })

  it('paints <html> with the theme\'s colours, following the device', async () => {
    await mountAt(App, '/settings/calendars')

    expect(document.documentElement.getAttribute('data-settings')).toBe('light')
    expect(document.documentElement.style.getPropertyValue('--bg')).toBe('var(--color-bg)')
  })

  describe('the connection chips', () => {
    // The chip's name, then its state, as it reads on the page.
    const read = (chip: ReturnType<Awaited<ReturnType<typeof mountAt>>['find']>) => `${chip.find('.name').text()} ${chip.find('.state').text()}`
    const chips = (wrapper: Awaited<ReturnType<typeof mountAt>>) => ({
      mqtt: read(wrapper.find('[data-testid="chip-mqtt"]')),
      homeAssistant: read(wrapper.find('[data-testid="chip-homeassistant"]')),
    })

    it('says everything is connected, with Home Assistant not set up', async () => {
      const wrapper = await mountAt(App, '/settings/photos')

      expect(chips(wrapper)).toEqual({ mqtt: 'MQTT Connected', homeAssistant: 'Home Assistant Not set up' })
    })

    it('counts the displays when only some are connected', async () => {
      status = connections({ mqtt: { connected: 1 } })
      const wrapper = await mountAt(App, '/settings/photos')

      expect(chips(wrapper).mqtt).toBe('MQTT 1 of 2 connected')
    })

    it('says Disconnected, and Off with no MQTT in the config', async () => {
      status = connections({ mqtt: { connected: 0 } })
      expect(chips(await mountAt(App, '/settings/photos')).mqtt).toBe('MQTT Disconnected')

      status = connections({ mqtt: { configured: false, broker: null, discovery: false, connected: 0, total: 0 } })
      expect(chips(await mountAt(App, '/settings/photos')).mqtt).toBe('MQTT Off')
    })

    it('says why Home Assistant is unreachable, under the chip and as its tooltip', async () => {
      status = connections({ homeassistant: { configured: true, state: 'error', error: 'Home Assistant refused the token', checked_at: '2026-10-28T09:40:00Z' } })
      const wrapper = await mountAt(App, '/settings/photos')
      const chip = wrapper.find('[data-testid="chip-homeassistant"]')

      expect(chip.find('.state').text()).toBe('Unreachable')
      expect(chip.find('.detail').text()).toBe('Home Assistant refused the token')
      expect(chip.attributes('title')).toBe('Home Assistant refused the token')
    })

    it('says Unknown when the server can\'t be asked', async () => {
      unreachable = true
      const wrapper = await mountAt(App, '/settings/photos')

      expect(chips(wrapper)).toEqual({ mqtt: 'MQTT Unknown', homeAssistant: 'Home Assistant Unknown' })
    })
  })
})

describe('the Calendars tab', () => {
  const card = (wrapper: Awaited<ReturnType<typeof mountAt>>, id = 'family') => wrapper.find(`[data-calendar="${id}"]`)
  const text = (wrapper: Awaited<ReturnType<typeof mountAt>>, testid: string, id = 'family') => card(wrapper, id).find(`[data-testid="${testid}"]`).text()

  it('shows a calendar\'s name, source, default person, detection, interval, last sync and events', async () => {
    const wrapper = await mountAt(CalendarsPage, '/settings/calendars')

    expect(text(wrapper, 'calendar-name')).toBe('Family')
    expect(text(wrapper, 'calendar-source')).toBe('ICS feed')
    expect(card(wrapper).find('.person-name').text()).toBe('Household')
    expect(card(wrapper).find('.person-role').text()).toBe('Default person')
    expect(text(wrapper, 'calendar-detection')).toBe('Title and description')
    expect(text(wrapper, 'calendar-poll')).toBe('Every 15 minutes')
    expect(text(wrapper, 'calendar-last-sync')).toBe('2 minutes ago')
    expect(card(wrapper).find('[data-testid="calendar-last-sync"]').attributes('title')).toBe('Wed 28 Oct 2026, 09:39')
    expect(text(wrapper, 'calendar-events')).toBe('124')
    expect(card(wrapper).find('[data-testid="calendar-error"]').exists()).toBe(false)
  })

  it('gives the default person a badge in their colour', async () => {
    const wrapper = await mountAt(CalendarsPage, '/settings/calendars')

    expect(card(wrapper).find('.badge').attributes('style')).toContain('background: #D9A93F')
    expect(card(wrapper).find('.badge').text()).toBe('H')
  })

  it('shows the last error in an alert, with when it was tried', async () => {
    calendars = [calendar({ id: 'bins', name: 'Bins', source_type: 'homeassistant', person: mum, last_error: 'Home Assistant refused the token', last_success_at: null, last_attempt_at: '2026-10-28T09:36:00Z' })]
    const wrapper = await mountAt(CalendarsPage, '/settings/calendars')

    const error = card(wrapper, 'bins').find('[data-testid="calendar-error"]')
    expect(error.attributes('role')).toBe('alert')
    expect(error.find('.error-title').text()).toBe('Last sync failed · 5 minutes ago')
    expect(error.find('.error-message').text()).toBe('Home Assistant refused the token')
    expect(text(wrapper, 'calendar-source', 'bins')).toBe('Home Assistant')
    expect(text(wrapper, 'calendar-last-sync', 'bins')).toBe('Never')
    expect(card(wrapper, 'bins').find('[data-testid="calendar-last-sync"]').attributes('title')).toBeUndefined()
  })

  it('says why a source with no sync has no sync time', async () => {
    calendars = [calendar({ syncing: false, last_attempt_at: null, last_success_at: null })]
    const wrapper = await mountAt(CalendarsPage, '/settings/calendars')

    expect(text(wrapper, 'calendar-last-sync')).toBe('Not synced: this source type has no sync yet')
    expect(text(wrapper, 'calendar-poll')).toBe('Not polled')
  })

  it('lists what fell back to the default person, with its day and how often', async () => {
    calendars = [calendar({
      fallbacks: [
        { title: 'Parents\' evening', start: '2026-10-28T17:00:00Z', all_day: false, start_date: null, occurrences: 1 },
        { title: 'Bin day', start: '2026-10-29T00:00:00Z', all_day: true, start_date: '2026-10-29', occurrences: 1 },
        { title: 'Violin', start: '2026-10-31T10:00:00Z', all_day: false, start_date: null, occurrences: 4 },
      ],
    })]
    const wrapper = await mountAt(CalendarsPage, '/settings/calendars')

    expect(card(wrapper).find('.subhead').text()).toBe('Fell back to Household')
    const rows = card(wrapper).findAll('[data-testid="fallback"]').map(row => [row.find('.row-title').text(), row.find('.row-date').text()])
    expect(rows).toEqual([
      ['Parents\' evening', 'Today'],
      ['Bin day', 'Tomorrow'],
      ['Violin', 'Sat 31 Oct · 4 times'],
    ])
    expect(card(wrapper).find('[data-testid="no-fallbacks"]').exists()).toBe(false)
  })

  it('says so when every recent event matched', async () => {
    const wrapper = await mountAt(CalendarsPage, '/settings/calendars')

    expect(text(wrapper, 'no-fallbacks')).toBe('Every recent event matched a name or a rule.')
  })

  it('says every event goes to the default person when detection is off, and lists nothing', async () => {
    calendars = [calendar({ id: 'dad', name: 'Dad\'s work', person: { id: 'dad', name: 'Dad', initial: 'D', colour: '#7A8A5E' }, detect_people: false })]
    const wrapper = await mountAt(CalendarsPage, '/settings/calendars')

    expect(text(wrapper, 'calendar-detection', 'dad')).toBe('Off')
    expect(text(wrapper, 'calendar-detection-off', 'dad')).toBe('Name detection is off, so every event goes to Dad.')
    expect(card(wrapper, 'dad').find('[data-testid="calendar-fallbacks"]').exists()).toBe(false)
  })

  it('says how a name is looked for', async () => {
    calendars = [calendar({ detect_people: 'anywhere', detect_in: ['description'] })]
    const wrapper = await mountAt(CalendarsPage, '/settings/calendars')

    expect(text(wrapper, 'calendar-detection')).toBe('Anywhere in description')
  })

  it('says so when there are no calendars', async () => {
    calendars = []
    const wrapper = await mountAt(CalendarsPage, '/settings/calendars')

    expect(wrapper.find('[data-testid="no-calendars"]').exists()).toBe(true)
  })

  describe('Refresh now', () => {
    it('posts to /api/refresh, says it is working, then reloads the list', async () => {
      const wrapper = await mountAt(CalendarsPage, '/settings/calendars')
      expect(wrapper.find('[data-testid="refresh"]').text()).toBe('Refresh now')
      expect(text(wrapper, 'calendar-events')).toBe('124')

      // The server takes its time: hold the answer until the test lets it go.
      let finish = () => {}
      holdRefresh = new Promise<void>((resolve) => {
        finish = resolve
      })
      refreshed = () => {
        calendars = [calendar({ event_count: 130, last_success_at: '2026-10-28T09:41:00Z' })]
      }
      const readsBefore = gets('/api/settings/calendars').length

      await wrapper.find('[data-testid="refresh"]').trigger('click')
      await flushPromises()

      expect(wrapper.find('[data-testid="refresh"]').text()).toBe('Refreshing…')
      expect(wrapper.find('[data-testid="refresh"]').attributes('disabled')).toBeDefined()
      expect(writes()).toEqual([{ method: 'POST', url: '/api/refresh', pin: null }])

      finish()
      await flushPromises()

      expect(wrapper.find('[data-testid="refresh"]').text()).toBe('Refresh now')
      expect(gets('/api/settings/calendars').length).toBe(readsBefore + 1)
      expect(text(wrapper, 'calendar-events')).toBe('130')
      expect(text(wrapper, 'calendar-last-sync')).toBe('Just now')
    })

    it('says so inline when it can\'t be done, and the button works again', async () => {
      const wrapper = await mountAt(CalendarsPage, '/settings/calendars')
      fetchMock.mockImplementation(async (url: string, options: Options) => {
        if (url === '/api/refresh') throw refusal(500, 'boom')
        return server(url, options)
      })

      await wrapper.find('[data-testid="refresh"]').trigger('click')
      await flushPromises()

      expect(wrapper.find('[data-testid="refresh-error"]').text()).toBe('The server couldn\'t refresh the calendars')
      expect(wrapper.find('[data-testid="refresh"]').attributes('disabled')).toBeUndefined()
      expect(wrapper.find('[data-testid="pin-dialog"]').exists()).toBe(false)
    })

    it('says the server can\'t be reached, when it can\'t', async () => {
      const wrapper = await mountAt(CalendarsPage, '/settings/calendars')
      unreachable = true

      await wrapper.find('[data-testid="refresh"]').trigger('click')
      await flushPromises()

      expect(wrapper.find('[data-testid="refresh-error"]').text()).toBe('Couldn\'t reach the server')
    })
  })
})

describe('the Displays tab', () => {
  const card = (wrapper: Awaited<ReturnType<typeof mountAt>>, id = 'hallway') => wrapper.find(`[data-display="${id}"]`)
  const text = (wrapper: Awaited<ReturnType<typeof mountAt>>, testid: string, id = 'hallway') => card(wrapper, id).find(`[data-testid="${testid}"]`).text()

  describe('Open on another device', () => {
    afterEach(() => {
      vi.unstubAllGlobals()
    })

    const visit = (origin: string) => {
      const { protocol, hostname } = new URL(origin)
      vi.stubGlobal('location', { origin, protocol, hostname, href: `${origin}/settings/displays` })
    }

    it('links to the display on this address and draws it as a QR code', async () => {
      visit('http://localhost:3000')
      const wrapper = await mountAt(DisplaysPage, '/settings/displays')

      const link = card(wrapper).find('[data-testid="display-link"]')
      expect(link.attributes('href')).toBe('http://localhost:3000/display?id=hallway')
      expect(link.text()).toBe('http://localhost:3000/display?id=hallway')
      expect(link.attributes('target')).toBe('_blank')

      const qr = card(wrapper).find('[data-testid="display-qr"]')
      expect(qr.attributes('alt')).toBe('QR code for the Hallway display\'s link')
      const svg = decodeURIComponent(qr.attributes('src')!.replace('data:image/svg+xml,', ''))
      expect(svg).toMatch(/^<svg /)
      expect(svg).toContain('<path')
    })

    it('has a code for each display, each for its own link', async () => {
      visit('http://localhost:3000')
      displays = [display(), display({ id: 'kitchen', name: 'Kitchen' })]
      const wrapper = await mountAt(DisplaysPage, '/settings/displays')

      expect(card(wrapper, 'kitchen').find('[data-testid="display-link"]').attributes('href')).toBe('http://localhost:3000/display?id=kitchen')
      expect(card(wrapper, 'kitchen').find('[data-testid="display-qr"]').attributes('src'))
        .not.toBe(card(wrapper).find('[data-testid="display-qr"]').attributes('src'))
    })

    it('says that installing needs HTTPS over plain HTTP to another host', async () => {
      visit('http://192.168.1.20:3000')
      const wrapper = await mountAt(DisplaysPage, '/settings/displays')

      expect(card(wrapper).find('[data-testid="display-install-note"]').text()).toMatch(/needs HTTPS/)
      expect(card(wrapper).find('[data-testid="display-link"]').attributes('href')).toBe('http://192.168.1.20:3000/display?id=hallway')
    })

    it.each(['http://localhost:3000', 'https://wall.example.com'])('has no such note on %s', async (origin) => {
      visit(origin)
      const wrapper = await mountAt(DisplaysPage, '/settings/displays')

      expect(card(wrapper).find('[data-testid="display-install-note"]').exists()).toBe(false)
    })
  })

  describe('the Monitor line', () => {
    const monitor = { entity_id: 'media_player.hall_tv', wall_source: 'HDMI', power: true, track_input: true, last_error: null }

    it('has none for a display without a monitor block', async () => {
      displays = [display({ pi_screen_backend: 'cec' })]
      const wrapper = await mountAt(DisplaysPage, '/settings/displays')

      expect(card(wrapper).find('[data-testid="display-monitor"]').exists()).toBe(false)
      expect(card(wrapper).find('[data-testid="display-monitor-warning"]').exists()).toBe(false)
    })

    it('says which entity, which source is the Pi and what the power does', async () => {
      displays = [display({ monitor })]
      const wrapper = await mountAt(DisplaysPage, '/settings/displays')

      expect(text(wrapper, 'display-monitor-line')).toBe('Monitor: media_player.hall_tv through Home Assistant, the Pi is HDMI, power with the screen')
      expect(card(wrapper).find('[data-testid="display-monitor-error"]').exists()).toBe(false)
      expect(card(wrapper).find('[data-testid="display-monitor-warning"]').exists()).toBe(false)
    })

    it('says when the power is left alone and the input is not tracked', async () => {
      displays = [display({ monitor: { ...monitor, power: false, track_input: false } })]
      const wrapper = await mountAt(DisplaysPage, '/settings/displays')

      expect(text(wrapper, 'display-monitor-line')).toBe('Monitor: media_player.hall_tv through Home Assistant, the Pi is HDMI, power left alone, input not tracked')
    })

    it('shows the last error', async () => {
      displays = [display({ monitor: { ...monitor, last_error: 'Home Assistant refused the access token' } })]
      const wrapper = await mountAt(DisplaysPage, '/settings/displays')

      expect(text(wrapper, 'display-monitor-error')).toBe('Home Assistant refused the access token')
    })

    it('warns when the agent uses CEC and the monitor power is on', async () => {
      displays = [display({ monitor, pi_screen_backend: 'cec' })]
      const wrapper = await mountAt(DisplaysPage, '/settings/displays')

      expect(text(wrapper, 'display-monitor-warning')).toBe('The Pi agent turns the monitor on and off over CEC, and so does Home Assistant: turn one off.')
    })

    it.each([
      ['black with power', { ...monitor }, 'black'],
      ['cec without power', { ...monitor, power: false }, 'cec'],
      ['no back end said', { ...monitor }, null],
    ] as const)('does not warn for %s', async (_name, changed, backend) => {
      displays = [display({ monitor: changed, pi_screen_backend: backend })]
      const wrapper = await mountAt(DisplaysPage, '/settings/displays')

      expect(card(wrapper).find('[data-testid="display-monitor-warning"]').exists()).toBe(false)
    })
  })

  it('shows each display\'s connections and what is on the wall', async () => {
    const wrapper = await mountAt(DisplaysPage, '/settings/displays')

    expect(text(wrapper, 'display-name')).toBe('Hallway')
    expect(text(wrapper, 'display-id')).toBe('hallway')
    expect(card(wrapper).find('.meta').text()).toBe('hallway Light theme · Soft style')
    expect(text(wrapper, 'display-wall')).toBe('Connected')
    expect(text(wrapper, 'display-remotes')).toBe('2 connected')
    expect(text(wrapper, 'display-mqtt')).toBe('Connected')
    expect(text(wrapper, 'display-view')).toBe('Agenda')
    expect(text(wrapper, 'display-screen')).toBe('On')
    expect(text(wrapper, 'display-brightness')).toBe('80%')
    expect(text(wrapper, 'display-month')).toBe('This month')
    expect(text(wrapper, 'display-photos')).toBe('Immich')
    expect(card(wrapper).find('[data-testid="display-overlay"]').exists()).toBe(false)
  })

  it('shows a display that is not connected, with the MQTT error, and a pinned month', async () => {
    displays = [display({
      id: 'kitchen',
      name: 'Kitchen',
      theme: 'dark',
      state: displayStateSchema.parse({ view: 'month', month: '2026-11', screen: 'off', photo_source: 'google' }),
      sockets: { display: 0, remote: 0 },
      mqtt: 'disconnected',
      mqtt_error: 'Connection refused',
    })]
    const wrapper = await mountAt(DisplaysPage, '/settings/displays')

    expect(text(wrapper, 'display-wall', 'kitchen')).toBe('Not connected')
    expect(text(wrapper, 'display-remotes', 'kitchen')).toBe('None connected')
    expect(card(wrapper, 'kitchen').find('[data-testid="display-mqtt"] .state').text()).toBe('Disconnected')
    expect(card(wrapper, 'kitchen').find('[data-testid="display-mqtt"] .detail').text()).toBe('Connection refused')
    expect(text(wrapper, 'display-screen', 'kitchen')).toBe('Off (standby)')
    expect(text(wrapper, 'display-month', 'kitchen')).toBe('November 2026')
    expect(text(wrapper, 'display-photos', 'kitchen')).toBe('Google Photos')
  })

  it('shows the message on the wall while it is showing, and not after it has run out', async () => {
    const overlay = (until: string | null): DisplayState['overlay'] => ({ text: 'Bins out tonight', icon: 'trash', until })
    displays = [display({ state: displayStateSchema.parse({ overlay: overlay('2026-10-28T14:30:00Z') }) })]
    let wrapper = await mountAt(DisplaysPage, '/settings/displays')
    expect(card(wrapper).find('.message-label').text()).toBe('Message on the wall')
    expect(text(wrapper, 'display-overlay')).toContain('Bins out tonight')

    displays = [display({ state: displayStateSchema.parse({ overlay: overlay('2026-10-28T09:00:00Z') }) })]
    wrapper = await mountAt(DisplaysPage, '/settings/displays')
    expect(card(wrapper).find('[data-testid="display-overlay"]').exists()).toBe(false)
  })

  describe('Republish discovery', () => {
    const button = (wrapper: Awaited<ReturnType<typeof mountAt>>) => wrapper.find('[data-testid="republish"]')

    it('is disabled, with the reason, when MQTT is off', async () => {
      status = connections({ mqtt: { configured: false, broker: null, discovery: false, connected: 0, total: 0 } })
      const wrapper = await mountAt(SystemPage, '/settings/system')

      expect(button(wrapper).attributes('disabled')).toBeDefined()
      expect(wrapper.find('[data-testid="republish-reason"]').text()).toMatch(/^MQTT is off/)
      expect(button(wrapper).attributes('aria-describedby')).toBe(wrapper.find('[data-testid="republish-reason"]').attributes('id'))

      await button(wrapper).trigger('click')
      await flushPromises()
      expect(writes()).toEqual([])
    })

    it('is disabled, with the reason, when discovery is off', async () => {
      status = connections({ mqtt: { discovery: false } })
      const wrapper = await mountAt(SystemPage, '/settings/system')

      expect(button(wrapper).attributes('disabled')).toBeDefined()
      expect(wrapper.find('[data-testid="republish-reason"]').text()).toMatch(/^Discovery is off/)
    })

    it('posts, and says which displays it was published for', async () => {
      displays = [display(), display({ id: 'kitchen', name: 'Kitchen' })]
      discovery = () => ({ republished: ['hallway', 'kitchen'] })
      const wrapper = await mountAt(SystemPage, '/settings/system')

      expect(button(wrapper).attributes('disabled')).toBeUndefined()
      expect(wrapper.find('[data-testid="republish-reason"]').text()).toMatch(/^Tells Home Assistant/)

      await button(wrapper).trigger('click')
      await flushPromises()

      expect(writes()).toEqual([{ method: 'POST', url: '/api/settings/discovery', pin: null }])
      expect(wrapper.find('[data-testid="republish-outcome"]').text()).toBe('Discovery published for Hallway and Kitchen.')
    })

    it('says when it was published for none', async () => {
      discovery = () => ({ republished: [] })
      const wrapper = await mountAt(SystemPage, '/settings/system')

      await button(wrapper).trigger('click')
      await flushPromises()

      expect(wrapper.find('[data-testid="republish-outcome"]').text()).toBe('Discovery was not published for any display.')
    })

    it('shows the server\'s own message when it answers 409', async () => {
      discovery = () => {
        throw refusal(409, 'MQTT discovery is turned off in the config')
      }
      const wrapper = await mountAt(SystemPage, '/settings/system')

      await button(wrapper).trigger('click')
      await flushPromises()

      const outcome = wrapper.find('[data-testid="republish-outcome"]')
      expect(outcome.text()).toBe('MQTT discovery is turned off in the config')
      expect(outcome.attributes('role')).toBe('alert')
    })
  })
})

describe('the Photos tab', () => {
  const card = (wrapper: Awaited<ReturnType<typeof mountAt>>, id: string) => wrapper.find(`[data-provider="${id}"]`)
  const text = (wrapper: Awaited<ReturnType<typeof mountAt>>, testid: string, id: string) => card(wrapper, id).find(`[data-testid="${testid}"]`).text()
  const find = (wrapper: Awaited<ReturnType<typeof mountAt>>, testid: string) => wrapper.find(`[data-testid="${testid}"]`)

  it('shows each source with its name, details, pool, cached count and last listing', async () => {
    const wrapper = await mountAt(PhotosPage, '/settings/photos')

    expect(text(wrapper, 'provider-name', 'immich')).toBe('Immich')
    expect(text(wrapper, 'provider-detail', 'immich')).toBe('Albums · immich.local:2283')
    expect(text(wrapper, 'provider-photos', 'immich')).toBe('120 photos')
    expect(text(wrapper, 'provider-cached', 'immich')).toBe('40')
    expect(text(wrapper, 'provider-last-success', 'immich')).toBe('5 minutes ago')
    expect(text(wrapper, 'provider-status', 'immich')).toBe('Working')
    expect(text(wrapper, 'provider-name', 'local')).toBe('Local folder')
    expect(text(wrapper, 'provider-detail', 'local')).toBe('/photos')
    expect(find(wrapper, 'provider-error').exists()).toBe(false)
  })

  it('splits a pool by kind, leaving out the kinds it has none of', async () => {
    photos = photosStatus({ providers: [provider({ photos: 1255, kinds: { photo: 1240, animation: 3, video: 12 } }), provider({ id: 'local', source: 'local', name: 'Local folder', mode: null, photos: 0, kinds: { photo: 0, animation: 0, video: 0 } })] })
    const wrapper = await mountAt(PhotosPage, '/settings/photos')

    expect(text(wrapper, 'provider-photos', 'immich')).toBe('1,240 photos, 3 animations, 12 videos')
    expect(text(wrapper, 'provider-photos', 'local')).toBe('0 photos')
  })

  it('splits the cache by kind', async () => {
    const wrapper = await mountAt(PhotosPage, '/settings/photos')

    const facts = find(wrapper, 'cache-by-kind').findAll('.fact').map(fact => [fact.find('dt').text(), fact.find('dd').text()])
    expect(facts).toEqual([['Photos', '400 MB'], ['Animations', '12 MB'], ['Videos', '100 MB']])
  })

  describe('the videos and animations card', () => {
    const item = (name: string, reason: string, changes = {}) => ({ id: `immich:${name}`, kind: 'video' as const, name, feed: 'immich', feed_name: 'Immich', reason, ...changes })

    it('says nothing is waiting, and that there is nothing to report', async () => {
      const wrapper = await mountAt(PhotosPage, '/settings/photos')

      expect(find(wrapper, 'media-card').exists()).toBe(true)
      expect(find(wrapper, 'transcoding').text()).toBe('Nothing waiting')
      expect(find(wrapper, 'no-ffmpeg').exists()).toBe(false)
      expect(find(wrapper, 'unplayable').exists()).toBe(false)
      expect(find(wrapper, 'no-unplayable').exists()).toBe(true)
    })

    it('names the clip being made and how many are waiting', async () => {
      photos = photosStatus({ transcoding: { available: true, waiting: 3, current: item('IMG_0042.mov', '') } })
      const wrapper = await mountAt(PhotosPage, '/settings/photos')

      expect(find(wrapper, 'transcoding').text()).toBe('Making a clip of IMG_0042.mov (Immich) · 3 waiting')
    })

    it('says when ffmpeg is missing', async () => {
      photos = photosStatus({ transcoding: { available: false, waiting: 0, current: null } })
      const wrapper = await mountAt(PhotosPage, '/settings/photos')

      expect(find(wrapper, 'no-ffmpeg').text()).toContain('ffmpeg isn\'t installed, so videos are left out and animations show as stills')
    })

    it('lists the items that can\'t be played, with how many more there are', async () => {
      photos = photosStatus({
        unplayable: [item('IMG_1.mov', 'ffmpeg could not read it'), item('loop.gif', 'it is too large', { kind: 'animation', feed: 'local', feed_name: 'Local folder' })],
        unplayable_count: 52,
      })
      const wrapper = await mountAt(PhotosPage, '/settings/photos')

      const rows = wrapper.findAll('[data-testid="unplayable-item"]')
      expect(rows).toHaveLength(2)
      expect(rows[0]!.text()).toContain('IMG_1.mov')
      expect(rows[0]!.text()).toContain('Immich · Video')
      expect(rows[0]!.text()).toContain('ffmpeg could not read it')
      expect(rows[1]!.text()).toContain('Local folder · Animation')
      expect(find(wrapper, 'unplayable-more').text()).toBe('and 50 more')
      expect(find(wrapper, 'no-unplayable').exists()).toBe(false)
    })
  })

  it('shows how a feed is doing in its row', async () => {
    photos = photosStatus({ providers: [provider(), provider({ id: 'family', name: 'Family', where: null, photos: 60, last_error: 'The album is not there' })] })
    const wrapper = await mountAt(PhotosPage, '/settings/photos')

    expect(find(wrapper, 'feeds-card').findAll('[data-provider]')).toHaveLength(1)
    expect(card(wrapper, 'family').text()).toContain('Family')
    expect(text(wrapper, 'provider-photos', 'family')).toBe('60 photos')
    expect(text(wrapper, 'provider-status', 'family')).toBe('Out of reach')
    expect(text(wrapper, 'provider-error', 'family')).toContain('The album is not there')
  })

  it('offers to set up a source that is off, and opens its settings', async () => {
    const wrapper = await mountAt(PhotosPage, '/settings/photos')
    const unsplash = find(wrapper, 'unsplash-card')

    expect(unsplash.find('[data-testid="provider-status"]').text()).toBe('Not set up')
    expect(unsplash.find('[data-testid="unsplash-form"]').exists()).toBe(false)
    const edit = unsplash.find('[data-testid="source-edit"]')
    expect(edit.text()).toBe('Set up')
    expect(edit.attributes('aria-label')).toBe('Set up Unsplash')
    await edit.trigger('click')
    expect(edit.attributes('aria-expanded')).toBe('true')
    expect(unsplash.find('[data-testid="unsplash-form"]').exists()).toBe(true)
    await edit.trigger('click')
    expect(unsplash.find('[data-testid="unsplash-form"]').exists()).toBe(false)
  })

  it('says a source just set up isn\'t listed yet', async () => {
    photos = photosStatus({ providers: [] })
    const wrapper = await mountAt(PhotosPage, '/settings/photos')

    expect(find(wrapper, 'immich-card').find('[data-testid="provider-status"]').text()).toBe('Not listed yet')
    expect(find(wrapper, 'immich-card').find('[data-testid="source-edit"]').text()).toBe('Edit')
  })

  it('still shows how the sources are doing when the settings can\'t be read', async () => {
    photoSourcesFail = true
    const wrapper = await mountAt(PhotosPage, '/settings/photos')

    expect(find(wrapper, 'photo-settings-unreachable').exists()).toBe(true)
    expect(text(wrapper, 'provider-name', 'immich')).toBe('Immich')
    expect(text(wrapper, 'provider-status', 'local')).toBe('Working')
    expect(find(wrapper, 'source-edit').exists()).toBe(false)
  })

  it('shows the cache size against its cap, with a bar', async () => {
    photos = photosStatus({ cache_bytes: 1536 * MB, cache_max_bytes: 2048 * MB })
    const wrapper = await mountAt(PhotosPage, '/settings/photos')

    expect(find(wrapper, 'cache-size').text()).toBe('1.5 GB of 2 GB')
    const bar = find(wrapper, 'cache-bar')
    expect(bar.attributes('role')).toBe('meter')
    expect(bar.attributes('aria-valuenow')).toBe('75')
    expect(bar.attributes('aria-valuetext')).toBe('75% of the cache is used')
    expect(bar.find('.fill').attributes('style')).toContain('width: 75%')
    expect(bar.attributes('data-full')).toBe('false')
  })

  it('marks a nearly full cache, and keeps the bar inside its track when it is over', async () => {
    photos = photosStatus({ cache_bytes: 3000 * MB, cache_max_bytes: 2048 * MB })
    const wrapper = await mountAt(PhotosPage, '/settings/photos')

    expect(find(wrapper, 'cache-bar').attributes('aria-valuenow')).toBe('100')
    expect(find(wrapper, 'cache-bar').attributes('data-full')).toBe('true')
  })

  it('shows a source that never worked as an error, and one that has stopped as out of reach with its cache still showing', async () => {
    photos = photosStatus({
      providers: [
        provider({ photos: 0, cached: 0, last_success_at: null, last_error: 'Immich refused the API key (HTTP 401)' }),
        provider({ id: 'local', source: 'local', name: 'Local folder', mode: null, where: '/photos', last_error: 'The folder is not there' }),
      ],
    })
    const wrapper = await mountAt(PhotosPage, '/settings/photos')

    expect(text(wrapper, 'provider-status', 'immich')).toBe('Not working')
    expect(text(wrapper, 'provider-error', 'immich')).toContain('Immich refused the API key (HTTP 401)')
    expect(text(wrapper, 'provider-error', 'immich')).not.toContain('keep showing')
    expect(text(wrapper, 'provider-last-success', 'immich')).toBe('Never')
    expect(card(wrapper, 'immich').find('[data-testid="provider-error"]').attributes('role')).toBe('alert')
    expect(text(wrapper, 'provider-status', 'local')).toBe('Out of reach')
    expect(text(wrapper, 'provider-error', 'local')).toContain('Photos already in the cache keep showing meanwhile.')
  })

  it('says the photo frame is off, with no sources, when the config has no photos block', async () => {
    photos = { configured: false }
    photoSources = { photos: null, share: photoSourceSettings().share }
    const wrapper = await mountAt(PhotosPage, '/settings/photos')

    expect(find(wrapper, 'photos-off').text()).toContain('Set up a folder of pictures, an Immich server or Unsplash below')
    expect(find(wrapper, 'cache-card').exists()).toBe(false)
    expect(wrapper.find('[data-provider]').exists()).toBe(false)
    expect(find(wrapper, 'refresh').attributes('disabled')).toBeDefined()
  })

  it('offers every source when none is set up under the photos block', async () => {
    photos = photosStatus({ providers: [] })
    photoSources = photoSourceSettings({ immich: null, local: null, feeds: [] })
    const wrapper = await mountAt(PhotosPage, '/settings/photos')

    for (const id of ['immich', 'unsplash', 'local']) expect(find(wrapper, `${id}-card`).find('[data-testid="source-edit"]').text()).toBe('Set up')
    expect(find(wrapper, 'cache-card').exists()).toBe(true)
  })

  it('notes that a google block is ignored', async () => {
    photos = photosStatus({ google_ignored: true })
    const wrapper = await mountAt(PhotosPage, '/settings/photos')

    expect(find(wrapper, 'google-ignored').text()).toContain('Google Photos isn\'t supported yet')
    expect(find(wrapper, 'immich-card').attributes('data-provider')).toBe('immich')
  })

  it('says it is loading before the first answer, and that the server cannot be reached when it never answers', async () => {
    unreachable = true
    const wrapper = await mountAt(PhotosPage, '/settings/photos')

    expect(find(wrapper, 'loading').exists()).toBe(false)
    expect(find(wrapper, 'unreachable').text()).toBe('Couldn\'t reach the server')
    expect(wrapper.find('[data-provider]').exists()).toBe(false)
  })

  it('shows nothing secret: the page only knows what the route sends', async () => {
    const wrapper = await mountAt(PhotosPage, '/settings/photos')

    // The Immich form has a field called API key, always empty; closed, there is no such thing on the page.
    expect(wrapper.html()).not.toMatch(/api[_ -]?key/i)
  })

  describe('Refresh now', () => {
    it('posts to /api/settings/photos/refresh, says it is working, then shows what it found', async () => {
      const wrapper = await mountAt(PhotosPage, '/settings/photos')
      expect(find(wrapper, 'refresh').text()).toBe('Refresh now')

      let finish = () => {}
      holdPhotosRefresh = new Promise<void>((resolve) => {
        finish = resolve
      })
      refreshed = () => {
        photos = photosStatus({ providers: [provider({ photos: 125 })] })
      }

      await find(wrapper, 'refresh').trigger('click')
      await flushPromises()

      expect(find(wrapper, 'refresh').text()).toBe('Refreshing…')
      expect(find(wrapper, 'refresh').attributes('disabled')).toBeDefined()
      expect(writes()).toEqual([{ method: 'POST', url: '/api/settings/photos/refresh', pin: null }])

      finish()
      await flushPromises()

      expect(find(wrapper, 'refresh').text()).toBe('Refresh now')
      expect(text(wrapper, 'provider-photos', 'immich')).toBe('125 photos')
    })

    it('asks for the PIN, and refreshes with it once it is right', async () => {
      pin = '4821'
      const wrapper = await mountAt(PhotosPage, '/settings/photos')

      await find(wrapper, 'refresh').trigger('click')
      await flushPromises()
      expect(find(wrapper, 'pin-dialog').exists()).toBe(true)

      await find(wrapper, 'pin-input').setValue('4821')
      await find(wrapper, 'pin-dialog').find('form').trigger('submit')
      await flushPromises()

      expect(find(wrapper, 'pin-dialog').exists()).toBe(false)
      expect(writes().map(request => [request.url, request.pin])).toEqual([
        ['/api/settings/photos/refresh', null],
        ['/api/settings/photos/refresh', '4821'],
      ])
    })

    it('says so inline when the server cannot list the photos, and the button works again', async () => {
      const wrapper = await mountAt(PhotosPage, '/settings/photos')
      fetchMock.mockImplementation(async (url: string, options: Options) => {
        if (url === '/api/settings/photos/refresh') throw refusal(500, 'boom')
        return server(url, options)
      })

      await find(wrapper, 'refresh').trigger('click')
      await flushPromises()

      expect(find(wrapper, 'refresh-error').text()).toBe('The server couldn\'t list the photos')
      expect(find(wrapper, 'refresh').attributes('disabled')).toBeUndefined()
    })

    it('shows the server\'s own words for a 409', async () => {
      const wrapper = await mountAt(PhotosPage, '/settings/photos')
      // The config lost its photos block since the page loaded.
      photos = { configured: false }

      await find(wrapper, 'refresh').trigger('click')
      await flushPromises()

      expect(find(wrapper, 'refresh-error').text()).toContain('Photos are not set up')
    })

    it('says the server cannot be reached, when it cannot', async () => {
      const wrapper = await mountAt(PhotosPage, '/settings/photos')
      unreachable = true

      await find(wrapper, 'refresh').trigger('click')
      await flushPromises()

      expect(find(wrapper, 'refresh-error').text()).toBe('Couldn\'t reach the server')
    })
  })

  it('is a tab in the shell, and no longer a placeholder', async () => {
    const wrapper = await mountAt(App, '/settings/photos')

    expect(wrapper.find('[data-testid="tab-photos"]').attributes('aria-current')).toBe('page')
    expect(wrapper.find('[data-testid="photos-placeholder"]').exists()).toBe(false)
    expect(wrapper.find('[data-testid="cache-card"]').exists()).toBe(true)
  })
})

describe('the PIN', () => {
  const dialog = (wrapper: Awaited<ReturnType<typeof mountAt>>) => wrapper.find('[data-testid="pin-dialog"]')

  it('is never asked for when the server has none set', async () => {
    const wrapper = await mountAt(CalendarsPage, '/settings/calendars')

    await wrapper.find('[data-testid="refresh"]').trigger('click')
    await flushPromises()

    expect(dialog(wrapper).exists()).toBe(false)
    expect(requests.some(request => request.url === '/api/remote')).toBe(false)
  })

  it('opens the dialog on a 401, and sends the action again with the PIN once it is right', async () => {
    pin = '4821'
    const wrapper = await mountAt(CalendarsPage, '/settings/calendars')

    await wrapper.find('[data-testid="refresh"]').trigger('click')
    await flushPromises()

    expect(dialog(wrapper).exists()).toBe(true)
    // Asked for a PIN, not told it was wrong: there was none to be wrong.
    expect(wrapper.find('[data-testid="pin-message"]').exists()).toBe(false)
    expect(wrapper.find('[data-testid="pin-input"]').attributes('inputmode')).toBe('numeric')
    expect(writes()).toEqual([{ method: 'POST', url: '/api/refresh', pin: null }])
    expect(wrapper.find('[data-testid="refresh"]').attributes('disabled')).toBeUndefined()

    // A wrong PIN is turned down, and not kept.
    await wrapper.find('[data-testid="pin-input"]').setValue('1111')
    await dialog(wrapper).find('form').trigger('submit')
    await flushPromises()
    expect(wrapper.find('[data-testid="pin-message"]').text()).toBe(PIN_ERRORS.wrong)
    expect(localStorage.getItem('wallcal.remote.pin')).toBeNull()
    expect(writes()).toHaveLength(1)

    // The right one is kept, under the remote's key, and the refresh goes again with it.
    await wrapper.find('[data-testid="pin-input"]').setValue('4821')
    await dialog(wrapper).find('form').trigger('submit')
    await flushPromises()

    expect(dialog(wrapper).exists()).toBe(false)
    expect(localStorage.getItem('wallcal.remote.pin')).toBe('4821')
    expect(writes().at(-1)).toEqual({ method: 'POST', url: '/api/refresh', pin: '4821' })
    expect(writes()).toHaveLength(2)
  })

  it('uses a PIN the remote kept, without asking', async () => {
    pin = '4821'
    localStorage.setItem('wallcal.remote.pin', '4821')
    const wrapper = await mountAt(CalendarsPage, '/settings/calendars')

    await wrapper.find('[data-testid="refresh"]').trigger('click')
    await flushPromises()

    expect(dialog(wrapper).exists()).toBe(false)
    expect(writes()).toEqual([{ method: 'POST', url: '/api/refresh', pin: '4821' }])
  })

  it('forgets a kept PIN the server no longer accepts, and says it was wrong', async () => {
    pin = '4821'
    localStorage.setItem('wallcal.remote.pin', '0000')
    const wrapper = await mountAt(CalendarsPage, '/settings/calendars')

    await wrapper.find('[data-testid="refresh"]').trigger('click')
    await flushPromises()

    expect(localStorage.getItem('wallcal.remote.pin')).toBeNull()
    expect(wrapper.find('[data-testid="pin-message"]').text()).toBe(PIN_ERRORS.wrong)
  })

  it('asks on the System tab too, and republishes once it is right', async () => {
    pin = '4821'
    const wrapper = await mountAt(SystemPage, '/settings/system')

    await wrapper.find('[data-testid="republish"]').trigger('click')
    await flushPromises()
    expect(dialog(wrapper).exists()).toBe(true)

    await wrapper.find('[data-testid="pin-input"]').setValue('4821')
    await dialog(wrapper).find('form').trigger('submit')
    await flushPromises()

    expect(writes().at(-1)).toEqual({ method: 'POST', url: '/api/settings/discovery', pin: '4821' })
    expect(dialog(wrapper).exists()).toBe(false)
    expect(wrapper.find('[data-testid="republish-outcome"]').text()).toBe('Discovery published for Hallway.')
  })

  it('says so when the server has locked this browser out', async () => {
    pin = '4821'
    lockedOut = true
    const wrapper = await mountAt(CalendarsPage, '/settings/calendars')

    await wrapper.find('[data-testid="refresh"]').trigger('click')
    await flushPromises()

    expect(dialog(wrapper).exists()).toBe(true)
    expect(wrapper.find('[data-testid="pin-message"]').text()).toBe(PIN_ERRORS.locked)
  })

  it('does not send anything that is not 4 to 12 digits', async () => {
    pin = '4821'
    const wrapper = await mountAt(CalendarsPage, '/settings/calendars')
    await wrapper.find('[data-testid="refresh"]').trigger('click')
    await flushPromises()

    await wrapper.find('[data-testid="pin-input"]').setValue('12')
    await dialog(wrapper).find('form').trigger('submit')
    await flushPromises()

    expect(requests.some(request => request.url === '/api/remote/pin')).toBe(false)
    expect(wrapper.find('[data-testid="pin-message"]').text()).toBe('Enter 4 to 12 digits')
  })

  it('can be put off, which drops the action that was refused', async () => {
    pin = '4821'
    const wrapper = await mountAt(CalendarsPage, '/settings/calendars')
    await wrapper.find('[data-testid="refresh"]').trigger('click')
    await flushPromises()

    await wrapper.find('[data-testid="pin-cancel"]').trigger('click')

    expect(dialog(wrapper).exists()).toBe(false)
    expect(writes()).toHaveLength(1)
  })
})

describe('polling', () => {
  let hidden = false

  function setHidden(next: boolean) {
    hidden = next
    document.dispatchEvent(new Event('visibilitychange'))
  }

  beforeEach(() => {
    hidden = false
    vi.spyOn(document, 'hidden', 'get').mockImplementation(() => hidden)
  })

  /**
   * Mounts a tab on its own with the timers faked, so a test can move the clock.
   * Going to its route loads its page, which needs the real timers, so that is done first.
   */
  async function mountPolled(page: Parameters<typeof mountSuspended>[0], route: string) {
    vi.useRealTimers()
    await useRouter().push(route)
    vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'], now: NOW })
    return mountAt(page, route)
  }

  it('asks the calendars again every 15 seconds, and picks up what changed', async () => {
    const wrapper = await mountPolled(CalendarsPage, '/settings/calendars')
    expect(gets('/api/settings/calendars')).toHaveLength(1)

    calendars = [calendar({ event_count: 99 })]
    await vi.advanceTimersByTimeAsync(14_000)
    expect(gets('/api/settings/calendars')).toHaveLength(1)
    await vi.advanceTimersByTimeAsync(1000)

    expect(gets('/api/settings/calendars')).toHaveLength(2)
    expect(wrapper.find('[data-testid="calendar-events"]').text()).toBe('99')
  })

  it('asks the displays every 5 seconds', async () => {
    const wrapper = await mountPolled(DisplaysPage, '/settings/displays')
    expect(gets('/api/settings/displays')).toHaveLength(1)

    displays = [display({ sockets: { display: 0, remote: 0 } })]
    await vi.advanceTimersByTimeAsync(5000)

    expect(gets('/api/settings/displays')).toHaveLength(2)
    expect(wrapper.find('[data-testid="display-wall"]').text()).toBe('Not connected')
  })

  it('asks the photos again every 15 seconds', async () => {
    const wrapper = await mountPolled(PhotosPage, '/settings/photos')
    expect(gets('/api/settings/photos')).toHaveLength(1)

    photos = photosStatus({ providers: [provider({ photos: 7 })] })
    await vi.advanceTimersByTimeAsync(15_000)

    expect(gets('/api/settings/photos')).toHaveLength(2)
    expect(wrapper.find('[data-testid="provider-photos"]').text()).toBe('7 photos')
  })

  it('stops while the tab is hidden, and asks at once when it is back', async () => {
    await mountPolled(CalendarsPage, '/settings/calendars')

    setHidden(true)
    await vi.advanceTimersByTimeAsync(60_000)
    expect(gets('/api/settings/calendars')).toHaveLength(1)

    setHidden(false)
    await flushPromises()
    expect(gets('/api/settings/calendars')).toHaveLength(2)

    await vi.advanceTimersByTimeAsync(15_000)
    expect(gets('/api/settings/calendars')).toHaveLength(3)
  })

  it('does not start the next wait after a fetch that ended while the tab was hidden', async () => {
    await mountPolled(CalendarsPage, '/settings/calendars')
    await vi.advanceTimersByTimeAsync(14_999)
    hidden = true
    await vi.advanceTimersByTimeAsync(1)
    await flushPromises()
    expect(gets('/api/settings/calendars')).toHaveLength(2)

    await vi.advanceTimersByTimeAsync(60_000)

    expect(gets('/api/settings/calendars')).toHaveLength(2)
  })

  it('stops for good when the page goes', async () => {
    const wrapper = await mountPolled(CalendarsPage, '/settings/calendars')

    wrapper.unmount()
    await vi.advanceTimersByTimeAsync(60_000)
    setHidden(true)
    setHidden(false)
    await flushPromises()

    expect(gets('/api/settings/calendars')).toHaveLength(1)
  })

  it('keeps the last data and says it couldn\'t reach the server when a poll fails, then recovers', async () => {
    const wrapper = await mountPolled(CalendarsPage, '/settings/calendars')
    expect(wrapper.find('[data-testid="unreachable"]').exists()).toBe(false)

    unreachable = true
    await vi.advanceTimersByTimeAsync(15_000)

    expect(wrapper.find('[data-testid="unreachable"]').text()).toBe('Couldn\'t reach the server')
    expect(wrapper.find('[data-testid="calendar-name"]').text()).toBe('Family')

    // It keeps trying.
    unreachable = false
    await vi.advanceTimersByTimeAsync(15_000)

    expect(wrapper.find('[data-testid="unreachable"]').exists()).toBe(false)
    expect(wrapper.find('[data-testid="calendar-name"]').text()).toBe('Family')
  })

  it('has no calendars to show, only the note, when the first fetch fails', async () => {
    unreachable = true
    const wrapper = await mountPolled(CalendarsPage, '/settings/calendars')

    expect(wrapper.find('[data-testid="unreachable"]').exists()).toBe(true)
    expect(wrapper.find('[data-testid="calendar-card"]').exists()).toBe(false)
    expect(wrapper.find('[data-testid="loading"]').exists()).toBe(false)
  })
})

describe('what the Setup tab held, on the tabs it went to', () => {
  it('shows the time zone, the PIN and the broker, without any secret', async () => {
    const wrapper = await mountAt(SystemPage, '/settings/system')

    expect(wrapper.find<HTMLInputElement>('[data-testid="time-zone"]').element.value).toBe('Europe/London')
    // Editable, too (connections.test.ts). Home Assistant is on its own tab.
    expect(wrapper.find('[data-testid="connection-pin"]').exists()).toBe(true)
    expect(wrapper.find('[data-testid="connection-mqtt"]').text()).toContain('Set')
    expect(wrapper.find('[data-testid="connection-homeassistant"]').exists()).toBe(false)
  })

  it('lists the people and groups', async () => {
    const wrapper = await mountAt(PeoplePage, '/settings/people')

    expect(wrapper.find('[data-testid="setup-person"]').text()).toContain('Also Mummy')
    expect(wrapper.find('[data-testid="setup-group"]').text()).toContain('Group of Mum')
  })

  it('changes a person\'s colour from the palette, with a live preview, and saves it', async () => {
    const wrapper = await mountAt(PeoplePage, '/settings/people')
    const row = () => wrapper.find('[data-person="mum"]')

    expect(row().find('[data-testid="person-editor"]').exists()).toBe(false)
    await row().find('[data-testid="person-edit"]').trigger('click')
    const editor = () => row().find('[data-testid="person-editor"]')
    expect(editor().exists()).toBe(true)
    // Mum's own colour is the one ticked, and Theo's swatch says it is his.
    expect(editor().find('[data-colour="#C67139"]').attributes('aria-checked')).toBe('true')
    expect(editor().find('[data-colour="#5F94C4"]').attributes('aria-label')).toBe('Sky (Theo\'s)')
    expect(wrapper.find('[data-testid="person-editor"] [data-testid="save"]').attributes('disabled')).toBeDefined()

    await editor().find('[data-colour="#4F9D96"]').trigger('click')
    // The preview and the circle in the list follow the pick before anything is saved.
    expect(editor().find('[data-testid="preview-bar"] .bar-badge').attributes('style')).toMatch(/#4F9D96|rgb\(79, 157, 150\)/i)
    expect(row().find('.badge').attributes('style')).toMatch(/#4F9D96|rgb\(79, 157, 150\)/i)
    expect(editor().find('[data-testid="hex-input"]').element).toHaveProperty('value', '#4F9D96')
    expect(wrapper.find('[data-testid="unsaved"]').exists()).toBe(true)

    await wrapper.find('[data-testid="person-editor"] [data-testid="save"]').trigger('click')
    await flushPromises()
    expect(requests.filter(request => request.method === 'PUT')).toEqual([{ method: 'PUT', url: '/api/settings/people/mum', pin: null }])
    expect(people.people[0]!.values.colour).toBe('#4F9D96')
    expect(row().find('.badge').attributes('style')).toMatch(/#4F9D96|rgb\(79, 157, 150\)/i)
    expect(editor().find('[data-testid="person-outcome"]').text()).toContain('Saved')
  })

  it('takes any colour typed, and warns when it is too dark or too like someone else\'s', async () => {
    const wrapper = await mountAt(PeoplePage, '/settings/people')
    await wrapper.find('[data-person="mum"] [data-testid="person-edit"]').trigger('click')
    const editor = () => wrapper.find('[data-testid="person-editor"]')

    await editor().find('[data-testid="hex-input"]').setValue('#zz')
    expect(editor().find('[data-testid="field-error"]').text()).toContain('#C67139')

    await editor().find('[data-testid="hex-input"]').setValue('1f2a44')
    expect(editor().find('[data-testid="warn-unreadable"]').exists()).toBe(true)

    await editor().find('[data-testid="hex-input"]').setValue('#6097C6')
    expect(editor().find('[data-testid="warn-unreadable"]').exists()).toBe(false)
    expect(editor().find('[data-testid="warn-lookalike"]').text()).toContain('Theo')
  })

  it('changes the letter, and has no way back to a config file now the config is in the database', async () => {
    people.people[0] = { ...people.people[0]!, values: { name: 'Mum', aliases: ['Mummy'], colour: '#4F9D96', initial: 'M' } }
    const wrapper = await mountAt(PeoplePage, '/settings/people')
    await wrapper.find('[data-person="mum"] [data-testid="person-edit"]').trigger('click')
    const editor = () => wrapper.find('[data-testid="person-editor"]')

    await editor().find('[data-testid="initial-input"]').setValue('MM')
    expect(editor().find('[data-testid="field-error"]').text()).toBe('One character')
    await editor().find('[data-testid="initial-input"]').setValue('S')
    expect(editor().find('[data-testid="preview-bar"]').text()).toContain('S')

    expect(editor().find('[data-testid="person-reset"]').exists()).toBe(false)
    await wrapper.find('[data-testid="person-editor"] [data-testid="save"]').trigger('click')
    await flushPromises()
    expect(people.people[0]!.values).toEqual({ name: 'Mum', aliases: ['Mummy'], colour: '#4F9D96', initial: 'S' })
  })

  it('asks for the PIN before saving a colour, then saves it', async () => {
    pin = '4821'
    const wrapper = await mountAt(PeoplePage, '/settings/people')
    await wrapper.find('[data-person="theo"] [data-testid="person-edit"]').trigger('click')
    await wrapper.find('[data-testid="person-editor"] [data-colour="#9A7BC4"]').trigger('click')
    await wrapper.find('[data-testid="person-editor"] [data-testid="save"]').trigger('click')
    await flushPromises()

    expect(wrapper.find('[data-testid="pin-dialog"]').exists()).toBe(true)
    await wrapper.find('[data-testid="pin-input"]').setValue('4821')
    await wrapper.find('[data-testid="pin-dialog"] form').trigger('submit')
    await flushPromises()

    expect(requests.filter(request => request.method === 'PUT').map(request => request.pin)).toEqual([null, '4821'])
    expect(people.people[1]!.values.colour).toBe('#9A7BC4')
  })

  it('shows the button and the brightness curve', async () => {
    const wrapper = await mountAt(DisplaysPage, '/settings/displays')
    const value = (selector: string) => wrapper.find<HTMLInputElement | HTMLSelectElement>(selector).element.value

    expect(value('[data-testid="button-single"]')).toBe('next_view')
    expect(value('[data-testid="button-long"]')).toBe('ha')
    expect(wrapper.findAll('[data-testid="curve-point"]').map(point => [point.find<HTMLInputElement>('[data-testid="curve-lux"]').element.value, point.find<HTMLInputElement>('[data-testid="curve-brightness"]').element.value]))
      .toEqual([['0', '30'], ['20', '60'], ['200', '100']])
  })

  it('shows the weather, and that there is no alarm', async () => {
    const wrapper = await mountAt(HomeAssistantPage, '/settings/home-assistant')
    const value = (selector: string) => wrapper.find<HTMLInputElement>(selector).element.value

    expect(wrapper.find('[data-testid="connection-homeassistant"]').text()).toContain('Set')
    expect(wrapper.find('[data-testid="connection-mqtt"]').exists()).toBe(false)
    expect(value('[data-testid="weather-entity"]')).toBe('weather.home')
    expect(wrapper.find('[data-testid="weather-off"]').exists()).toBe(true)
    expect(value('[data-testid="alarm-entity"]')).toBe('')
    expect(wrapper.find('[data-testid="alarm-off"]').exists()).toBe(false)
  })

  it('shows the kitchen timers, with the displays each shows on', async () => {
    const wrapper = await mountAt(HomeAssistantPage, '/settings/home-assistant')

    expect(wrapper.find<HTMLInputElement>('[data-testid="timers-poll"]').element.value).toBe('30')
    expect(wrapper.find<HTMLInputElement>('[data-testid="timers-done"]').element.value).toBe('60')
    const rows = wrapper.findAll('[data-testid="timer-entity"]')
    expect(rows.map(row => row.find<HTMLInputElement>('[data-testid="timer-entity-id"]').element.value)).toEqual(['sensor.kitchen_speaker_timers', 'timer.pasta'])
    expect(rows.map(row => [row.find<HTMLInputElement>('[data-testid="timer-display-hallway"]').element.checked, row.find<HTMLInputElement>('[data-testid="timer-display-kitchen"]').element.checked])).toEqual([[false, true], [true, true]])
  })

  it('shows the cameras and the triggers, in words, and never a camera\'s address', async () => {
    const wrapper = await mountAt(HomeAssistantPage, '/settings/home-assistant')

    expect(wrapper.find('[data-testid="setup-camera"]').text()).toContain('Front door')
    expect(wrapper.find('[data-testid="setup-camera"]').text()).toContain('Video stream · go2rtc.local:1984/api/stream.mp4')
    expect(wrapper.find('[data-testid="setup-trigger-when"]').text()).toBe('When binary_sensor.front_doorbell changes to “on”, on Every display')
    expect(wrapper.find('[data-testid="setup-trigger-actions"]').text()).toBe('Show the camera Front door for 2 minutes, waking the screen · Show the message “Someone is at the door” for 2 minutes')
  })

  it('says when there are no timers, cameras or triggers', async () => {
    features = featureSettings({ timers: null, cameras: [], triggers: [] })
    const wrapper = await mountAt(HomeAssistantPage, '/settings/home-assistant')

    expect(wrapper.find('[data-testid="timers-none"]').exists()).toBe(true)
    expect(wrapper.find('[data-testid="timers-off"]').exists()).toBe(false)
    expect(wrapper.find('[data-testid="setup-no-cameras"]').exists()).toBe(true)
    expect(wrapper.find('[data-testid="setup-no-triggers"]').exists()).toBe(true)
  })

  it('says what needs Home Assistant when it is not set up, and offers no trigger to add', async () => {
    features = featureSettings({ homeassistant: false, weather: null, timers: null, triggers: [] })
    const wrapper = await mountAt(HomeAssistantPage, '/settings/home-assistant')

    for (const id of ['weather-needs-ha', 'alarm-needs-ha', 'timers-needs-ha', 'triggers-needs-ha']) expect(wrapper.find(`[data-testid="${id}"]`).exists(), id).toBe(true)
    expect(wrapper.find('[data-testid="trigger-add-open"]').exists()).toBe(false)
    // A camera is the wall's own, with no Home Assistant needed.
    expect(wrapper.find('[data-testid="camera-add-open"]').exists()).toBe(true)
  })

  it('says the server can\'t be reached, when it can\'t', async () => {
    unreachable = true
    const wrapper = await mountAt(HomeAssistantPage, '/settings/home-assistant')

    expect(wrapper.find('[data-testid="unreachable"]').exists()).toBe(true)
  })
})

describe('the Home Assistant and behaviour editors', () => {
  const form = (wrapper: Awaited<ReturnType<typeof mountAt>>, id: string) => wrapper.find(`[data-testid="${id}"]`)
  const fieldRefusal = (fields: Record<string, string>, problems: string[] = []) =>
    Object.assign(refusal(400, 'Not saved'), { data: { statusCode: 400, message: 'Not saved', data: { fields, problems } } })

  it('saves the time zone alone, and says so', async () => {
    const wrapper = await mountAt(SystemPage, '/settings/system')
    const zone = form(wrapper, 'time-zone-form')
    expect(zone.find('[data-testid="save"]').attributes('disabled')).toBeDefined()

    await zone.find('[data-testid="time-zone"]').setValue('Europe/Paris')
    behaviour = behaviourSettings({ timezone: 'Europe/Paris' })
    await zone.find('[data-testid="save"]').trigger('click')
    await flushPromises()

    expect(sent).toEqual([{ method: 'PUT', url: '/api/settings/general', body: { timezone: 'Europe/Paris' } }])
    expect(zone.find('[data-testid="time-zone-outcome"]').text()).toContain('Saved')
    expect(zone.find('[data-testid="unsaved"]').exists()).toBe(false)
  })

  it('saves the months kept alone, on the Calendars tab', async () => {
    const wrapper = await mountAt(CalendarsPage, '/settings/calendars')
    const kept = form(wrapper, 'events-kept-form')
    expect(kept.find<HTMLInputElement>('[data-testid="events-kept-back"]').element.value).toBe('12')

    await kept.find('[data-testid="events-kept-ahead"]').setValue('24')
    behaviour = behaviourSettings({ sync: { months_back: 12, months_ahead: 24 } })
    await kept.find('[data-testid="save"]').trigger('click')
    await flushPromises()

    expect(sent).toEqual([{ method: 'PUT', url: '/api/settings/general', body: { sync: { months_back: 12, months_ahead: 24 } } }])
    expect(kept.find('[data-testid="events-kept-outcome"]').text()).toContain('Saved')
  })

  it('says when WALLCAL_TIMEZONE overrides the time zone', async () => {
    behaviour = behaviourSettings({ timezone_override: 'America/New_York' })
    const wrapper = await mountAt(SystemPage, '/settings/system')

    expect(wrapper.find('[data-testid="time-zone-override"]').text()).toContain('America/New_York')
  })

  it('shows the server\'s message under the field it refused', async () => {
    featureWrite = () => {
      throw fieldRefusal({ 'sync.months_back': 'must be at most 60' })
    }
    const wrapper = await mountAt(CalendarsPage, '/settings/calendars')
    const kept = form(wrapper, 'events-kept-form')
    await kept.find('[data-testid="events-kept-back"]').setValue('99')
    await kept.find('[data-testid="save"]').trigger('click')
    await flushPromises()

    expect(kept.find('[data-testid="field-error"]').text()).toBe('Months back must be at most 60')
  })

  it('saves what each press of the button does', async () => {
    const wrapper = await mountAt(DisplaysPage, '/settings/displays')
    const button = form(wrapper, 'button-form')
    await button.find('[data-testid="button-double"]').setValue('toggle_screen')
    await button.find('[data-testid="save"]').trigger('click')
    await flushPromises()

    expect(sent).toEqual([{ method: 'PUT', url: '/api/settings/button', body: { single: 'next_view', double: 'toggle_screen', long: 'ha' } }])
  })

  it('adds a point to the brightness curve and saves it, and keeps at least two', async () => {
    const wrapper = await mountAt(DisplaysPage, '/settings/displays')
    const curve = form(wrapper, 'curve-form')
    await curve.find('[data-testid="curve-add"]').trigger('click')
    expect(curve.findAll('[data-testid="curve-point"]')).toHaveLength(4)
    await curve.find('[data-testid="save"]').trigger('click')
    await flushPromises()

    expect(sent[0]!.body).toEqual({ curve: [{ lux: 0, brightness: 30 }, { lux: 20, brightness: 60 }, { lux: 200, brightness: 100 }, { lux: 2000, brightness: 100 }] })

    behaviour = behaviourSettings({ brightness_curve: [{ lux: 0, brightness: 30 }, { lux: 200, brightness: 100 }] })
    wrapper.unmount()
    const two = await mountAt(DisplaysPage, '/settings/displays')
    expect(two.findAll('[data-testid="curve-remove"]').every(button => button.attributes('disabled') !== undefined)).toBe(true)
  })

  it('changes the weather\'s entity, and turns it off', async () => {
    const wrapper = await mountAt(HomeAssistantPage, '/settings/home-assistant')
    const weather = form(wrapper, 'weather-form')
    await weather.find('[data-testid="weather-entity"]').setValue('weather.garden')
    await weather.find('[data-testid="save"]').trigger('click')
    await flushPromises()
    await weather.find('[data-testid="weather-off"]').trigger('click')
    await flushPromises()

    expect(sent).toEqual([
      { method: 'PUT', url: '/api/settings/weather', body: { entity_id: 'weather.garden', poll_seconds: 600 } },
      { method: 'DELETE', url: '/api/settings/weather', body: undefined },
    ])
  })

  it('shows why the alarm can\'t be turned off', async () => {
    features = featureSettings({ alarm: { entity_id: 'sensor.phone_next_alarm', poll_seconds: 300 } })
    featureWrite = () => {
      throw fieldRefusal({}, ['displays[0].night_text: is next_alarm, but there is no "alarm" block'])
    }
    const wrapper = await mountAt(HomeAssistantPage, '/settings/home-assistant')
    await form(wrapper, 'alarm-form').find('[data-testid="alarm-off"]').trigger('click')
    await flushPromises()

    expect(wrapper.find('[data-testid="alarm-problem"]').text()).toContain('is next_alarm')
  })

  it('edits the timers: which displays one shows on, and a new entity', async () => {
    const wrapper = await mountAt(HomeAssistantPage, '/settings/home-assistant')
    const timers = form(wrapper, 'timers-form')
    // timer.pasta shows on every display: unticking the hallway leaves the kitchen.
    await timers.findAll('[data-testid="timer-entity"]')[1]!.find('[data-testid="timer-display-hallway"]').setValue(false)
    await timers.find('[data-testid="timer-add"]').trigger('click')
    await timers.findAll('[data-testid="timer-entity-id"]')[2]!.setValue('timer.eggs')
    await timers.find('[data-testid="save"]').trigger('click')
    await flushPromises()

    expect(sent[0]!.body).toEqual({
      entities: [
        { entity_id: 'sensor.kitchen_speaker_timers', displays: ['kitchen'] },
        { entity_id: 'timer.pasta', displays: ['kitchen'] },
        { entity_id: 'timer.eggs' },
      ],
      poll_seconds: 30,
      done_seconds: 60,
    })
  })

  it('adds a camera, with an id made from its name', async () => {
    const wrapper = await mountAt(HomeAssistantPage, '/settings/home-assistant')
    await wrapper.find('[data-testid="camera-add-open"]').trigger('click')
    const camera = wrapper.find('[data-testid="camera-form"]')
    await camera.find('[data-testid="camera-name"]').setValue('Back garden')
    expect(camera.find<HTMLInputElement>('[data-testid="camera-id"]').element.value).toBe('back-garden')
    await camera.find('[data-testid="camera-url"]').setValue('http://go2rtc.local:1984/api/frame.jpeg?src=garden')
    await camera.trigger('submit')
    await flushPromises()

    expect(sent).toEqual([{ method: 'POST', url: '/api/settings/cameras', body: { id: 'back-garden', name: 'Back garden', url: 'http://go2rtc.local:1984/api/frame.jpeg?src=garden', kind: 'auto' } }])
    expect(wrapper.find('[data-testid="cameras-note"]').text()).toBe('Added the camera Back garden.')
  })

  it('edits a camera without asking for its address again', async () => {
    const wrapper = await mountAt(HomeAssistantPage, '/settings/home-assistant')
    await wrapper.find('[data-testid="camera-edit"]').trigger('click')
    const camera = wrapper.find('[data-testid="camera-form"]')
    expect(camera.find<HTMLInputElement>('[data-testid="camera-url"]').element.value).toBe('')
    expect(camera.text()).toContain('Saved: go2rtc.local:1984/api/stream.mp4.')
    await camera.find('[data-testid="camera-kind"]').setValue('page')
    await camera.find('[data-testid="save"]').trigger('click')
    await flushPromises()

    expect(sent).toEqual([{ method: 'PUT', url: '/api/settings/cameras/front_door', body: { name: 'Front door', kind: 'page' } }])
  })

  it('adds a trigger in the form: an entity, the displays, and an action', async () => {
    const wrapper = await mountAt(HomeAssistantPage, '/settings/home-assistant')
    await wrapper.find('[data-testid="trigger-add-open"]').trigger('click')
    const trigger = wrapper.find('[data-testid="trigger-form"]')
    await trigger.find('[data-testid="trigger-id"]').setValue('garage')
    await trigger.find('[data-testid="trigger-entities"]').setValue('binary_sensor.garage_door, binary_sensor.side_gate')
    await trigger.find('[data-testid="trigger-from"]').setValue('off')
    await trigger.find('[data-testid="trigger-display-kitchen"]').setValue(false)
    await trigger.find('[data-testid="trigger-action-seconds"]').setValue('30')
    await trigger.find('[data-testid="trigger-action-add"]').trigger('click')
    await trigger.find('[data-testid="trigger-action-choice"]').setValue('set_overlay')
    await trigger.find('[data-testid="trigger-action-text"]').setValue('Garage open')
    await trigger.find('[data-testid="trigger-action-add"]').trigger('click')
    expect(trigger.findAll('[data-testid="trigger-action"]').map(action => action.text())).toEqual(['Show the camera Front door for 30 seconds, waking the screen', 'Show the message “Garage open”'])
    await trigger.trigger('submit')
    await flushPromises()

    expect(sent).toEqual([{
      method: 'POST',
      url: '/api/settings/triggers',
      body: {
        id: 'garage',
        when: { entity_id: ['binary_sensor.garage_door', 'binary_sensor.side_gate'], from: ['off'], to: ['on'] },
        displays: ['hallway'],
        actions: [{ type: 'set_camera', camera: 'front_door', seconds: 30, wake: true }, { type: 'set_overlay', overlay: { text: 'Garage open' } }],
      },
    }])
    expect(wrapper.find('[data-testid="triggers-note"]').text()).toContain('Added the trigger garage')
  })

  it('edits a trigger to wait for an event, and shows a refused field under it', async () => {
    featureWrite = () => {
      throw fieldRefusal({ 'when.event_type': 'must be an event type like "doorbell_pressed"' })
    }
    const wrapper = await mountAt(HomeAssistantPage, '/settings/home-assistant')
    await wrapper.find('[data-testid="trigger-edit"]').trigger('click')
    const trigger = wrapper.find('[data-testid="trigger-form"]')
    await trigger.find('[data-testid="trigger-kind-event"]').setValue(true)
    await trigger.find('[data-testid="trigger-event"]').setValue('door bell')
    await trigger.find('[data-testid="save"]').trigger('click')
    await flushPromises()

    expect(sent[0]!.body).toMatchObject({ when: { event_type: 'door bell' } })
    expect(trigger.find('[data-testid="field-error"]').text()).toBe('Event type must be an event type like "doorbell_pressed"')
  })

  it('asks for the PIN before a save, then saves', async () => {
    pin = '4821'
    const wrapper = await mountAt(DisplaysPage, '/settings/displays')
    await form(wrapper, 'button-form').find('[data-testid="button-single"]').setValue('none')
    await form(wrapper, 'button-form').find('[data-testid="save"]').trigger('click')
    await flushPromises()

    expect(wrapper.find('[data-testid="pin-dialog"]').exists()).toBe(true)
    await wrapper.find('[data-testid="pin-input"]').setValue('4821')
    await wrapper.find('[data-testid="pin-dialog"] form').trigger('submit')
    await flushPromises()

    expect(sent.map(request => request.url)).toEqual(['/api/settings/button'])
  })
})

describe('the photo editors', () => {
  const form = (wrapper: Awaited<ReturnType<typeof mountAt>>, id: string) => wrapper.find(`[data-testid="${id}"]`)
  /** The page with the settings of one source open. */
  async function openSource(...ids: string[]) {
    const wrapper = await mountAt(PhotosPage, '/settings/photos')
    for (const id of ids) await wrapper.find(`[data-testid="${id}-card"] [data-testid="source-edit"]`).trigger('click')
    return wrapper
  }
  const fieldRefusal = (fields: Record<string, string>, problems: string[] = []) =>
    Object.assign(refusal(400, 'Not saved'), { data: { statusCode: 400, message: 'Not saved', data: { fields, problems } } })

  it('shows the frame and the sources, with the Immich host and no key', async () => {
    const wrapper = await openSource('immich', 'unsplash', 'local')

    expect(wrapper.find<HTMLInputElement>('[data-testid="photo-interval"]').element.value).toBe('60')
    expect(wrapper.find<HTMLInputElement>('[data-testid="photo-cache-mb"]').element.value).toBe('2048')
    expect(wrapper.find<HTMLInputElement>('[data-testid="photo-video-height"]').element.value).toBe('1080')
    const immich = form(wrapper, 'immich-form')
    expect(immich.find<HTMLInputElement>('[data-testid="immich-url"]').element.value).toBe('')
    expect(immich.text()).toContain('Saved: immich.local:2283.')
    expect(immich.find('[data-testid="secret-immich-key"]').attributes('data-state')).toBe('saved')
    expect(immich.find<HTMLInputElement>('[data-testid="immich-albums"]').element.value).toBe('b1f2')
    // Albums are listed and no mode is chosen, so it shows albums: no random filters.
    expect(immich.find('[data-testid="immich-random"]').exists()).toBe(false)
    expect(form(wrapper, 'unsplash-form').find('[data-testid="secret-unsplash-key"]').attributes('data-state')).toBe('not_set')
    expect(wrapper.find<HTMLInputElement>('[data-testid="local-path"]').element.value).toBe('/srv/photos')
    expect(wrapper.find('[data-testid="setup-feed"]').text()).toContain('Family')
    expect(wrapper.find('[data-testid="setup-feed"]').text()).toContain('Immich · 1 album')
  })

  it('saves the frame', async () => {
    const wrapper = await mountAt(PhotosPage, '/settings/photos')
    const frame = form(wrapper, 'photo-frame-form')
    await frame.find('[data-testid="photo-interval"]').setValue('90')
    await frame.find('[data-testid="photo-match-orientation"]').setValue(true)
    await frame.find('[data-testid="photo-cache-mb"]').setValue('512')
    await frame.find('[data-testid="photo-video-long"]').setValue('skip')
    await frame.trigger('submit')
    await flushPromises()

    expect(sent).toEqual([{ method: 'PUT', url: '/api/settings/photos', body: { interval_seconds: 90, match_orientation: true, cache_max_mb: 512, video: { max_seconds: 60, long: 'skip', loop_short: false, max_height: 1080 } } }])
    expect(frame.find('[data-testid="photo-frame-outcome"]').text()).toContain('Saved')
  })

  it('offers to turn the photo frame on when there is no photos block', async () => {
    photoSources = { photos: null, share: photoSourceSettings().share }
    const wrapper = await mountAt(PhotosPage, '/settings/photos')

    expect(wrapper.find('[data-testid="photo-frame-off"]').exists()).toBe(true)
    expect(form(wrapper, 'photo-frame-form').find('[data-testid="save"]').attributes('disabled')).toBeUndefined()
    expect(wrapper.find('[data-testid="immich-card"] [data-testid="source-edit"]').text()).toBe('Set up')
    expect(wrapper.find('[data-testid="setup-no-feeds"]').exists()).toBe(true)
  })

  it('changes Immich to random photos, keeping the address and key', async () => {
    const wrapper = await openSource('immich')
    const immich = form(wrapper, 'immich-form')
    await immich.find('[data-testid="immich-mode"]').setValue('random')
    await immich.find('[data-testid="immich-people"]').setValue('p1, p2')
    await immich.find('[data-testid="immich-after"]').setValue('2020-01-01')
    await immich.trigger('submit')
    await flushPromises()

    expect(sent).toEqual([{
      method: 'PUT',
      url: '/api/settings/photos/immich',
      body: { mode: 'random', album_ids: ['b1f2'], random: { count: 200, person_ids: ['p1', 'p2'], taken_after: '2020-01-01' }, videos: false, live_photos: 'still', animations: true },
    }])
  })

  it('sets up Unsplash with a key and topics, and shows a field the server refused', async () => {
    featureWrite = () => {
      throw fieldRefusal({ refresh_minutes: 'must be at least 10' })
    }
    const wrapper = await openSource('unsplash')
    const unsplash = form(wrapper, 'unsplash-form')
    const advanced = unsplash.find<HTMLDetailsElement>('[data-testid="advanced"]')
    expect(advanced.element.open).toBe(false)
    expect(advanced.find('[data-testid="unsplash-refresh"]').exists()).toBe(true)
    await unsplash.find('[data-testid="secret-unsplash-key"] input').setValue('typed-key')
    await unsplash.find('[data-testid="unsplash-what"]').setValue('topics')
    await unsplash.find('[data-testid="unsplash-value"]').setValue('nature, travel')
    await unsplash.find('[data-testid="unsplash-refresh"]').setValue('5')
    await unsplash.trigger('submit')
    await flushPromises()

    expect(sent[0]!.body).toEqual({ access_key: 'typed-key', topics: ['nature', 'travel'], content_filter: 'high', count: 60, pick: 'random', refresh_minutes: 5 })
    expect(unsplash.find('[data-testid="field-error"]').text()).toBe('List again every must be at least 10')
    // The refused field is under Advanced, which opens to show it.
    expect(advanced.element.open).toBe(true)
  })

  it('turns the folder off, and shows why a source can\'t be', async () => {
    const wrapper = await openSource('local', 'immich')
    await form(wrapper, 'local-form').find('[data-testid="local-off"]').trigger('click')
    await flushPromises()
    featureWrite = () => {
      throw fieldRefusal({}, ['Immich is still the source of the feed family'])
    }
    await form(wrapper, 'immich-form').find('[data-testid="immich-off"]').trigger('click')
    await flushPromises()

    expect(sent.map(({ method, url }) => `${method} ${url}`)).toEqual(['DELETE /api/settings/photos/local', 'DELETE /api/settings/photos/immich'])
    expect(wrapper.find('[data-testid="immich-problem"]').text()).toBe('Immich is still the source of the feed family')
  })

  it('adds a feed from a folder, with an id made from its name', async () => {
    const wrapper = await mountAt(PhotosPage, '/settings/photos')
    await wrapper.find('[data-testid="feed-add-open"]').trigger('click')
    const feed = wrapper.find('[data-testid="feed-form"]')
    // Immich is set up, so a new feed starts from it.
    expect(feed.find<HTMLSelectElement>('[data-testid="feed-source"]').element.value).toBe('immich')
    await feed.find('[data-testid="feed-name"]').setValue('Holidays 2024')
    expect(feed.find<HTMLInputElement>('[data-testid="feed-id"]').element.value).toBe('holidays-2024')
    await feed.find('[data-testid="feed-source"]').setValue('local')
    await feed.find('[data-testid="feed-path"]').setValue('/srv/photos/holidays')
    await feed.find('[data-testid="feed-videos"]').setValue('on')
    await feed.trigger('submit')
    await flushPromises()

    expect(sent).toEqual([{ method: 'POST', url: '/api/settings/photos/feeds', body: { id: 'holidays-2024', name: 'Holidays 2024', local: { path: '/srv/photos/holidays', videos: true } } }])
    expect(wrapper.find('[data-testid="feeds-note"]').text()).toBe('Added the feed Holidays 2024.')
  })

  it('edits a feed, keeping what the form doesn\'t show', async () => {
    const wrapper = await mountAt(PhotosPage, '/settings/photos')
    await wrapper.find('[data-testid="feed-edit"]').trigger('click')
    const feed = wrapper.find('[data-testid="feed-form"]')
    await feed.find('[data-testid="feed-albums"]').setValue('c3, d4')
    await feed.find('[data-testid="save"]').trigger('click')
    await flushPromises()

    expect(sent).toEqual([{ method: 'PUT', url: '/api/settings/photos/feeds/family', body: { name: 'Family', immich: { album_ids: ['c3', 'd4'], random: { count: 50 } } } }])
  })

  it('removes a feed after asking, and shows what still uses it', async () => {
    featureWrite = () => {
      throw fieldRefusal({}, ['The feed family is still shown by the layout Kitchen'])
    }
    const wrapper = await mountAt(PhotosPage, '/settings/photos')
    await wrapper.find('[data-testid="feed-edit"]').trigger('click')
    await wrapper.find('[data-testid="feed-remove"]').trigger('click')
    await wrapper.find('[data-testid="confirm-ok"]').trigger('click')
    await flushPromises()

    expect(sent).toEqual([{ method: 'DELETE', url: '/api/settings/photos/feeds/family', body: undefined }])
    expect(wrapper.find('[data-testid="feed-problem"]').text()).toBe('The feed family is still shown by the layout Kitchen')
  })

  it('turns sharing off', async () => {
    const wrapper = await openSource('share')
    expect(wrapper.find('[data-testid="share-card"] [data-testid="provider-status"]').text()).toBe('On')
    const share = form(wrapper, 'share-form')
    await share.find('[data-testid="share-enabled"]').setValue(false)
    await share.find('[data-testid="share-keep"]').setValue('0')
    await share.trigger('submit')
    await flushPromises()

    expect(sent).toEqual([{ method: 'PUT', url: '/api/settings/share', body: { enabled: false, hold_minutes: 5, keep_days: 0, max_mb: 2000, max_video_seconds: 120 } }])
  })
})

describe('the backup', () => {
  it('downloads the backup behind the PIN, warning before it holds the secrets', async () => {
    pin = '13572468'
    const created = vi.fn(() => 'blob:backup')
    const revoked = vi.fn()
    Object.assign(URL, { createObjectURL: created, revokeObjectURL: revoked })
    const clicked = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {})
    const wrapper = await mountAt(SystemPage, '/settings/system')
    const backup = wrapper.find('[data-testid="backup-export"]')

    expect(backup.find('[data-testid="backup-secrets-warning"]').exists()).toBe(false)
    await backup.find('[data-testid="backup-secrets"]').setValue(true)
    expect(backup.find('[data-testid="backup-secrets-warning"]').text()).toContain('every token, password and key')
    await backup.find('[data-testid="backup-download"]').trigger('click')
    await flushPromises()

    // No PIN yet: the dialog asks, and the download runs once it is given.
    expect(sent).toEqual([])
    expect(wrapper.find('[data-testid="pin-dialog"]').exists()).toBe(true)
    await wrapper.find('[data-testid="pin-input"]').setValue('13572468')
    await wrapper.find('[data-testid="pin-dialog"] form').trigger('submit')
    await flushPromises()

    expect(sent).toEqual([{ method: 'POST', url: '/api/settings/export', body: { secrets: true, star_counts: false } }])
    expect(created).toHaveBeenCalledOnce()
    expect(clicked).toHaveBeenCalledOnce()
    expect(backup.find('[data-testid="backup-done"]').text()).toMatch(/^Downloaded wallcal-backup-\d{4}-\d{2}-\d{2}\.zip\.$/)
    clicked.mockRestore()
  })
  it('checks a file, shows what it would change, asks for a missing secret, then imports and loads the cards again', async () => {
    const wrapper = await mountAt(SystemPage, '/settings/system')
    const box = wrapper.find('[data-testid="backup-import"]')
    expect(box.find('[data-testid="import-check"]').attributes('disabled')).toBeDefined()

    const input = box.find('[data-testid="import-file"]')
    Object.defineProperty(input.element, 'files', { value: [new File(['zip'], 'wallcal-backup.zip', { type: 'application/zip' })] })
    await input.trigger('change')
    await box.find('[data-testid="import-mode-merge"]').setValue(true)
    await box.find('[data-testid="import-check"]').trigger('click')
    await flushPromises()

    expect(sent).toEqual([{ method: 'POST', url: '/api/settings/import', body: { file: 'file:wallcal-backup.zip', mode: 'merge', apply: 'false', secrets: '{}' } }])
    expect(box.find('[data-testid="import-change-layouts"]').text()).toBe('Layouts: adds Kitchen; removes Study')
    expect(box.find('[data-testid="import-change-art"]').text()).toBe('Special day pictures: adds 2')
    expect(box.find('[data-testid="import-change-tiles"]').exists()).toBe(false)
    expect(box.find('[data-testid="import-apply"]').attributes('disabled')).toBeDefined()

    await box.find('[data-testid="import-secret-homeassistant_token"]').setValue('typed-token')
    expect(box.find('[data-testid="import-apply"]').attributes('disabled')).toBeUndefined()
    const loads = gets('/api/settings/connection-settings').length
    await box.find('[data-testid="import-apply"]').trigger('click')
    await flushPromises()

    expect(sent[1]).toEqual({ method: 'POST', url: '/api/settings/import', body: { file: 'file:wallcal-backup.zip', mode: 'merge', apply: 'true', secrets: '{"homeassistant_token":"typed-token"}' } })
    expect(wrapper.find('[data-testid="import-done"]').text()).toContain('Imported')
    expect(wrapper.find('[data-testid="import-pi-done"]').text()).toBe('3 Pi agent settings for hallway: not sent, as the Pi isn\'t connected. Change them on the Displays tab when it is')
    expect(wrapper.find('[data-testid="import-preview"]').exists()).toBe(false)
    expect(gets('/api/settings/connection-settings').length).toBe(loads + 1)
  })
})
