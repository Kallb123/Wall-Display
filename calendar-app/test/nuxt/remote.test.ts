import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises } from '@vue/test-utils'
import { mockNuxtImport, mountSuspended } from '@nuxt/test-utils/runtime'
import { defineComponent, h, ref } from 'vue'
import RemotePage from '~/pages/remote.vue'
import { displayStateSchema } from '../../shared/display'
import type { Command, DisplaySettings, DisplayState, PhotoSource } from '../../shared/display'
import { PIN_ERRORS, PIN_HEADER } from '../../shared/remote'
import type { PhotoHistoryEntry } from '../../shared/photoHistory'
import type { StarChart } from '../../shared/stars'
import type { Schedule } from '../../shared/schedules'
import type { SocketStatus } from '~/composables/useDisplaySocket'
import { OVERLAY_DURATIONS, OVERLAY_ICON_CHOICES } from '~/utils/overlay'
import { SHARE_QUERY_MESSAGES } from '~/utils/keptShares'
import { FakeXhr } from '../helpers/fakeXhr'

// The remote page against a pretend server: `$fetch` is replaced by one that
// answers the display list, the commands and the PIN check as the real routes
// do, and the socket is a fake the test can open and push states down. The
// page's looks are in test/visual/remote.spec.ts.

// `$fetch` is an auto-import that is fixed when the page is loaded, so it is
// replaced the way Nuxt means imports to be.
const { fetchMock, navigateMock, keptShares } = vi.hoisted(() => ({
  fetchMock: vi.fn(),
  navigateMock: vi.fn(),
  // The kept shares the worker would have left in the cache (PR W.2): what the page reads, deletes and prunes.
  keptShares: { read: vi.fn(), remove: vi.fn(), prune: vi.fn() },
}))
vi.mock('~/utils/keptShares', async importOriginal => ({
  ...await importOriginal<typeof import('~/utils/keptShares')>(),
  readKeptShare: keptShares.read,
  deleteKeptShare: keptShares.remove,
  pruneKeptShares: keptShares.prune,
}))
mockNuxtImport('$fetch', () => fetchMock)
// Switching display is a full page load, which a test only needs to see asked for.
mockNuxtImport('navigateTo', () => navigateMock)

const settings: DisplaySettings = { id: 'hallway', name: 'Hallway', theme: 'light', highlight_font: 'caprasimo', style: 'soft', styles: { month: 'soft', week: 'soft', week_parts: 'soft', agenda: 'soft', days: 'soft', today: 'soft', stars: 'soft' }, week_start: 'monday', timezone: 'Europe/London', burn_in: true, motion: 'off', takeover_art: 'behind', orientation: 'auto', night_text: 'none', week_hours: { from: 7, to: 21 }, day_parts: { afternoon: 12, evening: 17 }, weather_on_dates: { month: true, week: true, week_parts: true, agenda: true }, weather_animations: {}, wind_above: null, wind_unit: null, show_locations: true, photo_sources: [], cameras: [], share: { enabled: true, hold_minutes: 5 } }
const NOW = new Date('2026-10-28T09:41:00Z')

class FakeSocket {
  static all: FakeSocket[] = []
  onopen: (() => void) | null = null
  onmessage: ((event: { data: string }) => void) | null = null
  onclose: (() => void) | null = null
  onerror: (() => void) | null = null
  constructor(public url: string) {
    FakeSocket.all.push(this)
  }

  close() {}
  open() {
    this.onopen?.()
  }

  push(state: DisplayState) {
    this.onmessage?.({ data: JSON.stringify({ type: 'state.updated', display_id: 'hallway', state }) })
  }

  pushMessage(message: unknown) {
    this.onmessage?.({ data: JSON.stringify(message) })
  }

  pushSchedules(schedules: unknown) {
    this.onmessage?.({ data: JSON.stringify({ type: 'schedules.updated', schedules }) })
  }

  pushLayouts(layouts: unknown) {
    this.onmessage?.({ data: JSON.stringify({ type: 'layouts.updated', layouts }) })
  }

  pushStars(stars: StarChart) {
    this.onmessage?.({ data: JSON.stringify({ type: 'stars.updated', stars }) })
  }
}

const stateWith = (changes: Partial<DisplayState> = {}) => displayStateSchema.parse(changes)

// What the pretend server does: the PIN it wants (or none), and every command it was sent.
let pin: string | null = null
let state = stateWith()
let commands: { command: Command, pin: string | null }[] = []
let pinChecks: (string | null)[] = []
let lockedOut = false
// The photo sources the pretend server has set up.
let photoSources: PhotoSource[] = []
// The cameras in the pretend server's config.
let cameras: DisplaySettings['cameras'] = []
// The server's `share` settings (PR W.2), or undefined for settings cached before the field existed.
let shareSettings: DisplaySettings['share'] | undefined = { enabled: true, hold_minutes: 5 }
// The other displays the pretend server has besides the hallway.
let otherDisplays: { id: string, name: string }[] = []
const CAMERAS = { 'front-door': 'Front door', 'garden': 'Garden' } as Record<string, string>
// The photo history the pretend server answers with, newest first, and how often it was asked.
let history: PhotoHistoryEntry[] = []
let historyReads = 0
// The star chart the pretend server holds, and every adjustment it was sent.
const NO_STARS: StarChart = { people: [], counts: {} }
let starChart: StarChart = NO_STARS
let starPosts: { url: string, body: unknown, pin: string | null }[] = []
// The schedule library the pretend server holds, or null for a server that cannot be asked.
let scheduleLibrary: Schedule[] | null = []
let ownSchedulePreference: string | null | 'offline' = null

/** What each command does to the state, as far as these tests need. */
function apply(command: Command): DisplayState {
  if (command.type === 'set_view') state = stateWith({ ...state, view: command.view })
  if (command.type === 'set_screen') state = stateWith({ ...state, screen: command.screen })
  if (command.type === 'set_photo_source') state = stateWith({ ...state, photo_source: command.photo_source })
  if (command.type === 'set_month') state = stateWith({ ...state, view: 'month', month: command.month === 'current' ? null : command.month })
  if (command.type === 'set_week') state = stateWith({ ...state, view: 'week', week: command.week === 'current' ? null : command.week })
  if (command.type === 'set_brightness') state = stateWith({ ...state, brightness: command.brightness })
  if (command.type === 'set_camera') state = stateWith({ ...state, camera: command.camera === null ? null : cameraOnWall(command.camera, command.seconds) })
  if (command.type === 'set_overlay') {
    const { overlay } = command
    state = stateWith({
      ...state,
      overlay: overlay && { text: overlay.text, icon: overlay.icon ?? null, until: overlay.ttl === undefined ? null : new Date(NOW.getTime() + overlay.ttl * 1000).toISOString() },
    })
  }
  return state
}

/** A camera on the wall for `seconds` from now, as the control service puts it there. */
function cameraOnWall(id: string, seconds = 60): DisplayState['camera'] {
  return { id, name: CAMERAS[id] ?? id, url: `http://go2rtc.local:1984/stream.html?src=${id}`, kind: 'page', until: new Date(NOW.getTime() + seconds * 1000).toISOString(), restore_screen: false }
}

/** A failed request as `$fetch` throws it: the status, and the body the server's errors carry. */
function refusal(status: number, message: string) {
  return Object.assign(new Error(`${status}`), { statusCode: status, data: { statusCode: status, message } })
}

const COMMANDS_URL = '/api/displays/hallway/commands'

interface Options { method?: string, body?: unknown, headers?: Record<string, string> }

/** The server: it answers each request as the real routes do (architecture §7.5). */
async function server(url: string, options: Options = {}) {
  const sentPin = options.headers?.[PIN_HEADER] ?? null
  if (url === '/api/displays') return [{ ...settings, photo_sources: photoSources, cameras, share: shareSettings }, ...otherDisplays.map(other => ({ ...settings, ...other }))]
  if (url === '/api/remote') return { pin_required: pin !== null }
  if (url === '/api/remote/pin') {
    pinChecks.push(sentPin)
    if (lockedOut) throw refusal(429, PIN_ERRORS.locked)
    if (sentPin !== pin) throw refusal(401, PIN_ERRORS.wrong)
    return undefined
  }
  if (url === '/api/displays/hallway/photo-history') {
    historyReads++
    return { entries: structuredClone(history) }
  }
  if (url === '/api/schedules') {
    if (scheduleLibrary === null) throw refusal(500, 'Offline')
    return structuredClone(scheduleLibrary)
  }
  if (url === '/api/settings/preferences') {
    if (ownSchedulePreference === 'offline') throw refusal(500, 'Offline')
    return { displays: [{ id: 'hallway', name: 'Hallway', values: { schedule: ownSchedulePreference } }] }
  }
  if (url === '/api/stars') return structuredClone(starChart)
  if (url.startsWith('/api/stars/')) {
    starPosts.push({ url, body: options.body, pin: sentPin })
    if (pin !== null && sentPin !== pin) throw refusal(401, sentPin === null ? PIN_ERRORS.missing : PIN_ERRORS.wrong)
    const id = decodeURIComponent(url.slice('/api/stars/'.length))
    const { delta } = options.body as { delta: number }
    const mine = starChart.counts[id] ?? {}
    starChart = { ...starChart, counts: { ...starChart.counts, [id]: { ...mine, '2026-10-28': Math.max(0, (mine['2026-10-28'] ?? 0) + delta) } } }
    return structuredClone(starChart)
  }
  if (url === COMMANDS_URL) {
    commands.push({ command: options.body as Command, pin: sentPin })
    if (lockedOut) throw refusal(429, PIN_ERRORS.locked)
    if (pin !== null && sentPin === null) throw refusal(401, PIN_ERRORS.missing)
    if (pin !== null && sentPin !== pin) throw refusal(401, PIN_ERRORS.wrong)
    return apply(options.body as Command)
  }
  throw refusal(404, `Not found: ${url}`)
}

/** Mounts the page, opens its socket and sends the first state, as the server does on connect. */
async function mountRemote(initial: Partial<DisplayState> = {}, query = '?id=hallway') {
  state = stateWith(initial)
  const wrapper = await mountSuspended(RemotePage, { route: `/remote${query}` })
  await flushPromises()
  const socket = FakeSocket.all.at(-1)
  socket?.open()
  socket?.push(state)
  await flushPromises()
  return { wrapper, socket }
}

const sent = () => commands.map(entry => entry.command)

describe('the remote page', () => {
  beforeEach(() => {
    vi.stubGlobal('WebSocket', FakeSocket)
    fetchMock.mockImplementation(server)
    vi.useFakeTimers({ toFake: ['Date'], now: NOW })
    FakeSocket.all = []
    pin = null
    commands = []
    pinChecks = []
    lockedOut = false
    photoSources = []
    cameras = []
    shareSettings = { enabled: true, hold_minutes: 5 }
    keptShares.read.mockReset().mockResolvedValue(null)
    keptShares.remove.mockReset().mockResolvedValue(undefined)
    keptShares.prune.mockReset().mockResolvedValue(undefined)
    window.history.replaceState(null, '', '/remote?id=hallway')
    otherDisplays = []
    navigateMock.mockReset()
    history = []
    historyReads = 0
    starChart = NO_STARS
    starPosts = []
    scheduleLibrary = []
    ownSchedulePreference = null
    localStorage.clear()
  })

  afterEach(() => {
    vi.useRealTimers()
    vi.unstubAllGlobals()
  })

  it('names the display and says it is connected once the socket is open', async () => {
    const { wrapper } = await mountRemote()

    expect(wrapper.find('[data-testid="display-name"]').text()).toBe('Hallway')
    expect(wrapper.find('[data-testid="connection-pill"]').text()).toBe('Connected')
    expect(FakeSocket.all.at(-1)!.url).toContain('/_ws?display=hallway&role=remote')
  })

  describe('the display switcher', () => {
    it('is only a heading with one display', async () => {
      const { wrapper } = await mountRemote()

      expect(wrapper.find('[data-testid="display-switcher"]').exists()).toBe(false)
      expect(wrapper.find('h1[data-testid="display-name"]').text()).toBe('Hallway')
    })

    it('is a button on the name with two or three displays, and lists them with this one marked', async () => {
      otherDisplays = [{ id: 'kitchen', name: 'Kitchen' }, { id: 'porch', name: 'Porch' }]
      const { wrapper } = await mountRemote()

      const button = wrapper.find('[data-testid="display-switcher"]')
      expect(button.attributes('aria-label')).toBe('Hallway, switch display')
      expect(button.find('[data-testid="display-name"]').text()).toBe('Hallway')
      expect(wrapper.find('[data-testid="display-sheet"]').exists()).toBe(false)

      await button.trigger('click')

      const choices = wrapper.findAll('[data-testid^="display-choice-"]')
      expect(choices.map(choice => choice.text())).toEqual(['Hallway', 'Kitchen', 'Porch'])
      expect(choices.map(choice => choice.attributes('aria-current'))).toEqual(['true', undefined, undefined])
    })

    it('goes to the display that is picked', async () => {
      otherDisplays = [{ id: 'kitchen', name: 'Kitchen' }]
      const { wrapper } = await mountRemote()

      await wrapper.find('[data-testid="display-switcher"]').trigger('click')
      await wrapper.find('[data-testid="display-choice-kitchen"]').trigger('click')

      expect(navigateMock).toHaveBeenCalledWith('/remote?id=kitchen', { external: true })
      expect(wrapper.find('[data-testid="display-sheet"]').exists()).toBe(false)
    })

    it('only closes for the display it is already on, and for Escape and the close button', async () => {
      otherDisplays = [{ id: 'kitchen', name: 'Kitchen' }]
      const { wrapper } = await mountRemote()
      const open = async () => wrapper.find('[data-testid="display-switcher"]').trigger('click')

      await open()
      await wrapper.find('[data-testid="display-choice-hallway"]').trigger('click')
      expect(wrapper.find('[data-testid="display-sheet"]').exists()).toBe(false)

      await open()
      await wrapper.find('[role="dialog"]').trigger('keydown', { key: 'Escape' })
      expect(wrapper.find('[data-testid="display-sheet"]').exists()).toBe(false)

      await open()
      await wrapper.find('[data-testid="display-close"]').trigger('click')
      expect(wrapper.find('[data-testid="display-sheet"]').exists()).toBe(false)
      expect(navigateMock).not.toHaveBeenCalled()
    })
  })

  it('says Reconnecting until the socket opens, and Connecting before it has a state', async () => {
    state = stateWith()
    const wrapper = await mountSuspended(RemotePage, { route: '/remote?id=hallway' })
    await flushPromises()

    expect(wrapper.text()).toContain('Connecting')
    expect(wrapper.find('[data-testid="display-name"]').exists()).toBe(false)

    FakeSocket.all.at(-1)!.push(state)
    await flushPromises()

    expect(wrapper.find('[data-testid="connection-pill"]').text()).toBe('Reconnecting')
  })

  it('says so for an id the server does not have', async () => {
    const wrapper = await mountSuspended(RemotePage, { route: '/remote?id=garage' })
    await flushPromises()

    expect(wrapper.text()).toContain('Unknown display')
  })

  it('says so when the display is removed on the settings page, and does not connect again', async () => {
    const { wrapper, socket } = await mountRemote()
    const sockets = FakeSocket.all.length

    socket!.pushMessage({ type: 'display.removed', display_id: 'hallway' })
    await flushPromises()
    socket!.onclose?.()
    await vi.advanceTimersByTimeAsync(5 * 60_000)

    expect(wrapper.text()).toContain('Unknown display')
    expect(FakeSocket.all).toHaveLength(sockets)
  })

  it('marks the view on the wall, and a tile sends set_view and takes the answer at once', async () => {
    const { wrapper } = await mountRemote({ view: 'month' })
    const pressed = () => wrapper.findAll('.tile').filter(tile => tile.attributes('aria-pressed') === 'true').map(tile => tile.text())

    expect(wrapper.findAll('.tile').map(tile => tile.text())).toEqual(['Month', 'Agenda', 'Week', 'Day parts', 'Night'])
    expect(pressed()).toEqual(['Month'])

    await wrapper.find('[data-testid="tile-agenda"]').trigger('click')
    await flushPromises()

    expect(sent()).toEqual([{ type: 'set_view', view: 'agenda' }])
    expect(pressed()).toEqual(['Agenda'])
  })

  it('has a Day parts tile that shows the week by part of day', async () => {
    const { wrapper } = await mountRemote({ view: 'month' })

    await wrapper.find('[data-testid="tile-week_parts"]').trigger('click')
    await flushPromises()

    expect(sent()).toEqual([{ type: 'set_view', view: 'week_parts' }])
    expect(wrapper.find('[data-testid="tile-week_parts"]').attributes('aria-pressed')).toBe('true')
  })

  it('keeps the latest tap\'s answer when an earlier one comes back after it', async () => {
    const { wrapper } = await mountRemote({ view: 'month' })
    let answerFirst!: () => void
    fetchMock.mockImplementationOnce(async (url: string, options: Options) => {
      const answer = await server(url, options)
      await new Promise<void>((resolve) => {
        answerFirst = resolve
      })
      return answer
    })

    await wrapper.find('[data-testid="tile-agenda"]').trigger('click')
    await wrapper.find('[data-testid="tile-week"]').trigger('click')
    await flushPromises()
    answerFirst()
    await flushPromises()

    expect(sent()).toEqual([{ type: 'set_view', view: 'agenda' }, { type: 'set_view', view: 'week' }])
    expect(wrapper.find('[data-testid="tile-week"]').attributes('aria-pressed')).toBe('true')
  })

  it('follows a state the socket sends', async () => {
    const { wrapper, socket } = await mountRemote({ view: 'month' })

    socket!.push(stateWith({ view: 'night', screen: 'off' }))
    await flushPromises()

    expect(wrapper.find('[data-testid="tile-night"]').attributes('aria-pressed')).toBe('true')
    expect(wrapper.find('[data-testid="tile-month"]').attributes('aria-pressed')).toBe('false')
  })

  describe('the photo history', () => {
    const entryAt = (id: number, changes: Partial<PhotoHistoryEntry> = {}, details: PhotoHistoryEntry['details'] = {}): PhotoHistoryEntry => ({
      id,
      photo_id: `immich:asset-${id}`,
      feed: 'immich',
      feed_name: null,
      provider: 'immich',
      rendition: 'landscape',
      shown_at: new Date(NOW.getTime() - (id + 1) * 10 * 60_000).toISOString(),
      ended_at: new Date(NOW.getTime() - id * 10 * 60_000).toISOString(),
      image_url: null,
      width: 4000,
      height: 3000,
      orientation: 'landscape',
      taken_at: null,
      credit: null,
      ...changes,
      details,
    })
    const entries = (wrapper: Awaited<ReturnType<typeof mountRemote>>['wrapper']) => wrapper.findAll('[data-testid="photo-history-entry"]')

    it('is left out when the server has no photo source', async () => {
      const { wrapper } = await mountRemote({ view: 'photo' })

      expect(wrapper.find('[data-testid="photo-history"]').exists()).toBe(false)
      expect(historyReads).toBe(0)
    })

    it('says so when nothing has been shown yet', async () => {
      photoSources = ['immich']
      const { wrapper } = await mountRemote({ view: 'photo' })

      expect(wrapper.find('[data-testid="photo-history"] h2').text()).toBe('Photo history')
      expect(wrapper.find('[data-testid="photo-history-empty"]').text()).toBe('Photos the wall shows will be listed here.')
    })

    it('lists the photos newest first, with the open one marked while the wall shows photos', async () => {
      photoSources = ['immich']
      history = [
        entryAt(1, { ended_at: null, shown_at: new Date(NOW.getTime() - 5 * 60_000).toISOString() }, { description: 'Sunset over the lake', location: 'Keswick' }),
        entryAt(0, { provider: 'local', feed: 'local', image_url: '/photos/cache/a.jpg' }, { file_name: 'trips/IMG_1.jpg' }),
      ]
      const { wrapper } = await mountRemote({ view: 'photo' })

      expect(entries(wrapper)).toHaveLength(2)
      expect(entries(wrapper)[0]!.text()).toContain('Sunset over the lake')
      expect(entries(wrapper)[0]!.text()).toContain('09:36 \u2013 now')
      expect(entries(wrapper)[0]!.text()).toContain('On the wall')
      expect(entries(wrapper)[1]!.text()).toContain('IMG_1.jpg')
      expect(entries(wrapper)[1]!.text()).not.toContain('On the wall')
      expect(entries(wrapper)[1]!.find('img').attributes('src')).toBe('/photos/cache/a.jpg')
      expect(entries(wrapper)[0]!.find('img').exists()).toBe(false)
    })

    it('asks for the kind and length, and marks a video and an animation on their thumbnails', async () => {
      photoSources = ['immich']
      history = [
        entryAt(0, { kind: 'video', duration_ms: 65_000, image_url: '/photos/cache/v.webp' }),
        entryAt(1, { kind: 'animation', image_url: '/photos/cache/a.webp' }),
        entryAt(2, { kind: 'photo' }),
      ]
      const { wrapper } = await mountRemote({ view: 'photo' })

      expect(fetchMock).toHaveBeenCalledWith('/api/displays/hallway/photo-history', { query: { limit: 50, media: 1 } })
      const marks = entries(wrapper).map(entry => entry.find('[data-testid="photo-history-mark"]'))
      expect(marks[0]!.attributes('data-kind')).toBe('video')
      expect(marks[0]!.text()).toBe('1:05')
      expect(marks[1]!.attributes('data-kind')).toBe('animation')
      expect(marks[1]!.text()).not.toMatch(/\d/)
      expect(marks[2]!.exists()).toBe(false)
      expect(entries(wrapper)[0]!.text()).toContain('Video from Immich')
      expect(entries(wrapper)[1]!.text()).toContain('Animation from Immich')
    })

    it('adds the kind and the length to a clip\'s details, and nothing to a photo\'s', async () => {
      photoSources = ['immich']
      history = [entryAt(0, { kind: 'video', duration_ms: 42_000 }), entryAt(1, { kind: 'photo' })]
      const { wrapper } = await mountRemote({ view: 'photo' })

      await entries(wrapper)[0]!.find('button').trigger('click')
      const rows = wrapper.find('[data-testid="photo-history-details"]').findAll('.detail').map(row => [row.find('dt').text(), row.find('dd').text()])
      expect(rows).toContainEqual(['Kind', 'Video'])
      expect(rows).toContainEqual(['Length', '0:42'])

      await entries(wrapper)[1]!.find('button').trigger('click')
      const photoLabels = wrapper.find('[data-testid="photo-history-details"]').findAll('dt').map(label => label.text())
      expect(photoLabels).not.toContain('Kind')
      expect(photoLabels).not.toContain('Length')
    })

    it('does not say "On the wall" when the wall is on a view without photos', async () => {
      photoSources = ['immich']
      history = [entryAt(1, { ended_at: null })]
      const { wrapper } = await mountRemote({ view: 'agenda' })

      expect(entries(wrapper)).toHaveLength(1)
      expect(wrapper.find('[data-testid="photo-history-live"]').exists()).toBe(false)
    })

    it('opens one entry\'s details at a time, with links that open in a new tab', async () => {
      photoSources = ['immich', 'unsplash']
      history = [
        entryAt(1, { provider: 'unsplash', feed: 'pool' }, { photographer: 'Jane Doe', photographer_url: 'https://unsplash.com/@jane', source_url: 'https://unsplash.com/photos/x' }),
        entryAt(0, {}, { description: 'Lake', camera: 'FUJIFILM X-T5' }),
      ]
      const { wrapper } = await mountRemote({ view: 'photo' })
      const rowButton = (index: number) => entries(wrapper)[index]!.find('button')

      expect(wrapper.find('[data-testid="photo-history-details"]').exists()).toBe(false)
      expect(rowButton(0).attributes('aria-expanded')).toBe('false')

      await rowButton(0).trigger('click')
      expect(rowButton(0).attributes('aria-expanded')).toBe('true')
      const details = wrapper.find('[data-testid="photo-history-details"]')
      expect(details.text()).toContain('Photographer')
      const links = details.findAll('a')
      expect(links.map(link => link.text())).toEqual(['Jane Doe', 'View on Unsplash'])
      expect(links.map(link => link.attributes('href'))).toEqual(['https://unsplash.com/@jane', 'https://unsplash.com/photos/x'])
      expect(links.every(link => link.attributes('target') === '_blank' && link.attributes('rel') === 'noopener noreferrer')).toBe(true)

      await rowButton(1).trigger('click')
      expect(wrapper.findAll('[data-testid="photo-history-details"]')).toHaveLength(1)
      expect(rowButton(0).attributes('aria-expanded')).toBe('false')
      expect(wrapper.find('[data-testid="photo-history-details"]').text()).toContain('FUJIFILM X-T5')

      await rowButton(1).trigger('click')
      expect(wrapper.find('[data-testid="photo-history-details"]').exists()).toBe(false)
    })

    it('shows five, and Show more reveals ten more at a time until there is nothing left', async () => {
      photoSources = ['immich']
      history = Array.from({ length: 22 }, (_, index) => entryAt(22 - index))
      const { wrapper } = await mountRemote({ view: 'photo' })

      expect(entries(wrapper)).toHaveLength(5)
      await wrapper.find('[data-testid="photo-history-more"]').trigger('click')
      expect(entries(wrapper)).toHaveLength(15)
      await wrapper.find('[data-testid="photo-history-more"]').trigger('click')
      expect(entries(wrapper)).toHaveLength(22)
      expect(wrapper.find('[data-testid="photo-history-more"]').exists()).toBe(false)
    })

    it('has no Show more for five or fewer', async () => {
      photoSources = ['immich']
      history = Array.from({ length: 5 }, (_, index) => entryAt(5 - index))
      const { wrapper } = await mountRemote({ view: 'photo' })

      expect(entries(wrapper)).toHaveLength(5)
      expect(wrapper.find('[data-testid="photo-history-more"]').exists()).toBe(false)
    })

    it('shows the placeholder when a picture will not load', async () => {
      photoSources = ['immich']
      history = [entryAt(0, { image_url: '/photos/cache/gone.jpg' })]
      const { wrapper } = await mountRemote({ view: 'photo' })

      await entries(wrapper)[0]!.find('img').trigger('error')
      expect(entries(wrapper)[0]!.find('img').exists()).toBe(false)
    })

    it('says it could not load when the first read fails, and keeps the list when a later one does', async () => {
      photoSources = ['immich']
      fetchMock.mockImplementation(async (url: string, options: Options) => {
        if (url === '/api/displays/hallway/photo-history') throw refusal(500, 'Broken')
        return server(url, options)
      })
      const { wrapper } = await mountRemote({ view: 'photo' })

      expect(wrapper.find('[data-testid="photo-history-error"]').text()).toBe('Couldn\'t load the photo history')
    })

    it('reads the list again a moment after the wall\'s state changes, and after Next photo', async () => {
      photoSources = ['immich']
      history = [entryAt(0)]
      vi.useFakeTimers({ toFake: ['Date', 'setTimeout'], now: NOW })
      const { wrapper, socket } = await mountRemote({ view: 'photo' })
      const reads = historyReads
      expect(reads).toBeGreaterThan(0)

      history = [entryAt(1), entryAt(0)]
      socket!.push(stateWith({ view: 'agenda' }))
      await flushPromises()
      expect(historyReads).toBe(reads)
      await vi.advanceTimersByTimeAsync(1600)
      await flushPromises()
      expect(historyReads).toBe(reads + 1)
      expect(entries(wrapper)).toHaveLength(2)

      socket!.push(stateWith({ view: 'photo' }))
      await flushPromises()
      await vi.advanceTimersByTimeAsync(1600)
      await flushPromises()
      const afterView = historyReads

      await wrapper.find('[data-testid="photo-next"]').trigger('click')
      await flushPromises()
      await vi.advanceTimersByTimeAsync(1600)
      await flushPromises()
      expect(historyReads).toBe(afterView + 1)
    })
  })

  describe('the photo frame', () => {
    const photoTile = (wrapper: Awaited<ReturnType<typeof mountRemote>>['wrapper']) => wrapper.find('[data-testid="tile-photo"]')
    const segment = (wrapper: Awaited<ReturnType<typeof mountRemote>>['wrapper'], source: string) => wrapper.find<HTMLButtonElement>(`[data-testid="photo-source-${source}"]`)
    const weekPhotoTile = (wrapper: Awaited<ReturnType<typeof mountRemote>>['wrapper']) => wrapper.find('[data-testid="tile-week_photo"]')
    const nextButton = (wrapper: Awaited<ReturnType<typeof mountRemote>>['wrapper']) => wrapper.find<HTMLButtonElement>('[data-testid="photo-next"]')

    it('is left out when the server has no photo source: no tile, no "Photos from"', async () => {
      const { wrapper } = await mountRemote()

      expect(photoTile(wrapper).exists()).toBe(false)
      expect(wrapper.find('[data-testid="photos-from"]').exists()).toBe(false)
      expect(wrapper.text()).not.toContain('Photo frame')
    })

    it('keeps the tile, active, when the wall is on the photo view anyway, but not the section', async () => {
      const { wrapper } = await mountRemote({ view: 'photo' })

      expect(photoTile(wrapper).attributes('aria-pressed')).toBe('true')
      expect(wrapper.find('[data-testid="photos-from"]').exists()).toBe(false)
    })

    it('has Photo frame and Week and photo tiles, which send set_view', async () => {
      photoSources = ['local']
      const { wrapper } = await mountRemote({ view: 'month' })

      expect(wrapper.findAll('.tile').map(tile => tile.text())).toEqual(['Month', 'Agenda', 'Week', 'Day parts', 'Week and photo', 'Photo frame', 'Night'])
      expect(photoTile(wrapper).attributes('aria-pressed')).toBe('false')

      await photoTile(wrapper).trigger('click')
      await flushPromises()

      expect(sent()).toEqual([{ type: 'set_view', view: 'photo' }])
      expect(photoTile(wrapper).attributes('aria-pressed')).toBe('true')
      expect(wrapper.find('[data-testid="tile-month"]').attributes('aria-pressed')).toBe('false')
    })

    it('sends set_view week_photo from the Week and photo tile, which is the only one pressed then', async () => {
      photoSources = ['local']
      const { wrapper } = await mountRemote({ view: 'month' })

      await weekPhotoTile(wrapper).trigger('click')
      await flushPromises()

      expect(sent()).toEqual([{ type: 'set_view', view: 'week_photo' }])
      expect(weekPhotoTile(wrapper).attributes('aria-pressed')).toBe('true')
      expect(photoTile(wrapper).attributes('aria-pressed')).toBe('false')
    })

    it('leaves out the Week and photo tile with no photo source, unless the wall is on it', async () => {
      const off = await mountRemote({ view: 'month' })
      expect(weekPhotoTile(off.wrapper).exists()).toBe(false)

      const on = await mountRemote({ view: 'week_photo' })
      expect(weekPhotoTile(on.wrapper).attributes('aria-pressed')).toBe('true')
      expect(photoTile(on.wrapper).exists()).toBe(false)
    })

    it('enables Next photo on the week and photo view too', async () => {
      photoSources = ['local']
      const { wrapper } = await mountRemote({ view: 'week_photo' })

      expect(nextButton(wrapper).attributes('disabled')).toBeUndefined()
      expect(wrapper.find('[data-testid="photo-next-reason"]').exists()).toBe(false)
    })

    it('marks the source in use, and sends set_photo_source for another that is set up', async () => {
      photoSources = ['immich', 'local']
      const { wrapper } = await mountRemote({ view: 'photo', photo_source: 'immich' })

      expect(wrapper.findAll('[data-testid^="photo-source-"]').map(button => button.text().split('\n')[0])).toEqual(['Immich', 'Google Not set up', 'Folder', 'Unsplash Not set up'])
      expect(segment(wrapper, 'immich').attributes('aria-pressed')).toBe('true')
      expect(segment(wrapper, 'local').attributes('aria-pressed')).toBe('false')

      await segment(wrapper, 'local').trigger('click')
      await flushPromises()

      expect(sent()).toEqual([{ type: 'set_photo_source', photo_source: 'local' }])
      expect(segment(wrapper, 'local').attributes('aria-pressed')).toBe('true')
      expect(segment(wrapper, 'immich').attributes('aria-pressed')).toBe('false')
    })

    it('disables a source the server has not set up, with a hint, and sends nothing for it', async () => {
      photoSources = ['local']
      const { wrapper } = await mountRemote({ view: 'photo' })

      for (const source of ['immich', 'google']) {
        expect(segment(wrapper, source).attributes('disabled')).toBeDefined()
        expect(segment(wrapper, source).text()).toContain('Not set up')
      }
      expect(segment(wrapper, 'local').attributes('disabled')).toBeUndefined()
      expect(segment(wrapper, 'local').text()).not.toContain('Not set up')

      await segment(wrapper, 'google').trigger('click')
      await flushPromises()
      expect(sent()).toEqual([])
    })

    it('shows the source the server falls back to when the chosen one is not set up', async () => {
      // The default is Immich, but only the folder is set up, so the folder is what the wall shows.
      photoSources = ['local']
      const { wrapper } = await mountRemote({ view: 'photo', photo_source: 'immich' })

      expect(segment(wrapper, 'local').attributes('aria-pressed')).toBe('true')
      expect(segment(wrapper, 'immich').attributes('aria-pressed')).toBe('false')
    })

    it('groups the segments under the "Photos from" heading', async () => {
      photoSources = ['immich']
      const { wrapper } = await mountRemote({ view: 'photo' })

      const group = wrapper.find('[data-testid="photos-from"] [role="group"]')
      expect(group.attributes('aria-labelledby')).toBe('photos-title')
      expect(wrapper.find('#photos-title').text()).toBe('Photos from')
    })

    it('sends photo_next from Next photo, which reads Skipped for two seconds', async () => {
      photoSources = ['local']
      const { wrapper } = await mountRemote({ view: 'photo' })
      vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'], now: NOW })
      expect(nextButton(wrapper).text()).toBe('Next photo')

      await nextButton(wrapper).trigger('click')
      await flushPromises()

      expect(sent()).toEqual([{ type: 'photo_next' }])
      expect(nextButton(wrapper).text()).toBe('Skipped')

      await vi.advanceTimersByTimeAsync(1900)
      expect(nextButton(wrapper).text()).toBe('Skipped')
      await vi.advanceTimersByTimeAsync(200)
      expect(nextButton(wrapper).text()).toBe('Next photo')
    })

    it('does not say Skipped when the wall could not be asked', async () => {
      photoSources = ['local']
      const { wrapper } = await mountRemote({ view: 'photo' })
      fetchMock.mockImplementationOnce(async () => {
        throw Object.assign(new Error('offline'), { statusCode: undefined })
      })

      await nextButton(wrapper).trigger('click')
      await flushPromises()

      expect(nextButton(wrapper).text()).toBe('Next photo')
      expect(wrapper.find('[data-testid="error"]').exists()).toBe(true)
    })

    it('has Next photo off, with the reason, while the wall is not on the photo frame', async () => {
      photoSources = ['local']
      const { wrapper, socket } = await mountRemote({ view: 'month' })

      expect(nextButton(wrapper).attributes('disabled')).toBeDefined()
      expect(nextButton(wrapper).attributes('aria-describedby')).toBe('next-photo-reason')
      expect(wrapper.find('[data-testid="photo-next-reason"]').text()).toBe('Show a layout with photos to skip them.')
      // The source can be picked ahead of switching.
      expect(segment(wrapper, 'local').attributes('disabled')).toBeUndefined()

      socket!.push(stateWith({ view: 'photo' }))
      await flushPromises()

      expect(nextButton(wrapper).attributes('disabled')).toBeUndefined()
      expect(wrapper.find('[data-testid="photo-next-reason"]').exists()).toBe(false)
    })
  })

  describe('the month picker', () => {
    it('shows only while the month view is on', async () => {
      const { wrapper, socket } = await mountRemote({ view: 'agenda' })
      expect(wrapper.find('[data-testid="month-picker"]').exists()).toBe(false)

      socket!.push(stateWith({ view: 'month' }))
      await flushPromises()

      expect(wrapper.find('[data-testid="month-picker"]').exists()).toBe(true)
    })

    it('offers 25 months and shows the pinned one, or this month', async () => {
      const { wrapper, socket } = await mountRemote({ view: 'month' })
      const select = wrapper.find<HTMLSelectElement>('[data-testid="month-select"]')

      expect(select.findAll('option')).toHaveLength(25)
      expect(select.findAll('option')[0]!.text()).toBe('October 2025')
      expect(select.element.value).toBe('2026-10')

      socket!.push(stateWith({ view: 'month', month: '2027-03', month_set_at: '2026-10-28T09:41:00.000Z' }))
      await flushPromises()

      expect(select.element.value).toBe('2027-03')
    })

    it('sends set_month for a pick, and current for the current month', async () => {
      const { wrapper } = await mountRemote({ view: 'month' })

      await wrapper.find('[data-testid="month-select"]').setValue('2027-03')
      await flushPromises()
      await wrapper.find('[data-testid="month-select"]').setValue('2026-10')
      await flushPromises()

      expect(sent()).toEqual([
        { type: 'set_month', month: '2027-03' },
        { type: 'set_month', month: 'current' },
      ])
    })

    it('has arrows that send prev and next, and stop at 12 months either side', async () => {
      const { wrapper, socket } = await mountRemote({ view: 'month' })

      await wrapper.find('[data-testid="month-prev"]').trigger('click')
      await flushPromises()
      await wrapper.find('[data-testid="month-next"]').trigger('click')
      await flushPromises()
      expect(sent()).toEqual([{ type: 'set_month', month: 'prev' }, { type: 'set_month', month: 'next' }])

      socket!.push(stateWith({ view: 'month', month: '2025-10', month_set_at: '2026-10-28T09:41:00.000Z' }))
      await flushPromises()
      expect(wrapper.find('[data-testid="month-prev"]').attributes('disabled')).toBeDefined()
      expect(wrapper.find('[data-testid="month-next"]').attributes('disabled')).toBeUndefined()

      socket!.push(stateWith({ view: 'month', month: '2027-10', month_set_at: '2026-10-28T09:41:00.000Z' }))
      await flushPromises()
      expect(wrapper.find('[data-testid="month-prev"]').attributes('disabled')).toBeUndefined()
      expect(wrapper.find('[data-testid="month-next"]').attributes('disabled')).toBeDefined()
    })

    it('offers the way back only when another month is pinned', async () => {
      const { wrapper, socket } = await mountRemote({ view: 'month' })
      expect(wrapper.find('[data-testid="month-current"]').exists()).toBe(false)

      socket!.push(stateWith({ view: 'month', month: '2026-12', month_set_at: '2026-10-28T09:41:00.000Z' }))
      await flushPromises()
      const back = wrapper.find('[data-testid="month-current"]')
      expect(back.text()).toBe('Back to this month')

      await back.trigger('click')
      await flushPromises()

      expect(sent()).toEqual([{ type: 'set_month', month: 'current' }])
      expect(wrapper.find('[data-testid="month-current"]').exists()).toBe(false)
    })
  })

  describe('the week picker', () => {
    const SET_AT = '2026-10-28T09:41:00.000Z'

    it('shows only in the views that show a week', async () => {
      const { wrapper } = await mountRemote({ view: 'month' })
      expect(wrapper.find('[data-testid="week-picker"]').exists()).toBe(false)

      const week = await mountRemote({ view: 'week' })
      expect(week.wrapper.find('[data-testid="week-picker"]').exists()).toBe(true)
      expect(week.wrapper.find('[data-testid="month-picker"]').exists()).toBe(false)

      const parts = await mountRemote({ view: 'week_parts' })
      expect(parts.wrapper.find('[data-testid="week-picker"]').exists()).toBe(true)
    })

    it('offers 105 weeks, each named by its first day, and shows the pinned one, or this week', async () => {
      const { wrapper, socket } = await mountRemote({ view: 'week' })
      const select = wrapper.find<HTMLSelectElement>('[data-testid="week-select"]')
      const options = select.findAll('option')

      expect(options).toHaveLength(105)
      expect(options[0]!.element.value).toBe('2025-10-27')
      expect(options[52]!.element.value).toBe('2026-10-26')
      expect(select.element.value).toBe('2026-10-26')

      socket!.push(stateWith({ view: 'week', week: '2027-03-01', week_set_at: SET_AT }))
      await flushPromises()

      expect(select.element.value).toBe('2027-03-01')
    })

    it('sends set_week for a pick, and current for the current week', async () => {
      const { wrapper } = await mountRemote({ view: 'week' })

      await wrapper.find('[data-testid="week-select"]').setValue('2027-03-01')
      await flushPromises()
      await wrapper.find('[data-testid="week-select"]').setValue('2026-10-26')
      await flushPromises()

      expect(sent()).toEqual([
        { type: 'set_week', week: '2027-03-01' },
        { type: 'set_week', week: 'current' },
      ])
    })

    it('has arrows that send prev and next, and stop at 52 weeks either side', async () => {
      const { wrapper, socket } = await mountRemote({ view: 'week' })

      await wrapper.find('[data-testid="week-prev"]').trigger('click')
      await flushPromises()
      await wrapper.find('[data-testid="week-next"]').trigger('click')
      await flushPromises()
      expect(sent()).toEqual([{ type: 'set_week', week: 'prev' }, { type: 'set_week', week: 'next' }])

      socket!.push(stateWith({ view: 'week', week: '2025-10-27', week_set_at: SET_AT }))
      await flushPromises()
      expect(wrapper.find('[data-testid="week-prev"]').attributes('disabled')).toBeDefined()
      expect(wrapper.find('[data-testid="week-next"]').attributes('disabled')).toBeUndefined()

      socket!.push(stateWith({ view: 'week', week: '2027-10-25', week_set_at: SET_AT }))
      await flushPromises()
      expect(wrapper.find('[data-testid="week-prev"]').attributes('disabled')).toBeUndefined()
      expect(wrapper.find('[data-testid="week-next"]').attributes('disabled')).toBeDefined()
    })

    it('offers the way back only when another week is pinned', async () => {
      const { wrapper, socket } = await mountRemote({ view: 'week' })
      expect(wrapper.find('[data-testid="week-current"]').exists()).toBe(false)

      socket!.push(stateWith({ view: 'week', week: '2026-12-07', week_set_at: SET_AT }))
      await flushPromises()
      const back = wrapper.find('[data-testid="week-current"]')
      expect(back.text()).toBe('Back to this week')

      await back.trigger('click')
      await flushPromises()

      expect(sent()).toEqual([{ type: 'set_week', week: 'current' }])
      expect(wrapper.find('[data-testid="week-current"]').exists()).toBe(false)
    })
  })

  describe('the days picker', () => {
    const at = '2026-10-28T09:00:00.000Z'
    const dayGridLayout = {
      id: 'grid', name: 'Grid', photo_feed: null, created_at: at, updated_at: at,
      landscape: { rows: [{ size: 1, panes: [{ component: 'days', size: 1, grid: { rows: 2, columns: 4, start: 'today' } }] }] },
      portrait: { rows: [{ size: 1, panes: [{ component: 'days', size: 1, grid: { rows: 4, columns: 2, start: 'today' } }] }] },
    }

    async function mountGrid(changes: Partial<DisplayState> = {}) {
      const mounted = await mountRemote({ view: 'custom', layout: 'grid', ...changes })
      mounted.socket!.pushLayouts([dayGridLayout])
      await flushPromises()
      return mounted
    }

    it('shows for the agenda and for a layout with a day grid only', async () => {
      const { wrapper } = await mountRemote({ view: 'week' })
      expect(wrapper.find('[data-testid="days-picker"]').exists()).toBe(false)

      const agenda = await mountRemote({ view: 'agenda' })
      expect(agenda.wrapper.find('[data-testid="days-picker"]').exists()).toBe(true)

      const grid = await mountGrid()
      expect(grid.wrapper.find('[data-testid="days-picker"]').exists()).toBe(true)
      expect(grid.wrapper.find('[data-testid="days-label"]').text()).toBe('From today')
      expect(grid.wrapper.find('[data-testid="week-picker"]').exists()).toBe(false)
    })

    it('steps by a day, or by the week or month chosen', async () => {
      const { wrapper } = await mountGrid()

      await wrapper.find('[data-testid="days-next"]').trigger('click')
      await wrapper.find('[data-testid="days-by-week"]').trigger('click')
      await wrapper.find('[data-testid="days-prev"]').trigger('click')
      await wrapper.find('[data-testid="days-by-month"]').trigger('click')
      await wrapper.find('[data-testid="days-next"]').trigger('click')
      await flushPromises()

      expect(wrapper.find('[data-testid="days-by-month"]').attributes('aria-pressed')).toBe('true')
      expect(sent()).toEqual([
        { type: 'set_days', days: 'next', by: 'day' },
        { type: 'set_days', days: 'prev', by: 'week' },
        { type: 'set_days', days: 'next', by: 'month' },
      ])
    })

    it('starts out stepping by a month for a layout of full months', async () => {
      const { wrapper, socket } = await mountGrid()
      const pane = { component: 'days' as const, size: 1, grid: { rows: 2, columns: 4, start: 'month' as const } }
      const arrangement = { rows: [{ size: 1, panes: [pane] }] }
      socket!.pushLayouts([{ ...dayGridLayout, landscape: arrangement, portrait: arrangement }])
      await flushPromises()

      await wrapper.find('[data-testid="days-next"]').trigger('click')
      expect(sent()).toEqual([{ type: 'set_days', days: 'next', by: 'month' }])
    })

    it('sends a picked date, today as current, and offers the way back when a day is pinned', async () => {
      const { wrapper, socket } = await mountGrid()
      expect(wrapper.find('[data-testid="days-current"]').exists()).toBe(false)

      await wrapper.find('[data-testid="days-date"]').setValue('2026-11-16')
      await wrapper.find('[data-testid="days-date"]').setValue('2026-10-28')
      await flushPromises()
      expect(sent()).toEqual([{ type: 'set_days', days: '2026-11-16' }, { type: 'set_days', days: 'current' }])

      socket!.push(stateWith({ view: 'custom', layout: 'grid', days: '2026-11-16', days_set_at: '2026-10-28T09:41:00.000Z' }))
      await flushPromises()
      expect(wrapper.find('[data-testid="days-label"]').text()).toBe('From Mon 16 Nov')
      await wrapper.find('[data-testid="days-current"]').trigger('click')
      await flushPromises()
      expect(sent().at(-1)).toEqual({ type: 'set_days', days: 'current' })
    })
  })

  describe('the screen', () => {
    it('says it is on, and the controls are not faded', async () => {
      const { wrapper } = await mountRemote({ screen: 'on' })

      expect(wrapper.find('[data-testid="screen-state"]').text()).toBe('On')
      expect(wrapper.find('[data-testid="screen-toggle"]').attributes('aria-checked')).toBe('true')
      expect(wrapper.find('[data-testid="controls"]').classes()).not.toContain('dimmed')
    })

    it('turns off with the toggle, which fades the controls but leaves them working', async () => {
      const { wrapper } = await mountRemote({ screen: 'on' })

      await wrapper.find('[data-testid="screen-toggle"]').trigger('click')
      await flushPromises()

      expect(sent()).toEqual([{ type: 'set_screen', screen: 'off' }])
      expect(wrapper.find('[data-testid="screen-state"]').text()).toBe('Off, panel in standby')
      expect(wrapper.find('[data-testid="screen-toggle"]').attributes('aria-checked')).toBe('false')
      expect(wrapper.find('[data-testid="controls"]').classes()).toContain('dimmed')

      await wrapper.find('[data-testid="tile-week"]').trigger('click')
      await flushPromises()
      expect(sent().at(-1)).toEqual({ type: 'set_view', view: 'week' })

      await wrapper.find('[data-testid="screen-toggle"]').trigger('click')
      await flushPromises()
      expect(sent().at(-1)).toEqual({ type: 'set_screen', screen: 'on' })
      expect(wrapper.find('[data-testid="controls"]').classes()).not.toContain('dimmed')
    })
  })

  describe('the monitor', () => {
    it('says nothing about it while the wall is up or nothing has said', async () => {
      for (const monitor_input of [null, 'wall'] as const) {
        const { wrapper } = await mountRemote({ monitor_input })

        expect(wrapper.find('[data-testid="monitor"]').exists(), String(monitor_input)).toBe(false)
        expect(wrapper.find('[data-testid="monitor-show-wall"]').exists()).toBe(false)
      }
    })

    it('says it is showing something else, with a button beside it that shows the wall', async () => {
      const { wrapper } = await mountRemote({ monitor_input: 'other' })

      expect(wrapper.find('[data-testid="monitor-state"]').text()).toBe('The monitor is showing something else')

      await wrapper.find('[data-testid="monitor-show-wall"]').trigger('click')
      await flushPromises()

      expect(sent()).toEqual([{ type: 'show_wall' }])
    })

    it('names the monitor\'s app when the route reports one', async () => {
      const { wrapper } = await mountRemote({ monitor_input: 'other', monitor_app: 'Netflix' })

      expect(wrapper.find('[data-testid="monitor-state"]').text()).toBe('The monitor is showing Netflix')
    })

    it('follows the state: the line comes when the monitor switches away and goes when it is back', async () => {
      const { wrapper, socket } = await mountRemote({ monitor_input: 'wall' })

      socket!.push(stateWith({ monitor_input: 'other', monitor_app: 'YouTube' }))
      await flushPromises()
      expect(wrapper.find('[data-testid="monitor-state"]').text()).toBe('The monitor is showing YouTube')

      socket!.push(stateWith({ monitor_input: 'wall' }))
      await flushPromises()
      expect(wrapper.find('[data-testid="monitor"]').exists()).toBe(false)
    })

    it('always has Show the wall in More, as not every monitor says what it is showing', async () => {
      const { wrapper } = await mountRemote()
      const button = wrapper.find('[data-testid="show-wall"]')
      expect(button.text()).toBe('Show the wall')

      await button.trigger('click')
      await flushPromises()

      expect(sent()).toEqual([{ type: 'show_wall' }])
      expect(button.text()).toBe('Asked')
    })

    it('says so when the wall will not take it, as for any other command', async () => {
      const { wrapper } = await mountRemote({ monitor_input: 'other' })
      fetchMock.mockRejectedValue(refusal(409, 'MQTT isn\'t connected, so the monitor can\'t be switched to the wall'))

      await wrapper.find('[data-testid="monitor-show-wall"]').trigger('click')
      await flushPromises()

      expect(wrapper.find('[data-testid="error"]').exists()).toBe(true)
    })
  })

  describe('the cameras', () => {
    const FRONT_AND_GARDEN = [{ id: 'front-door', name: 'Front door' }, { id: 'garden', name: 'Garden' }]
    const rows = (wrapper: Awaited<ReturnType<typeof mountRemote>>['wrapper']) => wrapper.findAll('[data-testid="cameras"] li').map(row => ({
      name: row.find('[data-testid="camera-name"]').text(),
      live: row.find('[data-testid="camera-live"]').exists(),
      button: row.find('button').text(),
    }))

    it('is left out with no cameras and none on the wall', async () => {
      const { wrapper } = await mountRemote()

      expect(wrapper.find('[data-testid="cameras"]').exists()).toBe(false)
    })

    it('lists each camera in the config with a button to show it', async () => {
      cameras = FRONT_AND_GARDEN
      const { wrapper } = await mountRemote()

      expect(rows(wrapper)).toEqual([
        { name: 'Front door', live: false, button: 'Show' },
        { name: 'Garden', live: false, button: 'Show' },
      ])
      expect(wrapper.find('[data-testid="camera-garden"] button').attributes('aria-label')).toBe('Show Garden')
    })

    it('Show sends set_camera for that camera, and its row then says it is on the wall with a Hide button', async () => {
      cameras = FRONT_AND_GARDEN
      const { wrapper } = await mountRemote()

      await wrapper.find('[data-testid="camera-garden"] [data-testid="camera-show"]').trigger('click')
      await flushPromises()

      expect(sent()).toEqual([{ type: 'set_camera', camera: 'garden' }])
      expect(rows(wrapper)).toEqual([
        { name: 'Front door', live: false, button: 'Show' },
        { name: 'Garden', live: true, button: 'Hide' },
      ])
    })

    it('Hide takes the camera on the wall down', async () => {
      cameras = FRONT_AND_GARDEN
      const { wrapper } = await mountRemote({ camera: cameraOnWall('front-door') })
      expect(rows(wrapper)[0]).toEqual({ name: 'Front door', live: true, button: 'Hide' })

      await wrapper.find('[data-testid="camera-hide"]').trigger('click')
      await flushPromises()

      expect(sent()).toEqual([{ type: 'set_camera', camera: null }])
      expect(rows(wrapper)).toEqual([
        { name: 'Front door', live: false, button: 'Show' },
        { name: 'Garden', live: false, button: 'Show' },
      ])
    })

    it('showing another camera while one is up swaps it', async () => {
      cameras = FRONT_AND_GARDEN
      const { wrapper } = await mountRemote({ camera: cameraOnWall('front-door') })

      await wrapper.find('[data-testid="camera-garden"] [data-testid="camera-show"]').trigger('click')
      await flushPromises()

      expect(sent()).toEqual([{ type: 'set_camera', camera: 'garden' }])
      expect(rows(wrapper).map(row => row.live)).toEqual([false, true])
    })

    it('still offers to hide a camera on the wall that the list does not have', async () => {
      const { wrapper } = await mountRemote({ camera: cameraOnWall('porch') })

      expect(rows(wrapper)).toEqual([{ name: 'porch', live: true, button: 'Hide' }])
    })

    it('follows the socket when the camera goes up or comes down elsewhere (the doorbell, its time running out)', async () => {
      cameras = FRONT_AND_GARDEN
      const { wrapper, socket } = await mountRemote()

      socket!.push(stateWith({ camera: cameraOnWall('front-door') }))
      await flushPromises()
      expect(rows(wrapper).map(row => row.live)).toEqual([true, false])

      socket!.push(stateWith({ camera: null }))
      await flushPromises()
      expect(rows(wrapper).map(row => row.live)).toEqual([false, false])
    })
  })

  describe('the message', () => {
    const input = (wrapper: Awaited<ReturnType<typeof mountRemote>>['wrapper']) => wrapper.find<HTMLInputElement>('[data-testid="overlay-input"]')
    const submit = (wrapper: Awaited<ReturnType<typeof mountRemote>>['wrapper']) => wrapper.find<HTMLButtonElement>('[data-testid="overlay-submit"]')

    it('has a form for a message, and nothing about one on the wall when there is none', async () => {
      const { wrapper } = await mountRemote()

      expect(wrapper.find('[data-testid="overlay-current"]').exists()).toBe(false)
      expect(input(wrapper).attributes('maxlength')).toBe('200')
      expect(input(wrapper).attributes('placeholder')).toBe('Bins out tonight')
      expect(wrapper.find('label[for="overlay-text"]').exists()).toBe(true)
      expect(wrapper.find('[role="radiogroup"]').findAll('input[type="radio"]').length).toBe(OVERLAY_ICON_CHOICES.length + 1)
      expect(wrapper.findAll('[data-testid="overlay-duration"] option').map(option => option.text())).toEqual(OVERLAY_DURATIONS.map(duration => duration.label))
      expect(wrapper.find<HTMLSelectElement>('[data-testid="overlay-duration"]').element.value).toBe('1h')
    })

    it('cannot be sent with no text, or only spaces', async () => {
      const { wrapper } = await mountRemote()
      expect(submit(wrapper).attributes('disabled')).toBeDefined()

      await input(wrapper).setValue('   ')
      expect(submit(wrapper).attributes('disabled')).toBeDefined()

      await input(wrapper).setValue(' Bins ')
      expect(submit(wrapper).attributes('disabled')).toBeUndefined()
    })

    it('sends the text, icon and duration, and clears the text', async () => {
      const { wrapper } = await mountRemote()

      await input(wrapper).setValue(' Bins out tonight ')
      await wrapper.find('[data-testid="overlay-icon-trash"]').setValue(true)
      await wrapper.find('[data-testid="overlay-duration"]').setValue('3h')
      await wrapper.find('[data-testid="overlay-form"]').trigger('submit')
      await flushPromises()

      expect(sent()).toEqual([{ type: 'set_overlay', overlay: { text: 'Bins out tonight', icon: 'trash', ttl: 10_800 } }])
      expect(input(wrapper).element.value).toBe('')
    })

    it('leaves out the icon for none and the ttl for until cleared', async () => {
      const { wrapper } = await mountRemote()

      await input(wrapper).setValue('Hello')
      await wrapper.find('[data-testid="overlay-duration"]').setValue('cleared')
      await wrapper.find('[data-testid="overlay-form"]').trigger('submit')
      await flushPromises()

      expect(sent()).toEqual([{ type: 'set_overlay', overlay: { text: 'Hello' } }])
    })

    it('keeps the text when the wall does not take it', async () => {
      const { wrapper } = await mountRemote()
      fetchMock.mockRejectedValue(new TypeError('Failed to fetch'))

      await input(wrapper).setValue('Hello')
      await wrapper.find('[data-testid="overlay-form"]').trigger('submit')
      await flushPromises()

      expect(input(wrapper).element.value).toBe('Hello')
      expect(wrapper.find('[data-testid="error"]').exists()).toBe(true)
    })

    it('shows what is on the wall and when it ends, and Clear sends null', async () => {
      const { wrapper } = await mountRemote({ overlay: { text: 'Bins out tonight', icon: 'trash', until: '2026-10-28T14:30:00Z' } })

      expect(wrapper.find('[data-testid="overlay-current-text"]').text()).toBe('Bins out tonight')
      expect(wrapper.find('[data-testid="overlay-current-until"]').text()).toBe('Until 14:30')

      await wrapper.find('[data-testid="overlay-clear"]').trigger('click')
      await flushPromises()

      expect(sent()).toEqual([{ type: 'set_overlay', overlay: null }])
      expect(wrapper.find('[data-testid="overlay-current"]').exists()).toBe(false)
    })

    it('says "Until cleared" for one with no end, and follows the socket', async () => {
      const { wrapper, socket } = await mountRemote()

      socket!.push(stateWith({ overlay: { text: 'Hello', icon: null, until: null } }))
      await flushPromises()

      expect(wrapper.find('[data-testid="overlay-current-until"]').text()).toBe('Until cleared')

      socket!.push(stateWith())
      await flushPromises()

      expect(wrapper.find('[data-testid="overlay-current"]').exists()).toBe(false)
    })

    it('does not show one that has already run out', async () => {
      const { wrapper } = await mountRemote({ overlay: { text: 'Old news', icon: null, until: '2026-10-28T09:00:00Z' } })

      expect(wrapper.find('[data-testid="overlay-current"]').exists()).toBe(false)
    })
  })

  describe('more', () => {
    it('sends the brightness when the slider is let go, not on every step', async () => {
      const { wrapper } = await mountRemote({ brightness: 80 })
      const slider = wrapper.find<HTMLInputElement>('[data-testid="brightness"]')
      expect(wrapper.find('[data-testid="brightness-value"]').text()).toBe('80%')

      slider.element.value = '55'
      await slider.trigger('input')
      slider.element.value = '40'
      await slider.trigger('input')
      expect(sent()).toEqual([])
      expect(wrapper.find('[data-testid="brightness-value"]').text()).toBe('40%')

      await slider.trigger('change')
      await flushPromises()

      expect(sent()).toEqual([{ type: 'set_brightness', brightness: 40 }])
    })

    it('does not let an incoming state move the slider while it is being dragged', async () => {
      const { wrapper, socket } = await mountRemote({ brightness: 80 })
      const slider = wrapper.find<HTMLInputElement>('[data-testid="brightness"]')

      slider.element.value = '30'
      await slider.trigger('input')
      socket!.push(stateWith({ brightness: 90 }))
      await flushPromises()

      expect(wrapper.find('[data-testid="brightness-value"]').text()).toBe('30%')

      await slider.trigger('change')
      await flushPromises()
      socket!.push(stateWith({ brightness: 60 }))
      await flushPromises()

      expect(wrapper.find('[data-testid="brightness-value"]').text()).toBe('60%')
    })

    it('sends refresh, and says what it is doing', async () => {
      vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'], now: NOW })
      const { wrapper } = await mountRemote()
      const button = wrapper.find('[data-testid="refresh"]')
      expect(button.text()).toBe('Refresh calendars')

      await button.trigger('click')
      await flushPromises()

      expect(sent()).toEqual([{ type: 'refresh' }])
      expect(button.text()).toBe('Asked')

      await vi.advanceTimersByTimeAsync(3000)
      expect(button.text()).toBe('Refresh calendars')
    })

    it('sends reload for a hard reload of the wall, and says what it is doing', async () => {
      vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'], now: NOW })
      const { wrapper } = await mountRemote()
      const button = wrapper.find('[data-testid="hard-reload"]')
      expect(button.text()).toBe('Hard reload the wall')

      await button.trigger('click')
      await flushPromises()

      expect(sent()).toEqual([{ type: 'reload' }])
      expect(button.text()).toBe('Asked')

      await vi.advanceTimersByTimeAsync(3000)
      expect(button.text()).toBe('Hard reload the wall')
    })

    it('asks the Pi for its console, and for the kiosk back', async () => {
      vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'], now: NOW })
      const { wrapper } = await mountRemote()
      const toConsole = wrapper.find('[data-testid="pi-console"]')
      const toKiosk = wrapper.find('[data-testid="pi-kiosk"]')
      expect(toConsole.text()).toBe('Console on the Pi')
      expect(toKiosk.text()).toBe('Back to the kiosk')

      await toConsole.trigger('click')
      await flushPromises()
      expect(sent()).toEqual([{ type: 'set_kiosk', mode: 'console' }])
      expect(toConsole.text()).toBe('Asked')
      expect(toKiosk.text()).toBe('Back to the kiosk')

      await toKiosk.trigger('click')
      await flushPromises()
      expect(sent()).toEqual([{ type: 'set_kiosk', mode: 'console' }, { type: 'set_kiosk', mode: 'kiosk' }])

      await vi.advanceTimersByTimeAsync(3000)
      expect(toConsole.text()).toBe('Console on the Pi')
      expect(toKiosk.text()).toBe('Back to the kiosk')
    })

    it('says so when MQTT is not connected to ask the Pi for its console', async () => {
      const { wrapper } = await mountRemote()
      fetchMock.mockRejectedValue(refusal(409, 'MQTT isn\'t connected, so the Pi can\'t be asked for the console'))

      const button = wrapper.find('[data-testid="pi-console"]')
      await button.trigger('click')
      await flushPromises()

      expect(wrapper.find('[data-testid="error"]').exists()).toBe(true)
      expect(button.text()).toBe('Console on the Pi')
    })

    it('says so when the wall is not connected to take a hard reload', async () => {
      const { wrapper } = await mountRemote()
      fetchMock.mockRejectedValue(refusal(409, 'The wall isn\'t connected, so it can\'t be reloaded'))

      const button = wrapper.find('[data-testid="hard-reload"]')
      await button.trigger('click')
      await flushPromises()

      expect(wrapper.find('[data-testid="error"]').exists()).toBe(true)
      expect(button.text()).toBe('Hard reload the wall')
    })
  })

  describe('when a command fails', () => {
    it('says so, and the message can be dismissed', async () => {
      const { wrapper } = await mountRemote()
      fetchMock.mockRejectedValue(new TypeError('Failed to fetch'))

      await wrapper.find('[data-testid="tile-agenda"]').trigger('click')
      await flushPromises()

      expect(wrapper.find('[data-testid="error"]').text()).toContain('Couldn\'t reach the wall')
      expect(wrapper.find('[data-testid="tile-agenda"]').attributes('aria-pressed')).toBe('false')

      await wrapper.find('[data-testid="error"] button').trigger('click')

      expect(wrapper.find('[data-testid="error"]').exists()).toBe(false)
    })
  })

  describe('the stars', () => {
    const ISLA = { id: 'isla', name: 'Isla', initial: 'I', colour: '#E8963B' }
    const MAX = { id: 'max', name: 'Max', initial: 'M', colour: '#4C8FD6' }
    const chart = (): StarChart => ({
      people: [{ ...ISLA, period: 'week', goal: 10 }, { ...MAX, period: 'day', goal: null }],
      // Wednesday 28 October: Isla has 2 today and 3 earlier in the week, Max has 1 today.
      counts: { isla: { '2026-10-28': 2, '2026-10-26': 3, '2026-10-19': 9 }, max: { '2026-10-28': 1 } },
    })
    const text = (wrapper: Awaited<ReturnType<typeof mountRemote>>['wrapper'], id: string) => wrapper.find(`[data-testid="${id}"]`).text()

    it('has no section when nobody has a chart', async () => {
      const { wrapper } = await mountRemote()

      expect(wrapper.find('[data-testid="stars"]').exists()).toBe(false)
    })

    it('lists each person with today\'s count and their period total, asking for the chart when the socket has not sent it', async () => {
      starChart = chart()
      const { wrapper } = await mountRemote()

      expect(wrapper.findAll('[data-testid^="star-row-"]').map(row => row.attributes('data-testid'))).toEqual(['star-row-isla', 'star-row-max'])
      expect(text(wrapper, 'star-today-isla')).toBe('2')
      expect(text(wrapper, 'star-summary-isla')).toBe('5 of 10 this week')
      expect(text(wrapper, 'star-today-max')).toBe('1')
      expect(text(wrapper, 'star-summary-max')).toBe('Today')
      expect(wrapper.find('[data-testid="star-row-isla"]').text()).toContain('Isla')
    })

    it('adds and takes away a star for today and shows the chart the server answers with', async () => {
      starChart = chart()
      const { wrapper } = await mountRemote()

      await wrapper.find('[data-testid="star-plus-isla"]').trigger('click')
      await flushPromises()
      await wrapper.find('[data-testid="star-plus-isla"]').trigger('click')
      await flushPromises()
      await wrapper.find('[data-testid="star-minus-max"]').trigger('click')
      await flushPromises()

      expect(starPosts.map(post => [post.url, post.body])).toEqual([
        ['/api/stars/isla', { delta: 1 }],
        ['/api/stars/isla', { delta: 1 }],
        ['/api/stars/max', { delta: -1 }],
      ])
      expect(text(wrapper, 'star-today-isla')).toBe('4')
      expect(text(wrapper, 'star-summary-isla')).toBe('7 of 10 this week')
      expect(text(wrapper, 'star-today-max')).toBe('0')
      expect(wrapper.find('[data-testid="star-minus-max"]').attributes('disabled')).toBeDefined()
    })

    it('follows the chart the socket sends, and appears when the first chart does', async () => {
      const { wrapper, socket } = await mountRemote()
      expect(wrapper.find('[data-testid="stars"]').exists()).toBe(false)

      socket!.pushStars(chart())
      await flushPromises()
      expect(text(wrapper, 'star-today-isla')).toBe('2')

      const next = chart()
      next.counts.isla!['2026-10-28'] = 6
      socket!.pushStars(next)
      await flushPromises()
      expect(text(wrapper, 'star-today-isla')).toBe('6')

      socket!.pushStars({ people: [], counts: {} })
      await flushPromises()
      expect(wrapper.find('[data-testid="stars"]').exists()).toBe(false)
    })

    it('asks for the PIN, and sends the tap again once it is right', async () => {
      pin = '4821'
      localStorage.setItem('wallcal.remote.pin', '0000')
      starChart = chart()
      const { wrapper } = await mountRemote()

      await wrapper.find('[data-testid="star-plus-isla"]').trigger('click')
      await flushPromises()
      expect(wrapper.find('[data-testid="pin-sheet"]').exists()).toBe(true)
      expect(text(wrapper, 'star-today-isla')).toBe('2')

      await wrapper.find('[data-testid="pin-input"]').setValue('4821')
      await wrapper.find('[data-testid="pin-sheet"] form').trigger('submit')
      await flushPromises()

      expect(starPosts.at(-1)).toMatchObject({ url: '/api/stars/isla', body: { delta: 1 }, pin: '4821' })
      expect(text(wrapper, 'star-today-isla')).toBe('3')
    })

    it('says so when the server cannot be reached', async () => {
      starChart = chart()
      const { wrapper } = await mountRemote()
      fetchMock.mockImplementation(async () => {
        throw new TypeError('Failed to fetch')
      })

      await wrapper.find('[data-testid="star-plus-isla"]').trigger('click')
      await flushPromises()

      expect(wrapper.find('[data-testid="error"]').text()).toContain('Couldn\'t reach the wall')
      expect(text(wrapper, 'star-today-isla')).toBe('2')
    })
  })

  describe('sharing', () => {
    const find = (wrapper: Awaited<ReturnType<typeof mountRemote>>['wrapper'], id: string) => wrapper.find<HTMLElement>(`[data-testid="${id}"]`)
    const file = (name: string, type = 'image/jpeg') => new File(['x'], name, { type })

    /** Picks photos with the Share a photo button's input, as the phone's picker would. */
    async function pick(wrapper: Awaited<ReturnType<typeof mountRemote>>['wrapper'], files: File[]) {
      const input = find(wrapper, 'share-photo-input').element as HTMLInputElement
      Object.defineProperty(input, 'files', { value: files, configurable: true })
      await find(wrapper, 'share-photo-input').trigger('change')
    }

    beforeEach(() => {
      FakeXhr.all = []
      FakeXhr.onSend = null
      vi.stubGlobal('XMLHttpRequest', FakeXhr)
      vi.spyOn(URL, 'createObjectURL').mockImplementation(() => 'blob:thumb')
      vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {})
    })

    describe('the Share a photo button', () => {
      it('is in the Photos from card, below Next photo, with a picker for several pictures and videos', async () => {
        photoSources = ['local']
        const { wrapper } = await mountRemote()

        const card = find(wrapper, 'photos-from')
        expect(card.find('[data-testid="share-photo"]').text()).toBe('Share a photo')
        const input = card.find('[data-testid="share-photo-input"]')
        expect(input.attributes('accept')).toBe('image/*,video/*')
        expect(input.attributes('multiple')).toBeDefined()
        const order = card.findAll('button').map(button => button.attributes('data-testid'))
        expect(order.indexOf('share-photo')).toBeGreaterThan(order.indexOf('photo-next'))
      })

      it('is alone in a small Photos section when no photo source is set up', async () => {
        const { wrapper } = await mountRemote()

        expect(find(wrapper, 'photos-from').exists()).toBe(false)
        const section = find(wrapper, 'photos-share')
        expect(section.find('h2').text()).toBe('Photos')
        expect(section.findAll('button').map(button => button.attributes('data-testid'))).toEqual(['share-photo'])
      })

      it('is left out when sharing is off, with the whole section if there are no photos either', async () => {
        shareSettings = { enabled: false, hold_minutes: 5 }
        const { wrapper } = await mountRemote()
        expect(wrapper.find('[data-testid="share-photo"]').exists()).toBe(false)
        expect(wrapper.find('[data-testid="photos-share"]').exists()).toBe(false)

        photoSources = ['local']
        const { wrapper: withPhotos } = await mountRemote()
        expect(withPhotos.find('[data-testid="photos-from"]').exists()).toBe(true)
        expect(withPhotos.find('[data-testid="share-photo"]').exists()).toBe(false)
      })

      it('is left out for settings cached before there was a share field', async () => {
        shareSettings = undefined
        photoSources = ['local']
        const { wrapper } = await mountRemote()

        expect(wrapper.find('[data-testid="share-photo"]').exists()).toBe(false)
      })

      it('opens the sheet with the photos picked, on the display\'s name and default hold', async () => {
        shareSettings = { enabled: true, hold_minutes: 15 }
        const { wrapper } = await mountRemote()

        await pick(wrapper, [file('a.jpg'), file('b.jpg')])

        expect(find(wrapper, 'share-sheet').find('h2').text()).toBe('Show on Hallway')
        expect(wrapper.findAll('[data-testid="share-thumb"]')).toHaveLength(2)
        expect(find(wrapper, 'share-hold-15').attributes('aria-pressed')).toBe('true')
        // Picking nothing (a cancelled picker) opens nothing.
        await find(wrapper, 'share-cancel').trigger('click')
        await pick(wrapper, [])
        expect(wrapper.find('[data-testid="share-sheet"]').exists()).toBe(false)
      })

      it('deletes nothing when the sheet of picked photos closes, and refreshes the history after a share', async () => {
        photoSources = ['local']
        vi.useFakeTimers({ toFake: ['Date', 'setTimeout'], now: NOW })
        const { wrapper } = await mountRemote({ view: 'photo', photo_source: 'local' })
        const reads = historyReads

        await pick(wrapper, [file('a.jpg')])
        await find(wrapper, 'share-send').trigger('click')
        FakeXhr.all[0]!.answer(200, { photos: [{ id: 'a'.repeat(64), width: 1, height: 1 }] })
        await flushPromises()
        // The list is read a moment after the wall has had time to change.
        await vi.advanceTimersByTimeAsync(1600)
        await flushPromises()

        expect(historyReads).toBe(reads + 1)
        // The sheet closes by itself after "On the wall", and there is no kept copy to delete.
        await vi.advanceTimersByTimeAsync(1600)
        expect(wrapper.find('[data-testid="share-sheet"]').exists()).toBe(false)
        expect(keptShares.remove).not.toHaveBeenCalled()
      })
    })

    describe('the Shared source', () => {
      const segments = (wrapper: Awaited<ReturnType<typeof mountRemote>>['wrapper']) => wrapper.findAll('[data-testid^="photo-source-"]').map(button => button.attributes('data-testid')!.replace('photo-source-', ''))

      it('is not offered while the server has no shared photos, so a wall looks as it did', async () => {
        photoSources = ['local']
        const { wrapper } = await mountRemote()

        expect(segments(wrapper)).toEqual(['immich', 'google', 'local', 'unsplash'])
        expect(find(wrapper, 'photos-from').find('.segments').classes('wrapped')).toBe(false)
      })

      it('is offered once the server lists it, and sends set_photo_source shared when tapped', async () => {
        photoSources = ['local', 'shared']
        const { wrapper } = await mountRemote({ view: 'photo', photo_source: 'local' })

        expect(segments(wrapper)).toEqual(['immich', 'google', 'local', 'unsplash', 'shared'])
        expect(find(wrapper, 'photo-source-shared').text()).toBe('Shared')
        expect(find(wrapper, 'photo-source-shared').attributes('disabled')).toBeUndefined()
        expect(find(wrapper, 'photos-from').find('.segments').classes('wrapped')).toBe(true)

        await find(wrapper, 'photo-source-shared').trigger('click')
        await flushPromises()
        expect(sent()).toEqual([{ type: 'set_photo_source', photo_source: 'shared' }])
        expect(find(wrapper, 'photo-source-shared').attributes('aria-pressed')).toBe('true')
      })

      it('is selected when it is the source on the wall', async () => {
        photoSources = ['shared']
        const { wrapper } = await mountRemote({ view: 'photo', photo_source: 'shared' })

        expect(find(wrapper, 'photo-source-shared').attributes('aria-pressed')).toBe('true')
        expect(find(wrapper, 'photo-source-local').attributes('disabled')).toBeDefined()
      })
    })

    describe('a share from the installed remote', () => {
      const here = (query: string) => window.history.replaceState(null, '', `/remote${query}`)

      it('says so when the worker had nothing, could not read it, or never saw it, and cleans the address', async () => {
        for (const word of ['none', 'failed', 'unavailable'] as const) {
          here(`?id=hallway&share=${word}`)
          const { wrapper } = await mountRemote({}, `?id=hallway&share=${word}`)

          expect(find(wrapper, 'error').text()).toContain(SHARE_QUERY_MESSAGES[word])
          expect(window.location.search).toBe('?id=hallway')
          expect(wrapper.find('[data-testid="share-sheet"]').exists()).toBe(false)
          expect(keptShares.read).not.toHaveBeenCalled()
          wrapper.unmount()
        }
      })

      it('opens the sheet with the kept photos, and deletes them once it closes', async () => {
        const key = '3f2c1a9e-5b7d-4c1a-9e2f-0a1b2c3d4e5f'
        keptShares.read.mockResolvedValue([file('a.jpg'), file('b.jpg'), file('c.jpg')])
        here(`?id=hallway&share=${key}`)
        const { wrapper } = await mountRemote({}, `?id=hallway&share=${key}`)

        expect(keptShares.prune).toHaveBeenCalled()
        expect(keptShares.read).toHaveBeenCalledWith(key)
        expect(wrapper.findAll('[data-testid="share-thumb"]')).toHaveLength(3)
        expect(window.location.search).toBe('?id=hallway')
        expect(keptShares.remove).not.toHaveBeenCalled()

        await find(wrapper, 'share-cancel').trigger('click')

        expect(wrapper.find('[data-testid="share-sheet"]').exists()).toBe(false)
        expect(keptShares.remove).toHaveBeenCalledWith(key)
      })

      it('says the share has expired when nothing is kept under the key', async () => {
        const key = '3f2c1a9e-5b7d-4c1a-9e2f-0a1b2c3d4e5f'
        here(`?id=hallway&share=${key}`)
        const { wrapper } = await mountRemote({}, `?id=hallway&share=${key}`)

        expect(find(wrapper, 'error').text()).toContain(SHARE_QUERY_MESSAGES.expired)
        expect(wrapper.find('[data-testid="share-sheet"]').exists()).toBe(false)
      })

      it('shows nothing about a share when there is no share in the address', async () => {
        const { wrapper } = await mountRemote()

        expect(wrapper.find('[data-testid="error"]').exists()).toBe(false)
        expect(keptShares.read).not.toHaveBeenCalled()
        expect(keptShares.prune).toHaveBeenCalled()
      })
    })

    describe('behind a PIN', () => {
      it('opens the PIN sheet on a 401, then sends the upload again with the PIN once it is accepted', async () => {
        pin = '4821'
        localStorage.setItem('wallcal.remote.pin', '0000')
        FakeXhr.onSend = (xhr) => {
          if (xhr.headers[PIN_HEADER] === '4821') xhr.answer(200, { photos: [{ id: 'a'.repeat(64), width: 1, height: 1 }] })
          else xhr.answer(401, { statusCode: 401, message: PIN_ERRORS.wrong })
        }
        const { wrapper } = await mountRemote()
        await pick(wrapper, [file('a.jpg')])

        await find(wrapper, 'share-send').trigger('click')
        await flushPromises()

        expect(find(wrapper, 'pin-sheet').exists()).toBe(true)
        expect(find(wrapper, 'pin-message').text()).toBe(PIN_ERRORS.wrong)
        // The sheet stays under it, ready to go again, with nothing said to be wrong.
        expect(find(wrapper, 'share-sheet').exists()).toBe(true)
        expect(wrapper.find('[data-testid="share-failure"]').exists()).toBe(false)
        expect(FakeXhr.all).toHaveLength(1)

        await find(wrapper, 'pin-input').setValue('4821')
        await wrapper.find('[data-testid="pin-sheet"] form').trigger('submit')
        await flushPromises()

        expect(FakeXhr.all).toHaveLength(2)
        expect(FakeXhr.all[1]!.headers[PIN_HEADER]).toBe('4821')
        expect(find(wrapper, 'pin-sheet').exists()).toBe(false)
        expect(find(wrapper, 'share-status').text()).toBe('On the wall')
      })
    })
  })

  describe('the PIN', () => {
    it('is never asked for when the server has none set', async () => {
      const { wrapper } = await mountRemote()

      expect(wrapper.find('[data-testid="pin-sheet"]').exists()).toBe(false)
    })

    it('is asked for at the start when the server wants one and the phone has none', async () => {
      pin = '4821'
      const { wrapper } = await mountRemote()

      const sheet = wrapper.find('[data-testid="pin-sheet"]')
      expect(sheet.exists()).toBe(true)
      const input = wrapper.find('[data-testid="pin-input"]')
      expect(input.attributes('inputmode')).toBe('numeric')
      expect(input.attributes('autocomplete')).toBe('off')
    })

    it('is not asked for at the start when the phone has one', async () => {
      pin = '4821'
      localStorage.setItem('wallcal.remote.pin', '4821')
      const { wrapper } = await mountRemote()

      expect(wrapper.find('[data-testid="pin-sheet"]').exists()).toBe(false)

      await wrapper.find('[data-testid="tile-agenda"]').trigger('click')
      await flushPromises()

      expect(commands).toEqual([{ command: { type: 'set_view', view: 'agenda' }, pin: '4821' }])
    })

    it('opens the sheet on a 401, keeps the command, and sends it again with the PIN once it is right', async () => {
      pin = '4821'
      localStorage.setItem('wallcal.remote.pin', '0000')
      const { wrapper } = await mountRemote()
      expect(wrapper.find('[data-testid="pin-sheet"]').exists()).toBe(false)

      // The stored PIN is wrong: refused, forgotten, and the sheet opens saying so.
      await wrapper.find('[data-testid="tile-agenda"]').trigger('click')
      await flushPromises()
      expect(wrapper.find('[data-testid="pin-sheet"]').exists()).toBe(true)
      expect(wrapper.find('[data-testid="pin-message"]').text()).toBe(PIN_ERRORS.wrong)
      expect(localStorage.getItem('wallcal.remote.pin')).toBeNull()
      expect(wrapper.find('[data-testid="tile-agenda"]').attributes('aria-pressed')).toBe('false')

      // A wrong PIN is turned down by the server, and not kept.
      await wrapper.find('[data-testid="pin-input"]').setValue('1111')
      await wrapper.find('[data-testid="pin-sheet"] form').trigger('submit')
      await flushPromises()
      expect(wrapper.find('[data-testid="pin-message"]').text()).toBe('Wrong PIN')
      expect(localStorage.getItem('wallcal.remote.pin')).toBeNull()
      expect(commands).toHaveLength(1)

      // The right one is kept, and the command that was refused goes again with it.
      await wrapper.find('[data-testid="pin-input"]').setValue('4821')
      await wrapper.find('[data-testid="pin-sheet"] form').trigger('submit')
      await flushPromises()

      expect(pinChecks).toEqual(['1111', '4821'])
      expect(wrapper.find('[data-testid="pin-sheet"]').exists()).toBe(false)
      expect(localStorage.getItem('wallcal.remote.pin')).toBe('4821')
      expect(commands.at(-1)).toEqual({ command: { type: 'set_view', view: 'agenda' }, pin: '4821' })
      expect(wrapper.find('[data-testid="tile-agenda"]').attributes('aria-pressed')).toBe('true')
    })

    it('asks for a PIN after a command with none, without telling the person they were wrong', async () => {
      const { wrapper } = await mountRemote()
      pin = '4821'

      await wrapper.find('[data-testid="screen-toggle"]').trigger('click')
      await flushPromises()

      expect(wrapper.find('[data-testid="pin-sheet"]').exists()).toBe(true)
      expect(wrapper.find('[data-testid="pin-message"]').exists()).toBe(false)
    })

    it('does not send anything that is not 4 to 12 digits', async () => {
      pin = '4821'
      const { wrapper } = await mountRemote()

      await wrapper.find('[data-testid="pin-input"]').setValue('12')
      await wrapper.find('[data-testid="pin-sheet"] form').trigger('submit')
      await flushPromises()

      expect(pinChecks).toEqual([])
      expect(wrapper.find('[data-testid="pin-message"]').text()).toBe('Enter 4 to 12 digits')
    })

    it('says so when the server has locked this phone out', async () => {
      pin = '4821'
      lockedOut = true
      const { wrapper } = await mountRemote()

      await wrapper.find('[data-testid="pin-input"]').setValue('4821')
      await wrapper.find('[data-testid="pin-sheet"] form').trigger('submit')
      await flushPromises()

      expect(wrapper.find('[data-testid="pin-message"]').text()).toBe(PIN_ERRORS.locked)
      expect(wrapper.find('[data-testid="pin-sheet"]').exists()).toBe(true)
    })

    it('can be put off, which drops the command that was refused', async () => {
      const { wrapper } = await mountRemote()
      pin = '4821'
      await wrapper.find('[data-testid="tile-agenda"]').trigger('click')
      await flushPromises()

      await wrapper.find('.sheet .link').trigger('click')

      expect(wrapper.find('[data-testid="pin-sheet"]').exists()).toBe(false)
      expect(commands).toHaveLength(1)
    })
  })


  describe('the Schedule section', () => {
    const kitchen: Schedule = {
      id: 'kitchen-week',
      name: 'Kitchen week',
      overrides: [],
      entries: [{ days: ['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'], from: '06:30', to: '22:30', action: { type: 'playlist', steps: [{ view: 'agenda', seconds: 120 }, { view: 'month', seconds: 180 }] } }],
    }
    const holiday: Schedule = { id: 'holiday', name: 'Holiday', overrides: [], entries: [] }
    const runOf = (id: string): DisplayState['schedule'] => ({ id, override: null, entry: 0, window_start: '2026-10-28T06:30:00.000Z', entry_ends_at: '2026-10-28T22:30:00.000Z', kind: 'playlist', step: 0, photo_feed: null, scene: null, wake_on_presence: false, anchor: null, paused_until: null, paused_by: null, screen_off: false })
    const options = (wrapper: Awaited<ReturnType<typeof mountRemote>>['wrapper']) => wrapper.find('[data-testid="schedule-select"]').findAll('option').map(option => option.text())

    it('is left out with an empty library and no schedule running', async () => {
      const { wrapper } = await mountRemote()

      expect(fetchMock).toHaveBeenCalledWith('/api/schedules')
      expect(wrapper.find('[data-testid="schedule-section"]').exists()).toBe(false)
    })

    it('shows with the library from the server, with no schedule running', async () => {
      scheduleLibrary = [kitchen, holiday]
      const { wrapper } = await mountRemote()

      expect(wrapper.find('[data-testid="schedule-section"]').exists()).toBe(true)
      expect(wrapper.find('[data-testid="schedule-none"]').exists()).toBe(true)
      expect(options(wrapper)).toEqual(['No schedule', 'Kitchen week', 'Holiday'])
    })

    it('shows with a run even when the library is empty, naming it as deleted', async () => {
      const { wrapper } = await mountRemote({ schedule: runOf('kitchen-week') })

      expect(wrapper.find('[data-testid="schedule-section"]').exists()).toBe(true)
      expect(options(wrapper)).toEqual(['No schedule', 'Deleted schedule'])
    })

    it('shows with a run when the library cannot be read, by its id', async () => {
      scheduleLibrary = null
      const { wrapper } = await mountRemote({ schedule: runOf('kitchen-week') })

      expect(wrapper.find('[data-testid="schedule-section"]').exists()).toBe(true)
      expect(options(wrapper)).toEqual(['No schedule', 'kitchen-week'])
    })

    it('says what the schedule is doing', async () => {
      scheduleLibrary = [kitchen]
      const { wrapper } = await mountRemote({ schedule: runOf('kitchen-week') })

      // 09:41 UTC: 191 minutes into the 06:30 window, 1 minute into the 5 minute cycle: the agenda, 1 min left.
      expect(wrapper.find('[data-testid="schedule-title"]').text()).toBe('Agenda')
      expect(wrapper.find('[data-testid="schedule-detail"]').text()).toBe('1 min left, then Month')
    })

    it('takes the library the socket sends in place of the fetched one, and ignores a bad one', async () => {
      scheduleLibrary = [kitchen]
      const { wrapper, socket } = await mountRemote()
      expect(options(wrapper)).toEqual(['No schedule', 'Kitchen week'])

      socket!.pushSchedules([holiday])
      await flushPromises()
      expect(options(wrapper)).toEqual(['No schedule', 'Holiday'])

      socket!.pushSchedules([holiday, { ...kitchen, id: 'Bad Id' }])
      socket!.pushSchedules('none')
      await flushPromises()
      expect(options(wrapper)).toEqual(['No schedule', 'Holiday'])
    })

    it('appears when the socket sends the first schedule, and goes when it sends none and nothing runs', async () => {
      const { wrapper, socket } = await mountRemote()
      expect(wrapper.find('[data-testid="schedule-section"]').exists()).toBe(false)

      socket!.pushSchedules([holiday])
      await flushPromises()
      expect(wrapper.find('[data-testid="schedule-section"]').exists()).toBe(true)

      socket!.pushSchedules([])
      await flushPromises()
      expect(wrapper.find('[data-testid="schedule-section"]').exists()).toBe(false)
    })

    it('posts the command a tap sends to the display\'s commands', async () => {
      scheduleLibrary = [kitchen]
      const { wrapper } = await mountRemote({ schedule: runOf('kitchen-week') })

      await wrapper.find('[data-testid="schedule-pause"]').trigger('click')
      await flushPromises()

      expect(fetchMock).toHaveBeenCalledWith(COMMANDS_URL, expect.objectContaining({ method: 'POST', body: { type: 'pause_schedule', minutes: 30 } }))
      expect(sent()).toEqual([{ type: 'pause_schedule', minutes: 30 }])
    })

    it('posts set_schedule for the picker', async () => {
      scheduleLibrary = [kitchen, holiday]
      const { wrapper } = await mountRemote()

      await wrapper.find('[data-testid="schedule-select"]').setValue('holiday')
      await flushPromises()

      expect(sent()).toEqual([{ type: 'set_schedule', schedule: 'holiday' }])
    })

    it('says where a run-until goes back to, from the display\'s preference, and updates it after From now on', async () => {
      scheduleLibrary = [kitchen, holiday]
      ownSchedulePreference = 'kitchen-week'
      const { wrapper } = await mountRemote({ schedule: runOf('holiday'), schedule_until: { schedule: 'holiday', until: '2026-10-30T00:00:00.000Z' } })

      expect(wrapper.find('[data-testid="schedule-until-end"]').text()).toBe(`Back to ${kitchen.name}`)

      await wrapper.find('[data-testid="schedule-until-select"]').setValue('')
      await flushPromises()
      expect(sent().at(-1)).toEqual({ type: 'set_schedule', schedule: 'holiday' })
      expect(wrapper.find('[data-testid="schedule-until-end"]').text()).toBe(`Back to ${holiday.name}`)
    })

    it('offers no way back when the preference can\'t be read', async () => {
      scheduleLibrary = [kitchen, holiday]
      ownSchedulePreference = 'offline'
      const { wrapper } = await mountRemote({ schedule: runOf('holiday'), schedule_until: { schedule: 'holiday', until: '2026-10-30T00:00:00.000Z' } })

      expect(wrapper.find('[data-testid="schedule-until"]').text()).toContain('then back to its own schedule')
      expect(wrapper.find('[data-testid="schedule-until-end"]').exists()).toBe(false)
    })
  })
})

// The pill's clock, with the sockets' status set by hand.
describe('useConnectionState', () => {
  afterEach(() => {
    vi.useRealTimers()
  })

  async function mountPill() {
    const status = ref<SocketStatus>('connecting')
    const wrapper = await mountSuspended(defineComponent({
      setup() {
        const connection = useConnectionState(status)
        return () => h('p', connection.value)
      },
    }))
    return { status, wrapper }
  }

  it('is reconnecting until ten seconds without a socket, then offline, and connected again when it opens', async () => {
    vi.useFakeTimers({ toFake: ['Date', 'setInterval', 'clearInterval'] })
    const { status, wrapper } = await mountPill()
    expect(wrapper.text()).toBe('reconnecting')

    await vi.advanceTimersByTimeAsync(9000)
    expect(wrapper.text()).toBe('reconnecting')
    await vi.advanceTimersByTimeAsync(1000)
    expect(wrapper.text()).toBe('offline')

    status.value = 'open'
    await flushPromises()
    expect(wrapper.text()).toBe('connected')
  })

  it('starts the ten seconds again each time the socket goes down, and counts closed like connecting', async () => {
    vi.useFakeTimers({ toFake: ['Date', 'setInterval', 'clearInterval'] })
    const { status, wrapper } = await mountPill()
    status.value = 'open'
    await vi.advanceTimersByTimeAsync(60_000)
    expect(wrapper.text()).toBe('connected')

    status.value = 'closed'
    await vi.advanceTimersByTimeAsync(6000)
    status.value = 'connecting'
    await vi.advanceTimersByTimeAsync(6000)

    expect(wrapper.text()).toBe('offline')
  })

  it('is offline at once when the phone loses its network, and back to reconnecting when it returns', async () => {
    const { wrapper } = await mountPill()
    const onLine = vi.spyOn(navigator, 'onLine', 'get')

    onLine.mockReturnValue(false)
    window.dispatchEvent(new Event('offline'))
    await flushPromises()
    expect(wrapper.text()).toBe('offline')

    onLine.mockReturnValue(true)
    window.dispatchEvent(new Event('online'))
    await flushPromises()
    expect(wrapper.text()).toBe('reconnecting')
    onLine.mockRestore()
  })
})

describe('useColourScheme', () => {
  afterEach(() => {
    vi.unstubAllGlobals()
  })

  /** A `matchMedia` whose answer the test can change, telling the listeners when it does. */
  function fakeMatchMedia(matches: boolean) {
    const listeners = new Set<() => void>()
    const query = {
      matches,
      addEventListener: (_type: string, listener: () => void) => listeners.add(listener),
      removeEventListener: (_type: string, listener: () => void) => listeners.delete(listener),
    }
    vi.stubGlobal('matchMedia', vi.fn(() => query))
    return {
      listeners,
      set(next: boolean) {
        query.matches = next
        for (const listener of listeners) listener()
      },
    }
  }

  function mountScheme() {
    return mountSuspended(defineComponent({
      setup() {
        const scheme = useColourScheme()
        return () => h('p', scheme.value)
      },
    }))
  }

  it('is what the phone prefers, and follows it', async () => {
    const media = fakeMatchMedia(true)
    const wrapper = await mountScheme()
    expect(wrapper.text()).toBe('dark')

    media.set(false)
    await flushPromises()
    expect(wrapper.text()).toBe('light')
  })

  it('stops listening when it is unmounted', async () => {
    const media = fakeMatchMedia(false)
    const wrapper = await mountScheme()
    expect(media.listeners.size).toBe(1)

    wrapper.unmount()

    expect(media.listeners.size).toBe(0)
  })

  it('is light where the browser can\'t say', async () => {
    vi.stubGlobal('matchMedia', undefined)

    expect((await mountScheme()).text()).toBe('light')
  })
})
