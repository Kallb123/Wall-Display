import { join } from 'node:path'
import { expect, test } from '@playwright/test'
import type { Page } from '@playwright/test'
import { displayStateSchema } from '../../shared/display'
import type { CalendarStatus, ConnectionSettings, ConnectionsStatus, DisplayPreferences, DisplaySetupStatus, DisplayStatus, PhotoSourceSettings, PhotosSettingsStatus, PreferencesStatus, SharedPreferences } from '../../shared/settings'
import type { SharedPhotosStatus } from '../../shared/sharing'
import type { StarChart, StarSettingsEntry } from '../../shared/stars'
import { NOW, fontsReady } from './helpers'

// The settings pages (architecture §7.6) at a laptop's size, in both of the
// device's colour schemes. The server's /api/displays is the real one (the
// pages read the wall's time zone from it), as are the people, the button, the
// time zone and the Home Assistant features; the rest of /api/settings and
// /api/remote are played by the test, with the clock frozen at the same moment
// as the other specs so "2 minutes ago", "Today" and "Tomorrow" stay put.

test.use({ viewport: { width: 1280, height: 800 }, deviceScaleFactor: 1 })

// Each display's setup, for its Setup panel: the hallway starts on the agenda, the kitchen as usual.
const displaySetup: DisplaySetupStatus = {
  displays: [
    { id: 'hallway', name: 'Hallway', initial_state: { view: 'agenda' }, monitor: null },
    { id: 'kitchen', name: 'Kitchen', initial_state: null, monitor: null },
  ],
  homeassistant: true,
  photos: true,
  photo_sources: ['immich', 'unsplash', 'shared'],
}

const minutesAgo = (minutes: number) => new Date(NOW.getTime() - minutes * 60_000).toISOString()

const household = { id: 'home', name: 'Household', initial: 'H', colour: '#D9A93F' }
const dad = { id: 'dad', name: 'Dad', initial: 'D', colour: '#7A8A5E' }

const calendars: CalendarStatus[] = [
  {
    id: 'family',
    name: 'Family',
    person: household,
    detect_people: true,
    detect_in: ['title', 'description'],
    source_type: 'ics',
    poll_seconds: 900,
    syncing: true,
    last_attempt_at: minutesAgo(2),
    last_success_at: minutesAgo(2),
    last_error: null,
    event_count: 124,
    fallbacks: [
      { title: 'Parents\' evening', start: '2026-10-28T17:30:00Z', all_day: false, start_date: null, occurrences: 1 },
      { title: 'Dentist', start: '2026-10-29T00:00:00Z', all_day: true, start_date: '2026-10-29', occurrences: 1 },
      { title: 'Violin practice', start: '2026-10-31T10:00:00Z', all_day: false, start_date: null, occurrences: 4 },
      { title: 'Grandma visiting', start: '2026-11-07T00:00:00Z', all_day: true, start_date: '2026-11-07', occurrences: 1 },
    ],
  },
  {
    id: 'bins',
    name: 'Bin collection',
    person: household,
    detect_people: 'anywhere',
    detect_in: ['title'],
    source_type: 'homeassistant',
    poll_seconds: 3600,
    syncing: true,
    last_attempt_at: minutesAgo(1),
    last_success_at: minutesAgo(185),
    last_error: 'Home Assistant refused the token (401)',
    event_count: 18,
    fallbacks: [],
  },
  {
    id: 'dad-work',
    name: 'Dad\'s work',
    person: dad,
    detect_people: false,
    detect_in: ['title', 'description'],
    source_type: 'ics',
    poll_seconds: 300,
    syncing: true,
    last_attempt_at: minutesAgo(4),
    last_success_at: minutesAgo(4),
    last_error: null,
    event_count: 57,
    fallbacks: [],
  },
]

const displays: DisplayStatus[] = [
  {
    id: 'hallway',
    name: 'Hallway',
    theme: 'light',
    style: 'soft', styles: {},
    state: displayStateSchema.parse({
      view: 'agenda',
      brightness: 80,
      overlay: { text: 'Bins out tonight', icon: 'trash', until: '2026-10-28T14:30:00.000Z' },
    }),
    sockets: { display: 1, remote: 2 },
    mqtt: 'connected',
    mqtt_error: null,
    monitor: null,
    pi_screen_backend: null,
  },
  {
    id: 'kitchen',
    name: 'Kitchen',
    theme: 'dark',
    style: 'classic', styles: {},
    state: displayStateSchema.parse({ view: 'month', month: '2026-11', screen: 'off', brightness: 40, photo_source: 'google' }),
    sockets: { display: 0, remote: 0 },
    mqtt: 'disconnected',
    mqtt_error: 'Connection refused',
    monitor: null,
    pi_screen_backend: null,
  },
]

const connections: ConnectionsStatus = {
  mqtt: { configured: true, broker: 'mqtt://mosquitto:1883', discovery: true, connected: 1, total: 2 },
  homeassistant: { configured: true, state: 'error', error: 'Home Assistant refused the token (401)', checked_at: minutesAgo(1) },
}

const MB = 1024 * 1024

const photos: PhotosSettingsStatus = {
  configured: true,
  interval_seconds: 60,
  match_orientation: true,
  cache_bytes: 1536 * MB,
  cache_max_bytes: 2048 * MB,
  cache_by_kind: { photo: 1100 * MB, animation: 36 * MB, video: 400 * MB },
  transcoding: {
    available: true,
    waiting: 2,
    current: { id: 'immich:5d1e0f6a-3b7c-4e2d-9a18-7c4b2e6f0a93', kind: 'video', name: 'IMG_4127.MOV', feed: 'immich', feed_name: 'Immich' },
  },
  unplayable: [
    { id: 'local:clips/party.webm', kind: 'video', name: 'party.webm', feed: 'local', feed_name: 'Local folder', reason: 'ffmpeg could not read the file' },
  ],
  unplayable_count: 1,
  google_ignored: false,
  providers: [
    { id: 'immich', source: 'immich', name: 'Immich', mode: 'albums', where: 'immich.local:2283', photos: 1240, kinds: { photo: 1180, animation: 12, video: 48 }, cached: 312, last_success_at: minutesAgo(7), last_error: null },
    { id: 'family', source: 'immich', name: 'Family', mode: 'albums', where: 'immich.local:2283', photos: 86, kinds: { photo: 80, animation: 0, video: 6 }, cached: 24, last_success_at: minutesAgo(7), last_error: null },
    { id: 'local', source: 'local', name: 'Local folder', mode: null, where: '/photos', photos: 0, kinds: { photo: 0, animation: 0, video: 0 }, cached: 36, last_success_at: minutesAgo(190), last_error: 'The photo folder is not there' },
  ],
  feeds: [
    { id: 'immich', name: 'Immich', source: 'immich' },
    { id: 'local', name: 'Local folder', source: 'local' },
  ],
}

const hallwayPreferences: DisplayPreferences = {
  theme: 'light',
  highlight_font: 'caprasimo',
  style: 'soft', styles: {},
  week_start: 'monday',
  month_return_minutes: 5,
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
}

const sharedPreferences: SharedPreferences = {
  photo_interval_seconds: 60,
  off_after_minutes: 10,
  quiet_hours: null,
  night_action: 'none',
  night_layout: null,
  night_below_lux: null,
  night_above_lux: null,
  min_step: 5,
  smoothing_seconds: 30,
}

/** The user's own layout for a dark room, for the choice on the Every display card. */
const nightClock = { rows: [{ size: 1, panes: [{ component: 'night', size: 1 }] }] }
const bedtime = { id: 'bedtime', name: 'Bedtime', landscape: nightClock, portrait: nightClock, options: {}, photo_feed: null, created_at: '2026-10-01T10:00:00.000Z', updated_at: '2026-10-01T10:00:00.000Z' }

// The kitchen's values differ from the hallway's, so the shot shows both kinds of field.
const preferences: PreferencesStatus = {
  displays: [
    { id: 'hallway', name: 'Hallway', values: hallwayPreferences },
    {
      id: 'kitchen',
      name: 'Kitchen',
      values: { ...hallwayPreferences, theme: 'dark', style: 'classic', styles: {}, week_start: 'sunday', night_text: 'first_event', orientation: 'portrait', schedule: 'kitchen-week', resume_after_minutes: 15 },
    },
  ],
  shared: {
    values: { ...sharedPreferences, night_action: 'night_view', night_layout: 'bedtime', night_below_lux: 5, quiet_hours: { from: '22:00', to: '07:00' } },
  },
  photos_configured: true,
  alarm_configured: true,
  mqtt_configured: true,
}

/** Plays the settings API, with the clock frozen before the page loads. */
/** One pool, mixing a search that can't run (no Unsplash block) with a local feed that is working. */
const photoPools = {
  configured: true,
  unsplash_available: false,
  immich_available: true,
  immich_media: { videos: false, live_photos: 'still', animations: true },
  feeds: photos.configured ? photos.feeds : [],
  pools: [{
    id: 'mountains',
    name: 'Mountains and the family',
    sources: [{ kind: 'unsplash_search', query: 'mountain lake', orientation: 'landscape' }, { kind: 'immich_album', album_id: '0b6a1c2e-9d4f-4c1a-8e55-2f7a3b9d0c11' }, { kind: 'feed', feed: 'local' }],
    created_at: '2026-10-01T10:00:00.000Z',
    updated_at: '2026-10-01T10:00:00.000Z',
    status: [
      { photos: 0, kinds: { photo: 0, animation: 0, video: 0 }, cached: 0, last_success_at: null, last_error: null, problem: 'the config has no photos.unsplash block' },
      { photos: 214, kinds: { photo: 209, animation: 2, video: 3 }, cached: 60, last_success_at: minutesAgo(7), last_error: null, problem: null },
      { photos: 0, kinds: { photo: 0, animation: 0, video: 0 }, cached: 36, last_success_at: minutesAgo(190), last_error: 'The photo folder is not there', problem: null },
    ],
    used_by: ['Kitchen'],
  }],
}

const SHARED_A = 'a'.repeat(64)
const SHARED_B = 'b'.repeat(64)

/** The Shared list: two photos, one of them on the wall now. The pictures are the fixture photos, answered for the `/shared/<id>.webp` addresses. */
const sharedPhotos: SharedPhotosStatus = {
  enabled: true,
  hold_minutes: 5,
  keep_days: 90,
  max_mb: 2000,
  bytes: 9 * MB,
  count: 2,
  photos: [
    { id: SHARED_A, url: `/shared/${SHARED_A}.webp`, width: 1600, height: 1067, caption: 'Isla\'s first day', taken_at: minutesAgo(1500), shared_at: minutesAgo(12), display_id: 'hallway', on_show: true },
    { id: SHARED_B, url: `/shared/${SHARED_B}.webp`, width: 900, height: 1350, caption: null, taken_at: null, shared_at: minutesAgo(3000), display_id: 'kitchen', on_show: false },
  ],
}

const SHARED_PICTURES: Record<string, string> = { [SHARED_A]: 'sunset-landscape.jpg', [SHARED_B]: 'tall-portrait.jpg' }

/** The photo sources as the Photos tab edits them. Played, as the real folder's path is the machine's own. */
const photoSources: PhotoSourceSettings = {
  photos: {
    interval_seconds: 60,
    match_orientation: true,
    cache_max_mb: 2048,
    video: { max_seconds: 60, long: 'trim', loop_short: false, max_height: 1080 },
    immich: { where: 'immich.local:2283', api_key: 'saved', mode: null, album_ids: ['b1f2'], random: { count: 200, person_ids: [], taken_after: null, taken_before: null }, videos: true, live_photos: 'still', animations: true },
    unsplash: null,
    local: { path: '/photos', videos: false, animations: true },
    feeds: [{ id: 'family', name: 'Family', source: 'immich', immich: { album_ids: ['c3'], random: { count: 50 } } }],
  },
  share: { enabled: true, hold_minutes: 5, keep_days: 90, max_mb: 2000, max_video_seconds: 120 },
}

const connectionSettings: ConnectionSettings = {
  homeassistant: { url: 'http://homeassistant.local:8123', token: 'saved' },
  mqtt: { url: 'mqtt://mosquitto:1883', username: 'saved', password: 'saved', client_id: 'wallcal', discovery: true, discovery_prefix: 'homeassistant' },
  pin: 'not_set',
}

async function playSettings(page: Page, status: ConnectionsStatus = connections, pinRequired = false, photosStatus: PhotosSettingsStatus = photos, sharedStatus: SharedPhotosStatus | null = sharedPhotos) {
  await page.clock.setFixedTime(NOW)
  // The built app is served on its own here, so GET /api/shared is played too. `null` is a server without the route.
  await page.route('**/api/shared', route => sharedStatus ? route.fulfill({ json: sharedStatus }) : route.fulfill({ status: 404, json: { statusCode: 404, message: 'Not found' } }))
  await page.route('**/shared/*.webp', (route) => {
    const id = /\/shared\/([0-9a-f]{64})\.webp$/.exec(route.request().url())?.[1]
    const file = id ? SHARED_PICTURES[id] : undefined
    return file ? route.fulfill({ path: join(import.meta.dirname, '..', 'fixtures', 'photos', file), contentType: 'image/jpeg' }) : route.fulfill({ status: 404 })
  })
  await page.route('**/api/settings/calendars', route => route.fulfill({ json: calendars }))
  await page.route('**/api/settings/event-styles', route => route.fulfill({ json: { styles: [{ match: 'food', match_in: ['title'], colour: '#6BA368', icon: '🍔' }] } }))
  await page.route('**/api/settings/bins', route => route.fulfill({ json: { remind_from: '18:00', types: [{ name: 'Recycling', match: 'recycling', match_in: ['title'], colour: '#2F6FBF', initial: 'R' }] } }))
  await page.route('**/api/layouts', route => route.fulfill({ json: [bedtime] }))
  await page.route('**/api/settings/displays', route => route.fulfill({ json: displays }))
  await page.route('**/api/settings/display-settings', route => route.fulfill({ json: displaySetup }))
  await page.route('**/api/settings/connections', route => route.fulfill({ json: status }))
  await page.route('**/api/settings/photos', route => route.fulfill({ json: photosStatus }))
  await page.route('**/api/settings/photo-settings', route => route.fulfill({ json: photosStatus.configured ? photoSources : { ...photoSources, photos: null } }))
  await page.route('**/api/settings/connection-settings', route => route.fulfill({ json: connectionSettings }))
  await page.route('**/api/photo-pools', route => route.fulfill({ json: photoPools }))
  await page.route('**/api/settings/preferences', route => route.fulfill({ json: preferences }))
  await page.route('**/api/schedules', route => route.fulfill({ json: [{ id: 'kitchen-week', name: 'Kitchen week', entries: [] }, { id: 'holiday', name: 'Holiday', entries: [] }] }))
  await page.route('**/api/remote', route => route.fulfill({ json: { pin_required: pinRequired } }))
}

const starPeople: StarSettingsEntry[] = [
  { id: 'isla', name: 'Isla', initial: 'I', colour: '#D27FA0', enabled: true, period: 'week', goal: 6 },
  { id: 'theo', name: 'Theo', initial: 'T', colour: '#5F94C4', enabled: true, period: 'day', goal: 3 },
  { id: 'poppy', name: 'Poppy', initial: 'P', colour: '#9A7BC4', enabled: false, period: 'week', goal: null },
]

const starChart: StarChart = {
  people: starPeople.filter(person => person.enabled).map(({ id, name, initial, colour, period, goal }) => ({ id, name, initial, colour, period, goal })),
  counts: {
    isla: { '2026-10-26': 2, '2026-10-27': 3, '2026-10-28': 2 },
    theo: { '2026-10-26': 3, '2026-10-27': 4, '2026-10-28': 2 },
  },
}

async function openPeople(page: Page) {
  await playSettings(page)
  await page.route('**/api/settings/stars', route => route.fulfill({ json: starPeople }))
  await page.route('**/api/stars', route => route.fulfill({ json: starChart }))
  await page.goto('/settings/people')
  await expect(page.getByTestId('tab-people')).toHaveAttribute('aria-current', 'page')
  await expect(page.getByTestId('star-people')).toBeVisible()
  await expect(page.getByTestId('chip-mqtt')).toContainText('1 of 2 connected')
  await fontsReady(page)
}

async function openCalendars(page: Page) {
  await playSettings(page)
  await page.goto('/settings/calendars')
  await expect(page.getByTestId('calendar-card')).toHaveCount(3)
  await expect(page.getByTestId('chip-mqtt')).toContainText('1 of 2 connected')
  // The time zone arrives from /api/displays; the dates are right either side of it, but wait so the shot is the settled page.
  await expect(page.getByTestId('fallback').first()).toContainText('Today')
  await fontsReady(page)
}

async function openDisplays(page: Page) {
  await playSettings(page, { ...connections, homeassistant: { configured: true, state: 'ok', error: null, checked_at: minutesAgo(1) } })
  await page.goto('/settings/displays')
  await expect(page.getByTestId('display-card')).toHaveCount(2)
  await expect(page.getByTestId('shared-card')).toBeVisible()
  await expect(page.getByTestId('chip-homeassistant')).toContainText('Connected')
  await fontsReady(page)
}

async function openPhotos(page: Page, photosStatus: PhotosSettingsStatus = photos, sharedStatus: SharedPhotosStatus | null = sharedPhotos) {
  await playSettings(page, connections, false, photosStatus, sharedStatus)
  await page.goto('/settings/photos')
  await expect(page.getByTestId('tab-photos')).toHaveAttribute('aria-current', 'page')
  await expect(page.getByTestId('cache-card').or(page.getByTestId('photos-off'))).toBeVisible()
  await expect(page.getByTestId('chip-mqtt')).toContainText('1 of 2 connected')
  if (sharedStatus?.enabled && sharedStatus.photos.length > 0) {
    // The thumbnails load lazily, so scroll to them and wait until each is drawn.
    await page.getByTestId('shared-list').scrollIntoViewIfNeeded()
    await expect.poll(() => page.locator('[data-testid="shared-photo"] img').evaluateAll(images => images.every(image => (image as HTMLImageElement).complete && (image as HTMLImageElement).naturalWidth > 0))).toBe(true)
    await page.evaluate(() => window.scrollTo(0, 0))
  }
  await fontsReady(page)
}

test.describe('light', () => {
  test('Calendars looks right', async ({ page }) => {
    await openCalendars(page)

    await expect(page).toHaveScreenshot('calendars-light.png', { fullPage: true })
  })

  test('Displays looks right', async ({ page }) => {
    await openDisplays(page)

    await expect(page).toHaveScreenshot('displays-light.png', { fullPage: true })
  })

  test('Photos looks right', async ({ page }) => {
    await openPhotos(page)

    await expect(page.locator('[data-provider]')).toHaveCount(3)
    await expect(page.getByTestId('shared-photo')).toHaveCount(2)
    await expect(page).toHaveScreenshot('photos-light.png', { fullPage: true })
  })

  test('Photos looks right with no photos block', async ({ page }) => {
    await openPhotos(page, { configured: false })

    await expect(page).toHaveScreenshot('photos-off-light.png', { fullPage: true })
  })

  test('paints the page with the theme background to the edges', async ({ page }) => {
    await openCalendars(page)

    await expect(page.locator('html')).toHaveCSS('background-color', 'rgb(245, 234, 216)')
    await expect(page.locator('body')).toHaveCSS('background-color', 'rgb(245, 234, 216)')
    await expect(page.locator('html')).toHaveCSS('color-scheme', 'light')
  })
})

test.describe('dark', () => {
  test.use({ colorScheme: 'dark' })

  test('Calendars looks right', async ({ page }) => {
    await openCalendars(page)

    await expect(page).toHaveScreenshot('calendars-dark.png', { fullPage: true })
  })

  test('Displays looks right', async ({ page }) => {
    await openDisplays(page)

    await expect(page).toHaveScreenshot('displays-dark.png', { fullPage: true })
  })

  test('Photos looks right', async ({ page }) => {
    await openPhotos(page)

    await expect(page.locator('[data-provider]')).toHaveCount(3)
    await expect(page.getByTestId('shared-photo')).toHaveCount(2)
    await expect(page).toHaveScreenshot('photos-dark.png', { fullPage: true })
  })

  test('paints the page with the theme background to the edges', async ({ page }) => {
    await openCalendars(page)

    await expect(page.locator('html')).toHaveCSS('background-color', 'rgb(46, 43, 37)')
    await expect(page.locator('body')).toHaveCSS('background-color', 'rgb(46, 43, 37)')
    await expect(page.locator('html')).toHaveCSS('color-scheme', 'dark')
  })
})

test.describe('People, with the star charts', () => {
  test('looks right on a laptop', async ({ page }) => {
    await openPeople(page)

    await expect(page).toHaveScreenshot('people-light.png', { fullPage: true })
  })

  test.describe('on a phone, dark', () => {
    test.use({ viewport: { width: 390, height: 844 }, colorScheme: 'dark' })

    test('looks right', async ({ page }) => {
      await openPeople(page)

      await expect(page).toHaveScreenshot('people-phone-dark.png', { fullPage: true })
    })
  })
})

// The connections are played; the other settings are the real server's, from the visual config.
for (const [tab, name, card] of [['home-assistant', 'Home Assistant', 'triggers-card'], ['system', 'System', 'time-zone-card']] as const) {
  test(`${name} looks right`, async ({ page }) => {
    await playSettings(page)
    await page.goto(`/settings/${tab}`)
    await expect(page.getByTestId(card)).toBeVisible()
    await expect(page.getByTestId('connections-editor').locator('.cx-section').first()).toBeVisible()
    await expect(page.getByTestId('chip-mqtt')).toContainText('1 of 2 connected')
    await fontsReady(page)

    await expect(page).toHaveScreenshot(`${tab}.png`, { fullPage: true })
  })
}

test.describe('on a tablet held upright', () => {
  test.use({ viewport: { width: 768, height: 1024 } })

  test('Calendars looks right', async ({ page }) => {
    await openCalendars(page)

    await expect(page).toHaveScreenshot('calendars-tablet.png', { fullPage: true })
  })

  test('Displays looks right', async ({ page }) => {
    await openDisplays(page)

    await expect(page).toHaveScreenshot('displays-tablet.png', { fullPage: true })
  })
})

test('a display\'s sections open under their summaries', async ({ page }) => {
  await openDisplays(page)
  const look = page.getByTestId('display-look').first()
  await look.getByTestId('look-edit').click()

  await expect(look.getByTestId('theme-light')).toBeChecked()
  await expect(look).toHaveScreenshot('display-look-open.png')
})

test('a display\'s sections open under their summaries, on a phone', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 })
  await openDisplays(page)
  const timing = page.getByTestId('display-timing').nth(1)
  await timing.getByTestId('timing-edit').click()

  await expect(timing.getByTestId('schedule')).toHaveValue('kitchen-week')
  await expect(timing).toHaveScreenshot('display-timing-open-phone.png')
})

test('Advanced opens to the rarely changed settings of a form', async ({ page }) => {
  await openPhotos(page)
  const card = page.getByTestId('photo-frame-card')
  await expect(card.getByTestId('photo-cache-mb')).toBeHidden()
  await card.getByTestId('advanced-toggle').click()

  await expect(card.getByTestId('photo-cache-mb')).toHaveValue('2048')
  await expect(card).toHaveScreenshot('photo-frame-advanced-open.png')
})

test('a photo source opens its settings under its status, on a phone', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 })
  await openPhotos(page)
  const card = page.getByTestId('local-card')
  await card.getByTestId('source-edit').click()

  await expect(card.getByTestId('local-path')).toHaveValue('/photos')
  await expect(card).toHaveScreenshot('photo-source-open-phone.png')
})

test('the Photos tab says what the Shared list will hold when it is empty', async ({ page }) => {
  await openPhotos(page, photos, { ...sharedPhotos, photos: [], count: 0, bytes: 0 })

  await expect(page.getByTestId('shared-empty')).toHaveText('Photos shared to the wall will be listed here.')
  await expect(page.getByTestId('shared-summary')).toContainText('0 photos')
})

test('the Photos tab has no Shared list when sharing is off', async ({ page }) => {
  await openPhotos(page, photos, { ...sharedPhotos, enabled: false, photos: [], count: 0 })

  await expect(page.getByTestId('shared-section')).toHaveCount(0)
})

test('the Photos tab has no Shared list, and no error, when the server has no such route', async ({ page }) => {
  await openPhotos(page, photos, null)

  await expect(page.getByTestId('shared-section')).toHaveCount(0)
  await expect(page.getByTestId('unreachable')).toHaveCount(0)
})

test('deleting a shared photo asks first, and sends the PIN', async ({ page }) => {
  await playSettings(page, connections, true)
  const deletes: (string | undefined)[] = []
  await page.route(`**/api/shared/${SHARED_B}`, async (route) => {
    const pin = route.request().headers()['x-wallcal-pin']
    deletes.push(pin)
    if (pin === '4821') await route.fulfill({ status: 204, body: '' })
    else await route.fulfill({ status: 401, json: { statusCode: 401, message: 'PIN required' } })
  })
  await page.route('**/api/remote/pin', route => route.fulfill(route.request().headers()['x-wallcal-pin'] === '4821'
    ? { status: 200, body: '' }
    : { status: 401, json: { statusCode: 401, message: 'Wrong PIN' } }))
  await page.goto('/settings/photos')
  await expect(page.getByTestId('shared-photo')).toHaveCount(2)

  await page.locator(`[data-photo="${SHARED_B}"]`).getByTestId('shared-delete').click()
  await expect(page.getByTestId('confirm-dialog')).toBeVisible()
  await page.getByTestId('confirm-ok').click()
  await expect(page.getByTestId('pin-dialog')).toBeVisible()
  await page.getByTestId('pin-input').fill('4821')
  await page.getByTestId('pin-submit').click()

  await expect(page.getByTestId('pin-dialog')).toHaveCount(0)
  await expect.poll(() => deletes).toEqual([undefined, '4821'])
})

test('Photos refresh asks for the PIN, then refreshes with it', async ({ page }) => {
  await playSettings(page, connections, true)
  const refreshes: (string | undefined)[] = []
  await page.route('**/api/settings/photos/refresh', async (route) => {
    const pin = route.request().headers()['x-wallcal-pin']
    refreshes.push(pin)
    if (pin === '4821') await route.fulfill({ json: photos })
    else await route.fulfill({ status: 401, json: { statusCode: 401, message: 'PIN required' } })
  })
  await page.route('**/api/remote/pin', route => route.fulfill(route.request().headers()['x-wallcal-pin'] === '4821'
    ? { status: 200, body: '' }
    : { status: 401, json: { statusCode: 401, message: 'Wrong PIN' } }))
  await page.goto('/settings/photos')
  await expect(page.locator('[data-provider]')).toHaveCount(3)
  await fontsReady(page)

  await page.getByTestId('refresh').click()
  await expect(page.getByTestId('pin-dialog')).toBeVisible()
  await page.getByTestId('pin-input').fill('4821')
  await page.getByTestId('pin-submit').click()

  await expect(page.getByTestId('pin-dialog')).toHaveCount(0)
  await expect.poll(() => refreshes).toEqual([undefined, '4821'])
})

test('opens /settings on the Calendars tab, and the tabs move between pages', async ({ page }) => {
  await playSettings(page)
  await page.goto('/settings')

  await expect(page).toHaveURL(/\/settings\/calendars$/)
  await expect(page.getByTestId('tab-calendars')).toHaveAttribute('aria-current', 'page')

  await page.getByTestId('tab-displays').click()

  await expect(page).toHaveURL(/\/settings\/displays$/)
  await expect(page.getByTestId('tab-displays')).toHaveAttribute('aria-current', 'page')
  await expect(page.getByTestId('tab-calendars')).not.toHaveAttribute('aria-current', 'page')
  await expect(page.getByTestId('display-card')).toHaveCount(2)

  await page.getByTestId('tab-photos').click()
  await expect(page.getByTestId('cache-card')).toBeVisible()
  await page.getByTestId('tab-special-days').click()
  // The real server answers the special days (none in the visual config's data folder, or some: either way the page and its list are there).
  await expect(page.getByTestId('special-days-page')).toBeVisible()
  await expect(page.getByTestId('special-days-list')).toBeVisible()
})

test('links back to the remote', async ({ page }) => {
  await playSettings(page)
  await page.goto('/settings/calendars')

  const link = page.getByTestId('remote-link')
  await expect(link).toHaveAttribute('href', '/remote')
  await link.click()

  await expect(page).toHaveURL(/\/remote$/)
  await expect(page.getByTestId('remote')).toBeVisible()
})

test('Refresh now asks for the PIN, then refreshes with it', async ({ page }) => {
  await playSettings(page, connections, true)
  const refreshes: (string | undefined)[] = []
  await page.route('**/api/refresh', async (route) => {
    const pin = route.request().headers()['x-wallcal-pin']
    refreshes.push(pin)
    if (pin === '4821') await route.fulfill({ json: { calendars: [] } })
    else await route.fulfill({ status: 401, json: { statusCode: 401, message: 'PIN required' } })
  })
  await page.route('**/api/remote/pin', route => route.fulfill(route.request().headers()['x-wallcal-pin'] === '4821'
    ? { status: 200, body: '' }
    : { status: 401, json: { statusCode: 401, message: 'Wrong PIN' } }))
  await page.goto('/settings/calendars')
  await expect(page.getByTestId('calendar-card')).toHaveCount(3)
  await fontsReady(page)

  await page.getByTestId('refresh').click()
  await expect(page.getByTestId('pin-dialog')).toBeVisible()
  await expect(page.getByTestId('pin-input')).toBeFocused()
  await page.getByTestId('pin-input').fill('1111')
  await page.getByTestId('pin-submit').click()
  await expect(page.getByTestId('pin-message')).toHaveText('Wrong PIN')
  // The window, not the whole page: the dialog's scrim covers the window.
  await expect(page).toHaveScreenshot('pin-dialog.png')

  await page.getByTestId('pin-input').fill('4821')
  await page.getByTestId('pin-submit').click()

  await expect(page.getByTestId('pin-dialog')).toHaveCount(0)
  await expect.poll(() => refreshes).toEqual([undefined, '4821'])
  // The PIN is kept under the remote's key, so the remote on this browser won't ask again.
  expect(await page.evaluate(() => localStorage.getItem('wallcal.remote.pin'))).toBe('4821')
})

// The presence panel on the hallway's card (presence-sensing-plan §7), from what the Pi said.
const presenceOk = {
  present: true,
  camera: 'on',
  detail: {
    state: 'ON',
    mode: 'confirm',
    reason: 'radar at 2.1 m, confirmed by camera: 1 person',
    failed: false,
    age_seconds: 4,
    inputs: [
      { id: 'radar', present: true, healthy: true, blind: false, ghosts: 3, distance_m: 2.1 },
      { id: 'camera', present: true, healthy: true, blind: false, ghosts: 0, people: 1, motion: 0.025 },
    ],
  },
}

// Every sensor failed and the Pi went quiet five minutes ago; the camera is blind because it is switched off.
const presenceTrouble = {
  present: true,
  camera: 'off',
  detail: {
    state: 'ON',
    mode: 'confirm',
    reason: 'no input can say, so the last state stands',
    failed: true,
    age_seconds: 300,
    inputs: [
      { id: 'radar', present: null, healthy: false, blind: false, ghosts: 0, distance_m: null },
      { id: 'camera', present: null, healthy: true, blind: true, off: true, ghosts: 0 },
    ],
  },
}

async function openPresence(page: Page, status: object) {
  await page.route('**/api/displays/hallway/presence', route => route.fulfill({ json: status }))
  await openDisplays(page)
  const panel = page.getByTestId('display-presence')
  await expect(panel).toBeVisible()
  await expect(page.getByTestId('presence-input')).toHaveCount(2)
  return panel
}

test.describe('the presence panel', () => {
  test('shows why the wall thinks someone is there, and each sensor', async ({ page }) => {
    const panel = await openPresence(page, presenceOk)

    await expect(panel).toHaveScreenshot('presence.png')
  })

  test('says so when every sensor has failed and the Pi has gone quiet', async ({ page }) => {
    const panel = await openPresence(page, presenceTrouble)

    await expect(page.getByTestId('presence-failed')).toBeVisible()
    await expect(page.getByTestId('presence-stale')).toBeVisible()
    await expect(panel).toHaveScreenshot('presence-trouble.png')
  })

  test.describe('on a phone, dark', () => {
    test.use({ viewport: { width: 390, height: 844 }, colorScheme: 'dark' })

    test('shows why the wall thinks someone is there, and each sensor', async ({ page }) => {
      const panel = await openPresence(page, presenceOk)

      await expect(panel).toHaveScreenshot('presence-phone-dark.png')
    })

    test('says so when every sensor has failed and the Pi has gone quiet', async ({ page }) => {
      const panel = await openPresence(page, presenceTrouble)

      await expect(panel).toHaveScreenshot('presence-trouble-phone-dark.png')
    })
  })
})
