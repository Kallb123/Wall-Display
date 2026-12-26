import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest'
import { flushPromises } from '@vue/test-utils'
import { mockNuxtImport, mountSuspended } from '@nuxt/test-utils/runtime'
import AgendaClassicView from '~/components/views/AgendaClassicView.vue'
import AgendaView from '~/components/views/AgendaView.vue'
import MonthClassicView from '~/components/views/MonthClassicView.vue'
import NightView from '~/components/views/NightView.vue'
import DisplayPage from '~/pages/display.vue'
import { burnInOffset, pillCorner } from '~/utils/burnIn'
import { PALETTES, THEMES } from '~/utils/themes'
import { PORTRAIT_VIEWS } from '~/utils/views'
import { displayStateSchema } from '../../shared/display'
import type { DisplayState, View } from '../../shared/display'
import type { SpecialDaysResolution, Takeover } from '../../shared/special-days'
import type { CalendarEvent } from '../../shared/types/events'

// The wall page and what it does with special days (architecture §6): the
// takeover's palette, art and greeting, a takeover that is out of date, the
// photo and night views, a preview, and the evening preload. The looks are in
// test/visual/special-days.spec.ts. The server is pretended: `$fetch` answers
// as the routes do, the socket is one the test pushes messages through, and
// only the clock is faked (the page ticks on setInterval).

const { fetchMock } = vi.hoisted(() => ({ fetchMock: vi.fn() }))
mockNuxtImport('$fetch', () => fetchMock)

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
  push(message: unknown) {
    this.onmessage?.({ data: JSON.stringify(message) })
  }
}

class FakeImage {
  static all: FakeImage[] = []
  static broken = false
  src = ''
  decoded = 0
  constructor() {
    FakeImage.all.push(this)
  }

  decode() {
    this.decoded++
    return FakeImage.broken ? Promise.reject(new Error('broken')) : Promise.resolve()
  }
}

// Halloween 2026, a Saturday, at 10:00 in London (the clocks went back on the 25th).
const NOW = new Date('2026-10-31T10:00:00Z')

const halloween: Takeover = { id: 'halloween', name: 'Halloween', date: '2026-10-31', greeting: 'Happy Halloween', palette: 'night', animation: null, full_art: 'wall.webp', extra_art: 'bat.png', full_art_portrait: 'wall-tall.webp', backdrop_art: null, backdrop_art_portrait: null, extra_art_portrait: 'bat-tall.png', person: null }
const resolution = (changes: Partial<SpecialDaysResolution> = {}): SpecialDaysResolution => ({
  today: '2026-10-31',
  from: '2026-09-28',
  to: '2026-12-13',
  tiles: [{ date: '2026-10-31', days: [{ id: 'halloween', name: 'Halloween', palette: 'night', tile_art: 'pumpkin.svg', person: null }] }],
  current: { id: 'halloween', name: 'Halloween', person: null },
  takeover: halloween,
  tomorrow_art: [],
  ...changes,
})
// What the server answers for a preview of Christmas: its own date, takeover and tiles.
const christmas = resolution({
  today: '2026-12-25',
  from: '2026-11-16',
  to: '2027-01-10',
  tiles: [{ date: '2026-12-25', days: [{ id: 'christmas', name: 'Christmas', palette: 'frost', tile_art: 'tree.svg', person: null }] }],
  current: { id: 'christmas', name: 'Christmas', person: null },
  takeover: { id: 'christmas', name: 'Christmas', date: '2026-12-25', greeting: 'Merry Christmas', palette: 'frost', animation: null, full_art: 'snow.webp', extra_art: null, full_art_portrait: null, backdrop_art: null, backdrop_art_portrait: null, extra_art_portrait: null, person: null },
})

const state = (changes: Partial<DisplayState> = {}): DisplayState => displayStateSchema.parse({ view: 'month', ...changes })

let requests: { url: string, query: Record<string, string> | undefined }[]
/** What `GET /api/special-days/preview` answers, or null to fail. */
let previewAnswer: (query: Record<string, string>) => SpecialDaysResolution | null
/** What the display's settings say beyond the usual: `burn_in`, `night_text` and `orientation`, for the tests of those. */
let settingsExtra: Record<string, unknown>
/** What `GET /api/events` answers. */
let eventsAnswer: CalendarEvent[]

function server(url: string, options?: { query?: Record<string, string> }) {
  requests.push({ url, query: options?.query })
  if (url === '/api/displays') return [{ id: 'hallway', name: 'Hallway', theme: 'light', highlight_font: 'caprasimo', style: 'soft', styles: { month: 'soft', week: 'soft', week_parts: 'soft', agenda: 'soft', days: 'soft', today: 'soft', stars: 'soft' }, week_start: 'monday', timezone: 'Europe/London', burn_in: true, motion: 'off', takeover_art: 'behind', orientation: 'auto', night_text: 'none', week_hours: { from: 7, to: 21 }, day_parts: { afternoon: 12, evening: 17 }, weather_on_dates: { month: true, week: true, week_parts: true, agenda: true }, weather_animations: {}, wind_above: null, wind_unit: null, show_locations: true, ...settingsExtra }]
  if (url === '/api/events') return { events: eventsAnswer }
  if (url === '/api/special-days/preview') {
    const answer = previewAnswer(options?.query ?? {})
    if (!answer) throw new Error('Unknown special day')
    return { special_days: answer }
  }
  throw new Error(`Not found: ${url}`)
}

const originalWindow = { width: window.innerWidth, height: window.innerHeight }
/** Resizes the window the page is mounted in (the page reads it when it mounts and on `resize`). */
function resizeWindow(width: number, height: number) {
  window.innerWidth = width
  window.innerHeight = height
  window.dispatchEvent(new Event('resize'))
}

const mounted: { unmount: () => void }[] = []

async function openWall(initial: { state?: DisplayState, specialDays?: SpecialDaysResolution | null, query?: string } = {}) {
  const wrapper = await mountSuspended(DisplayPage, { route: `/display?id=hallway${initial.query ?? ''}` })
  mounted.push(wrapper)
  await flushPromises()
  const socket = FakeSocket.all.at(-1)!
  const send = async (message: unknown) => {
    socket.push(message)
    await flushPromises()
  }
  await send({ type: 'state.updated', display_id: 'hallway', state: initial.state ?? state() })
  if (initial.specialDays !== undefined) await send({ type: 'special_days.updated', special_days: initial.specialDays })
  return {
    wrapper,
    stage: () => wrapper.find('[data-testid="stage"]'),
    // Where `element` is in the stage in document order: later is painted over earlier (nothing in the stage has a z-index), whether it sits in the shifting layer or after it like the dimmer.
    positionInStage: (element: Element) => [...wrapper.find('[data-testid="stage"]').element.querySelectorAll('*')].indexOf(element),
    setState: (changes: Partial<DisplayState>) => send({ type: 'state.updated', display_id: 'hallway', state: state(changes) }),
    setAlarm: (next: string | null) => send({ type: 'alarm.updated', alarm: next }),
    setSpecialDays: (next: SpecialDaysResolution | null) => send({ type: 'special_days.updated', special_days: next }),
    // The page ticks on setInterval, which is faked.
    tick: async (ms: number) => {
      await vi.advanceTimersByTimeAsync(ms)
      await flushPromises()
    },
    // Moves the clock on by `ms` at once, then lets the page tick once, so it sees the new time. Ticking every second of a quarter of an hour renders the month view 900 times, which is slow enough to time out on a busy CI runner. Only for tests that look at where the page is by then, not at what happens on the way.
    jump: async (ms: number) => {
      vi.setSystemTime(Date.now() + ms - 1000)
      await vi.advanceTimersByTimeAsync(1000)
      await flushPromises()
    },
  }
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date', 'setInterval', 'clearInterval'], now: NOW })
  fetchMock.mockImplementation(server)
  FakeSocket.all = []
  FakeImage.all = []
  FakeImage.broken = false
  vi.stubGlobal('WebSocket', FakeSocket)
  vi.stubGlobal('Image', FakeImage)
  requests = []
  settingsExtra = {}
  eventsAnswer = []
  previewAnswer = () => christmas
  localStorage.clear()
})

afterEach(() => {
  window.innerWidth = originalWindow.width
  window.innerHeight = originalWindow.height
  for (const wrapper of mounted.splice(0)) wrapper.unmount()
  vi.useRealTimers()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

const previewing = () => ({ special_day: 'christmas', until: '2026-10-31T10:01:00.000Z' })

describe('the wall with no special day', () => {
  it('has the display\'s own theme, no art, no badge and no palette', async () => {
    const wall = await openWall({ specialDays: null })

    expect(wall.stage().attributes('data-palette')).toBeUndefined()
    expect(wall.stage().attributes('data-preview')).toBeUndefined()
    expect(wall.stage().attributes('style')).toContain(`--bg: ${THEMES.light.bg}`)
    expect(wall.wrapper.find('[data-testid="takeover-full"]').exists()).toBe(false)
    expect(wall.wrapper.find('[data-testid="preview-badge"]').exists()).toBe(false)
    expect(wall.wrapper.find('[data-testid="greeting"]').exists()).toBe(false)
    expect(wall.wrapper.find('[data-testid="month-view"]').exists()).toBe(true)
  })
})

describe('a display removed on the settings page', () => {
  it('says the display is unknown, and does not connect again', async () => {
    const wall = await openWall()
    const socket = FakeSocket.all.at(-1)!
    const sockets = FakeSocket.all.length

    socket.push({ type: 'display.removed', display_id: 'hallway' })
    await flushPromises()
    socket.onclose?.()
    await vi.advanceTimersByTimeAsync(5 * 60_000)

    expect(wall.wrapper.text()).toContain('Unknown display')
    expect(FakeSocket.all).toHaveLength(sockets)
  })

  it('ignores the removal of another display', async () => {
    const wall = await openWall()

    FakeSocket.all.at(-1)!.push({ type: 'display.removed', display_id: 'kitchen' })
    await flushPromises()

    expect(wall.wrapper.text()).not.toContain('Unknown display')
  })
})

describe('the weather\'s animation', () => {
  const weather = (condition: string, updatedAt = NOW) => ({ type: 'weather.updated', weather: { current: { condition, temperature: 8 }, daily: [], hourly: [], temperature_unit: '°C', updated_at: updatedAt.toISOString() } })
  const send = async (message: unknown) => {
    FakeSocket.all.at(-1)!.push(message)
    await flushPromises()
  }
  const playing = (wall: Awaited<ReturnType<typeof openWall>>) => {
    const animation = wall.wrapper.find('[data-testid="animation"]')
    return animation.exists() ? animation.attributes('data-animation') : null
  }

  beforeEach(() => {
    settingsExtra = { weather_animations: { rainy: 'raindrops', snowy: 'snowfall' } }
  })

  it('plays while the weather is one it was chosen for, on the photo frame too', async () => {
    const wall = await openWall()
    expect(playing(wall)).toBeNull()

    await send(weather('rainy'))
    expect(playing(wall)).toBe('raindrops')
    await wall.setState({ view: 'photo' })
    expect(playing(wall)).toBe('raindrops')
    await send(weather('snowy'))
    expect(playing(wall)).toBe('snowfall')
    await send(weather('sunny'))
    expect(playing(wall)).toBeNull()
  })

  it('stops with the screen off, dimmed for the night and on the night layout', async () => {
    const wall = await openWall()
    await send(weather('rainy'))

    for (const quiet of [{ screen: 'off' }, { brightness: 30 }, { view: 'night' }] as const) {
      await wall.setState(quiet)
      expect(playing(wall), JSON.stringify(quiet)).toBeNull()
      await wall.setState({})
      expect(playing(wall)).toBe('raindrops')
    }
  })

  it('does not play for weather that is hours old', async () => {
    const wall = await openWall()
    await send(weather('rainy', new Date(NOW.getTime() - 4 * 60 * 60 * 1000)))

    expect(playing(wall)).toBeNull()
  })

  it('gives way to a takeover\'s own, and plays under a takeover with none', async () => {
    const wall = await openWall({ specialDays: resolution({ takeover: { ...halloween, animation: 'confetti' } }) })
    await send(weather('rainy'))
    expect(playing(wall)).toBe('confetti')

    await wall.setSpecialDays(resolution())
    expect(playing(wall)).toBe('raindrops')
  })
})

describe('a takeover today', () => {
  it('swaps in its palette as the theme, whatever the display\'s theme is', async () => {
    const wall = await openWall({ specialDays: resolution() })

    expect(wall.stage().attributes('data-palette')).toBe('night')
    expect(wall.stage().attributes('data-theme')).toBe('light')
    for (const [name, value] of Object.entries({ bg: PALETTES.night.bg, tile: PALETTES.night.tile, accent: PALETTES.night.accent, panel: PALETTES.night.panel })) {
      expect(wall.stage().attributes('style'), name).toContain(`--${name}: ${value}`)
    }
  })

  it('puts its art behind the view, the full art first and the extra art over it', async () => {
    const wall = await openWall({ specialDays: resolution() })

    const layers = wall.stage().findAll('img.takeover-art')
    expect(layers.map(layer => layer.attributes('src'))).toEqual(['/special-days/wall.webp', '/special-days/bat.png'])
    expect(layers.map(layer => layer.attributes('data-testid'))).toEqual(['takeover-full', 'takeover-extra'])
    expect(layers.every(layer => layer.attributes('alt') === '')).toBe(true)
    // Before the view in the stage, so the view is painted over it.
    expect(wall.positionInStage(layers[1]!.element)).toBeLessThan(wall.positionInStage(wall.wrapper.find('[data-testid="month-view"]').element))
  })

  it('puts its art over the view when the display\'s takeover_art is over, still under the badges and the banner', async () => {
    settingsExtra = { takeover_art: 'over' }
    const wall = await openWall({ state: state({ overlay: { text: 'Dinner', icon: null, until: null } }), specialDays: resolution() })

    const layers = wall.stage().findAll('img.takeover-art')
    expect(layers.map(layer => layer.attributes('data-testid'))).toEqual(['takeover-full', 'takeover-extra'])
    expect(layers.every(layer => layer.attributes('data-place') === 'over')).toBe(true)
    const view = wall.wrapper.find('[data-testid="custom-layout-view"]')
    // After the view in the stage, so it is painted over it, and the view keeps its own z-indexes to itself.
    expect(wall.positionInStage(layers[0]!.element)).toBeGreaterThan(wall.positionInStage(view.element))
    expect(view.classes()).toContain('under-art')
    const banner = wall.wrapper.find('[data-testid="overlay-banner"]')
    expect(banner.exists()).toBe(true)
    expect(wall.positionInStage(banner.element)).toBeGreaterThan(wall.positionInStage(layers[1]!.element))
  })

  it('keeps the backdrop behind the view even when the rest of the art goes over it', async () => {
    settingsExtra = { takeover_art: 'over' }
    const wall = await openWall({ specialDays: resolution({ takeover: { ...halloween, backdrop_art: 'sky.webp' } }) })

    const backdrop = wall.wrapper.find('[data-testid="takeover-backdrop"]')
    expect(backdrop.attributes('src')).toBe('/special-days/sky.webp')
    const view = wall.positionInStage(wall.wrapper.find('[data-testid="month-view"]').element)
    expect(wall.positionInStage(backdrop.element)).toBeLessThan(view)
    expect(wall.positionInStage(wall.wrapper.find('[data-testid="takeover-full"]').element)).toBeGreaterThan(view)
  })

  it('keeps the art behind on the landscape stage when takeover_art is over_in_portrait', async () => {
    settingsExtra = { takeover_art: 'over_in_portrait' }
    const wall = await openWall({ specialDays: resolution() })

    expect(wall.wrapper.find('[data-testid="takeover-full"]').attributes('data-place')).toBe('behind')
    expect(wall.wrapper.find('[data-testid="month-view"]').classes()).not.toContain('under-art')
  })

  it('plays its animation over the view and the art, and under the banner', async () => {
    settingsExtra = { takeover_art: 'over' }
    const wall = await openWall({ state: state({ overlay: { text: 'Dinner', icon: null, until: null } }), specialDays: resolution({ takeover: { ...halloween, animation: 'confetti' } }) })

    const animation = wall.wrapper.find('[data-testid="animation"]')
    expect(animation.attributes('data-animation')).toBe('confetti')
    const place = wall.positionInStage(animation.element)
    expect(place).toBeGreaterThan(wall.positionInStage(wall.wrapper.find('[data-testid="takeover-extra"]').element))
    expect(place).toBeLessThan(wall.positionInStage(wall.wrapper.find('[data-testid="overlay-banner"]').element))
    expect(wall.wrapper.find('[data-testid="custom-layout-view"]').classes()).toContain('under-art')
  })

  it('plays none of it on the photo frame, which it does not take over', async () => {
    const wall = await openWall({ state: state({ view: 'photo' }), specialDays: resolution({ takeover: { ...halloween, animation: 'confetti' } }) })

    expect(wall.wrapper.find('[data-testid="animation"]').exists()).toBe(false)
  })

  it('draws no layer for art it does not have, and still changes the palette', async () => {
    const wall = await openWall({ specialDays: resolution({ takeover: { ...halloween, full_art: null, extra_art: null } }) })

    expect(wall.wrapper.find('img.takeover-art').exists()).toBe(false)
    expect(wall.stage().attributes('data-palette')).toBe('night')
  })

  it('keeps the display\'s theme for the warm palette, and says so', async () => {
    const wall = await openWall({ specialDays: resolution({ takeover: { ...halloween, palette: 'warm' } }) })

    expect(wall.stage().attributes('data-palette')).toBe('warm')
    expect(wall.stage().attributes('style')).toContain(`--bg: ${THEMES.light.bg}`)
  })

  it('draws the greeting in the month view, and the decorated tiles', async () => {
    const wall = await openWall({ specialDays: resolution() })

    expect(wall.wrapper.find('[data-testid="greeting"]').text()).toBe('Happy Halloween')
    expect(wall.wrapper.find('[data-testid="day-tile"][data-date="2026-10-31"]').attributes('data-special')).toBe('halloween')
    expect(wall.wrapper.find('[data-testid="tile-art"]').attributes('src')).toBe('/special-days/pumpkin.svg')
  })

  it('changes the agenda too, with the greeting above today\'s list', async () => {
    const wall = await openWall({ state: state({ view: 'agenda' }), specialDays: resolution() })

    expect(wall.stage().attributes('data-palette')).toBe('night')
    expect(wall.wrapper.find('[data-testid="agenda-view"] [data-testid="greeting"]').text()).toBe('Happy Halloween')
    expect(wall.wrapper.find('[data-testid="takeover-full"]').exists()).toBe(true)
  })

  it('changes the week view too, with the greeting beside the title', async () => {
    const wall = await openWall({ state: state({ view: 'week' }), specialDays: resolution() })

    expect(wall.stage().attributes('data-palette')).toBe('night')
    expect(wall.wrapper.find('[data-testid="week-view"] [data-testid="greeting"]').text()).toBe('Happy Halloween')
    expect(wall.wrapper.find('[data-testid="takeover-full"]').exists()).toBe(true)
  })

  it.each(['photo', 'night'] as const)('leaves the %s view alone', async (view) => {
    const wall = await openWall({ state: state({ view }), specialDays: resolution() })

    expect(wall.stage().attributes('data-palette')).toBeUndefined()
    expect(wall.stage().attributes('style')).toContain(`--bg: ${THEMES.light.bg}`)
    expect(wall.wrapper.find('[data-testid="takeover-full"]').exists()).toBe(false)
    expect(wall.wrapper.find('[data-testid="takeover-extra"]').exists()).toBe(false)
  })

  it('starts when the view goes from the photo frame to the calendar, and ends when it goes back', async () => {
    const wall = await openWall({ state: state({ view: 'photo' }), specialDays: resolution() })
    expect(wall.stage().attributes('data-palette')).toBeUndefined()

    await wall.setState({ view: 'month' })
    expect(wall.stage().attributes('data-palette')).toBe('night')

    await wall.setState({ view: 'night' })
    expect(wall.stage().attributes('data-palette')).toBeUndefined()
  })

  it('goes at midnight by the page\'s own clock, before the server says so', async () => {
    const wall = await openWall({ specialDays: resolution() })
    expect(wall.stage().attributes('data-palette')).toBe('night')

    // 00:00:01 on 1 November in London (the clocks have already gone back).
    vi.setSystemTime(new Date('2026-11-01T00:00:01Z'))
    await wall.tick(1000)

    expect(wall.stage().attributes('data-palette')).toBeUndefined()
    expect(wall.wrapper.find('[data-testid="takeover-full"]').exists()).toBe(false)
    expect(wall.wrapper.find('[data-testid="greeting"]').exists()).toBe(false)
    // The tiles stay: the server's resolution covers the range, and its tile for the 31st is still the 31st's.
    expect(wall.wrapper.find('[data-special="halloween"]').exists()).toBe(true)
  })

  it('is not shown from a takeover that is for yesterday', async () => {
    const wall = await openWall({ specialDays: resolution({ today: '2026-10-30', takeover: { ...halloween, date: '2026-10-30' } }) })

    expect(wall.stage().attributes('data-palette')).toBeUndefined()
    expect(wall.wrapper.find('[data-testid="takeover-full"]').exists()).toBe(false)
  })

  it('is not shown from one for tomorrow', async () => {
    const wall = await openWall({ specialDays: resolution({ takeover: { ...halloween, date: '2026-11-01' } }) })

    expect(wall.stage().attributes('data-palette')).toBeUndefined()
  })

  it('is shown from the cache until the server has been heard, if it is for today', async () => {
    localStorage.setItem('wallcal:display:hallway', JSON.stringify({
      settings: { id: 'hallway', name: 'Hallway', theme: 'light', highlight_font: 'caprasimo', style: 'soft', styles: { month: 'soft', week: 'soft', week_parts: 'soft', agenda: 'soft', days: 'soft', today: 'soft', stars: 'soft' }, week_start: 'monday', timezone: 'Europe/London' },
      state: state(),
      events: [],
      weather: null,
      special_days: resolution(),
      saved_at: NOW.toISOString(),
    }))
    const wrapper = await mountSuspended(DisplayPage, { route: '/display?id=hallway' })
    mounted.push(wrapper)

    expect(wrapper.find('[data-testid="stage"]').attributes('data-palette')).toBe('night')
  })

  it('is saved to the cache for the next load, and a preview is not', async () => {
    const wall = await openWall({ specialDays: resolution() })
    await wall.setState({ preview: previewing() })

    const cached = JSON.parse(localStorage.getItem('wallcal:display:hallway')!)
    expect(cached.special_days.takeover.id).toBe('halloween')
  })
})

describe('a preview', () => {
  it('asks the server for the day, shows a badge, and shows what it answers in its place', async () => {
    const wall = await openWall({ specialDays: resolution() })
    expect(wall.stage().attributes('data-palette')).toBe('night')

    await wall.setState({ preview: previewing() })

    expect(requests.filter(request => request.url === '/api/special-days/preview')).toEqual([{ url: '/api/special-days/preview', query: { special_day: 'christmas' } }])
    expect(wall.wrapper.find('[data-testid="preview-badge"]').text()).toBe('Preview')
    expect(wall.stage().attributes('data-preview')).toBe('true')
    expect(wall.stage().attributes('data-palette')).toBe('frost')
    expect(wall.wrapper.find('[data-testid="greeting"]').text()).toBe('Merry Christmas')
    expect(wall.wrapper.find('[data-testid="takeover-full"]').attributes('src')).toBe('/special-days/snow.webp')
    expect(wall.wrapper.find('[data-special="christmas"]').exists()).toBe(true)
    expect(wall.wrapper.find('[data-special="halloween"]').exists()).toBe(false)
  })

  it('asks for a scene by its id', async () => {
    previewAnswer = () => christmas
    const wall = await openWall()

    await wall.setState({ preview: { scene: 'birthday', until: '2026-10-31T10:01:00.000Z' } })

    expect(requests.find(request => request.url === '/api/special-days/preview')?.query).toEqual({ scene: 'birthday' })
  })

  it('shows the month of the date it answers with, and fetches that month\'s events', async () => {
    const wall = await openWall({ specialDays: resolution() })
    expect(wall.wrapper.find('[data-testid="month-title"]').text()).toBe('October 2026')

    await wall.setState({ preview: previewing() })

    expect(wall.wrapper.find('[data-testid="month-title"]').text()).toBe('December 2026')
    const fetched = requests.filter(request => request.url === '/api/events').map(request => request.query)
    expect(fetched.some(query => query?.from === '2026-11-24' && query?.to === '2027-01-15')).toBe(true)
  })

  it('shows that month even when another is pinned', async () => {
    const wall = await openWall({ state: state({ month: '2026-03' }), specialDays: resolution() })
    expect(wall.wrapper.find('[data-testid="month-title"]').text()).toBe('March 2026')

    await wall.setState({ month: '2026-03', preview: previewing() })

    expect(wall.wrapper.find('[data-testid="month-title"]').text()).toBe('December 2026')
  })

  it('goes back to the real days, month and palette when the server clears it', async () => {
    const wall = await openWall({ specialDays: resolution() })
    await wall.setState({ preview: previewing() })

    await wall.setState({ preview: null })

    expect(wall.wrapper.find('[data-testid="preview-badge"]').exists()).toBe(false)
    expect(wall.stage().attributes('data-preview')).toBeUndefined()
    expect(wall.stage().attributes('data-palette')).toBe('night')
    expect(wall.wrapper.find('[data-testid="month-title"]').text()).toBe('October 2026')
    expect(wall.wrapper.find('[data-testid="greeting"]').text()).toBe('Happy Halloween')
  })

  it('goes back by itself at its time, if the server is not there to say so', async () => {
    const wall = await openWall({ specialDays: resolution() })
    await wall.setState({ preview: { special_day: 'christmas', until: '2026-10-31T10:00:30.000Z' } })
    expect(wall.stage().attributes('data-palette')).toBe('frost')

    vi.setSystemTime(new Date('2026-10-31T10:00:31Z'))
    await wall.tick(1000)

    expect(wall.wrapper.find('[data-testid="preview-badge"]').exists()).toBe(false)
    expect(wall.stage().attributes('data-palette')).toBe('night')
  })

  it('asks again when the target changes, and shows nothing of the old target meanwhile', async () => {
    const wall = await openWall({ specialDays: resolution() })
    await wall.setState({ preview: previewing() })
    previewAnswer = query => query.special_day === 'diwali' ? resolution({ today: '2026-11-08', takeover: { ...halloween, id: 'diwali', date: '2026-11-08', palette: 'sage', greeting: 'Happy Diwali' }, tiles: [] }) : christmas

    await wall.setState({ preview: { special_day: 'diwali', until: '2026-10-31T10:01:00.000Z' } })

    expect(requests.filter(request => request.url === '/api/special-days/preview').map(request => request.query)).toEqual([{ special_day: 'christmas' }, { special_day: 'diwali' }])
    expect(wall.wrapper.find('[data-testid="greeting"]').text()).toBe('Happy Diwali')
    expect(wall.stage().attributes('data-palette')).toBe('sage')
    expect(wall.wrapper.find('[data-testid="month-title"]').text()).toBe('November 2026')
  })

  it('does not ask again for the same target started again', async () => {
    const wall = await openWall()
    await wall.setState({ preview: previewing() })

    await wall.setState({ preview: { special_day: 'christmas', until: '2026-10-31T10:02:00.000Z' } })

    expect(requests.filter(request => request.url === '/api/special-days/preview')).toHaveLength(1)
  })

  it('asks again when the server says special days changed, and shows the new answer', async () => {
    const wall = await openWall({ specialDays: resolution() })
    await wall.setState({ preview: previewing() })
    previewAnswer = () => ({ ...christmas, takeover: { ...christmas.takeover!, greeting: 'Happy Christmas, all' } })

    await wall.setSpecialDays(resolution({ tiles: [] }))

    expect(requests.filter(request => request.url === '/api/special-days/preview')).toHaveLength(2)
    expect(wall.wrapper.find('[data-testid="greeting"]').text()).toBe('Happy Christmas, all')
  })

  it('does not ask on a special days update when nothing is previewing', async () => {
    const wall = await openWall({ specialDays: resolution() })

    await wall.setSpecialDays(resolution())

    expect(requests.some(request => request.url === '/api/special-days/preview')).toBe(false)
  })

  it('keeps the real days out of the preview when the answer fails, but still says it is a preview', async () => {
    previewAnswer = () => null
    const wall = await openWall({ specialDays: resolution() })

    await wall.setState({ preview: previewing() })

    expect(wall.wrapper.find('[data-testid="preview-badge"]').exists()).toBe(true)
    expect(wall.stage().attributes('data-palette')).toBeUndefined()
    expect(wall.wrapper.find('[data-testid="greeting"]').exists()).toBe(false)
    expect(wall.wrapper.find('[data-special]').exists()).toBe(false)
    expect(wall.wrapper.find('[data-testid="month-title"]').text()).toBe('October 2026')
  })

  it('shows a preview of a day with no takeover as tiles only, in the display\'s theme', async () => {
    previewAnswer = () => ({ ...christmas, takeover: null })
    const wall = await openWall({ specialDays: resolution() })

    await wall.setState({ preview: previewing() })

    expect(wall.stage().attributes('data-palette')).toBeUndefined()
    expect(wall.wrapper.find('[data-testid="greeting"]').exists()).toBe(false)
    expect(wall.wrapper.find('[data-special="christmas"]').exists()).toBe(true)
    expect(wall.wrapper.find('[data-testid="preview-badge"]').exists()).toBe(true)
  })

  it('does not take over the photo frame, but the badge shows', async () => {
    const wall = await openWall({ state: state({ view: 'photo' }) })

    await wall.setState({ view: 'photo', preview: previewing() })

    expect(wall.stage().attributes('data-palette')).toBeUndefined()
    expect(wall.wrapper.find('[data-testid="preview-badge"]').exists()).toBe(true)
  })

  it('keeps the badge below an overlay in the stacking order', async () => {
    const wall = await openWall()
    await wall.setState({ preview: previewing(), overlay: { text: 'Bins out tonight', icon: null, until: null } })

    const badge = wall.positionInStage(wall.wrapper.find('[data-testid="preview-badge"]').element)
    const overlay = wall.positionInStage(wall.wrapper.find('[data-testid="overlay-banner"]').element)
    const dimmer = wall.positionInStage(wall.wrapper.find('[data-testid="dimmer"]').element)
    expect(badge).toBeLessThan(overlay)
    expect(overlay).toBeLessThan(dimmer)
  })
})

/** A timed event, for the night view's line. */
const swimming: CalendarEvent = {
  id: 1, calendar_id: 'family', title: 'Swimming', display_title: 'Swimming', icon: null, location: null,
  start: '2026-11-01T08:30:00Z', end: '2026-11-01T09:30:00Z', all_day: false, start_date: null, end_date: null, people: [],
}

describe('the screen being off', () => {
  const dimmerStyle = (wall: Awaited<ReturnType<typeof openWall>>) => wall.stage().find('[data-testid="dimmer"]').attributes('style')

  // This is the Pi agent's `black` screen back end, so it has to stay whatever the brightness is.
  it.each([100, 40, 0])('covers the whole stage in black at brightness %i, and lifts when the screen comes back on', async (brightness) => {
    const wall = await openWall({ state: state({ screen: 'off', brightness }) })

    expect(dimmerStyle(wall)).toContain('opacity: 1')

    await wall.setState({ screen: 'on', brightness })
    expect(dimmerStyle(wall)).toContain(`opacity: ${(100 - brightness) / 100}`)
  })

  it('is black over the photo frame too', async () => {
    const wall = await openWall({ state: state({ screen: 'off', view: 'photo' }) })

    expect(dimmerStyle(wall)).toContain('opacity: 1')
  })
})

describe('burn-in shifting', () => {
  const shift = (wall: Awaited<ReturnType<typeof openWall>>) => wall.wrapper.find('[data-testid="shift"]')

  it('moves the view, the badges and the banner together by the orbit, and leaves the dimmer where it is', async () => {
    const wall = await openWall({ state: state({ overlay: { text: 'Bins out tonight', icon: null, until: null } }) })
    const { x, y } = burnInOffset(NOW)
    expect({ x, y }).not.toEqual({ x: 0, y: 0 })

    expect(shift(wall).attributes('style')).toContain(`transform: translate(${x}px, ${y}px)`)
    expect(shift(wall).find('[data-testid="month-view"]').exists()).toBe(true)
    expect(shift(wall).find('[data-testid="overlay-banner"]').exists()).toBe(true)
    expect(shift(wall).find('[data-testid="dimmer"]').exists()).toBe(false)
    expect(wall.stage().find('[data-testid="dimmer"]').exists()).toBe(true)
  })

  it('moves on to the next place after three minutes', async () => {
    const wall = await openWall()
    const before = shift(wall).attributes('style')

    await wall.tick(3 * 60_000)

    const { x, y } = burnInOffset(new Date(NOW.getTime() + 3 * 60_000))
    expect(shift(wall).attributes('style')).toContain(`translate(${x}px, ${y}px)`)
    expect(shift(wall).attributes('style')).not.toBe(before)
  })

  it('stays still when the display turns burn_in off', async () => {
    settingsExtra = { burn_in: false }
    const wall = await openWall({ state: state({ view: 'photo' }) })

    expect(shift(wall).attributes('style')).toContain('transform: none')
    await wall.tick(15 * 60_000)
    expect(shift(wall).attributes('style')).toContain('transform: none')
    expect(wall.wrapper.find('[data-testid="photo-pill"]').attributes('data-corner')).toBe('top-left')
  })

  it('shifts a display whose cached settings predate the switch', async () => {
    localStorage.setItem('wallcal:display:hallway', JSON.stringify({
      settings: { id: 'hallway', name: 'Hallway', theme: 'light', highlight_font: 'caprasimo', style: 'soft', styles: { month: 'soft', week: 'soft', week_parts: 'soft', agenda: 'soft', days: 'soft', today: 'soft', stars: 'soft' }, week_start: 'monday', timezone: 'Europe/London' },
      state: state(),
      events: [],
      saved_at: NOW.toISOString(),
    }))
    const wrapper = await mountSuspended(DisplayPage, { route: '/display?id=hallway' })
    mounted.push(wrapper)

    expect(wrapper.find('[data-testid="shift"]').attributes('style')).toContain('translate(')
  })

  it('walks the photo frame\'s pill round the corners, a quarter of an hour at a time', async () => {
    const wall = await openWall({ state: state({ view: 'photo' }) })
    const corner = () => wall.wrapper.find('[data-testid="photo-pill"]').attributes('data-corner')
    expect(corner()).toBe(pillCorner(NOW, { overlay: false }))

    await wall.tick(15 * 60_000)

    expect(corner()).toBe(pillCorner(new Date(NOW.getTime() + 15 * 60_000), { overlay: false }))
    expect(corner()).not.toBe(pillCorner(NOW, { overlay: false }))
  })

  it('takes the pill out of a bottom corner while a banner shows, and gives the offline badge the other side when the pill has top right', async () => {
    const wall = await openWall({ state: state({ view: 'photo' }) })
    const corner = () => wall.wrapper.find('[data-testid="photo-pill"]').attributes('data-corner')
    const side = () => wall.wrapper.findComponent({ name: 'OfflineBadge' }).props('side')
    expect(side()).toBe('right')

    // Quarter of an hour on, the pill is top right.
    await wall.tick(15 * 60_000)
    expect(corner()).toBe('top-right')
    expect(side()).toBe('left')

    // Half an hour on it would be bottom right, where the banner is, so it stays up.
    await wall.tick(15 * 60_000)
    expect(corner()).toBe('bottom-right')
    expect(side()).toBe('right')
    await wall.setState({ view: 'photo', overlay: { text: 'Bins out tonight', icon: null, until: null } })
    expect(corner()).toBe('top-right')
    expect(side()).toBe('left')
  })

  it('gives the offline badge the other side for the week and photo view only where its photo pane has the stage\'s top right', async () => {
    const wall = await openWall({ state: state({ view: 'week_photo' }) })
    const side = () => wall.wrapper.findComponent({ name: 'OfflineBadge' }).props('side')
    expect(wall.wrapper.findAll('[data-testid^="layout-pane-"]').map(pane => pane.attributes('data-testid'))).toEqual(['layout-pane-photo', 'layout-pane-week'])

    // Landscape: the photo is on the left, so top right belongs to the week.
    await wall.jump(15 * 60_000)
    expect(wall.wrapper.find('[data-testid="photo-pill"]').attributes('data-corner')).toBe('top-right')
    expect(side()).toBe('right')
  })

  it('does not move the offline badge for a view that has no pill', async () => {
    const wall = await openWall()
    await wall.jump(15 * 60_000)

    expect(wall.wrapper.findComponent({ name: 'OfflineBadge' }).props('side')).toBe('right')
  })
})

describe('ambient motion', () => {
  const PHOTO = { id: 'local:a.jpg', url: `/photos/${'a'.padEnd(64, '0')}.webp`, width: 1280, height: 720, orientation: 'landscape', taken_at: null, provider: 'local' }

  /** Opens the photo frame with a photo to show, and answers what its first layer's drift is: whether it has one, and whether it is paused. */
  async function frame(extra: Record<string, unknown>, changes: Partial<DisplayState> = {}) {
    fetchMock.mockImplementation((url: string, options?: { query?: Record<string, string> }) => url === '/api/photos/next' ? { photo: PHOTO, interval_seconds: 60 } : server(url, options))
    settingsExtra = extra
    const wall = await openWall({ state: state({ view: 'photo', ...changes }) })
    await flushPromises()
    const layer = () => wall.wrapper.find('[data-testid="photo-layer-0"]')
    return {
      wall,
      drifting: () => layer().classes().some(name => name.startsWith('drift-')),
      paused: () => layer().attributes('style')?.includes('animation-play-state: paused') ?? false,
    }
  }

  it('drifts the photo only when the display says subtle', async () => {
    expect((await frame({ motion: 'subtle' })).drifting()).toBe(true)
    expect((await frame({ motion: 'off' })).drifting()).toBe(false)
    expect((await frame({ motion: undefined })).drifting()).toBe(false)
  })

  it('pauses it where it is when the wall is dimmed for the night, and carries on when it is brighter', async () => {
    const { wall, drifting, paused } = await frame({ motion: 'subtle' })
    expect(paused()).toBe(false)

    await wall.setState({ view: 'photo', brightness: 30 })
    expect(drifting()).toBe(true)
    expect(paused()).toBe(true)

    await wall.setState({ view: 'photo', brightness: 80 })
    expect(paused()).toBe(false)
  })

  it('pauses it with the screen off', async () => {
    const { wall, paused } = await frame({ motion: 'subtle' })

    await wall.setState({ view: 'photo', screen: 'off' })

    expect(paused()).toBe(true)
  })

  it('does not drift a photo that arrives while the wall is dimmed until it is brighter', async () => {
    const { wall, drifting, paused } = await frame({ motion: 'subtle' }, { brightness: 20 })
    expect(drifting()).toBe(false)

    await wall.setState({ view: 'photo', brightness: 100 })

    expect(drifting()).toBe(true)
    expect(paused()).toBe(false)
  })
})

describe('videos and animations', () => {
  const VIDEO = `/photos/${'v'.repeat(64)}.mp4`
  const CLIP = { id: 'local:v.mp4', url: `/photos/${'v'.padEnd(64, '0')}.webp`, width: 1280, height: 720, orientation: 'landscape', taken_at: null, provider: 'local', kind: 'video', video_url: VIDEO, duration_ms: 5000, loop: false }

  it('lets the clip play only while the screen is on and not dimmed to nothing', async () => {
    const created: HTMLVideoElement[] = []
    const create = document.createElement.bind(document) as (tag: string, options?: ElementCreationOptions) => HTMLElement
    vi.spyOn(document, 'createElement').mockImplementation(((tag: string, options?: ElementCreationOptions) => {
      const element = create(tag, options)
      if (tag === 'video') created.push(element as HTMLVideoElement)
      return element
    }) as typeof document.createElement)
    vi.spyOn(HTMLMediaElement.prototype, 'play').mockImplementation(() => Promise.resolve())
    vi.spyOn(HTMLMediaElement.prototype, 'pause').mockImplementation(() => {})
    vi.spyOn(HTMLMediaElement.prototype, 'load').mockImplementation(() => {})
    fetchMock.mockImplementation((url: string, options?: { query?: Record<string, string> }) => url === '/api/photos/next' ? { photo: CLIP, interval_seconds: 60 } : server(url, options))
    const wall = await openWall({ state: state({ view: 'photo' }) })
    await flushPromises()
    created[0]!.dispatchEvent(new Event('canplaythrough'))
    await flushPromises()
    const playing = () => created[0]!.hasAttribute('src')

    expect(playing()).toBe(true)

    await wall.setState({ view: 'photo', screen: 'off' })
    expect(playing()).toBe(false)

    await wall.setState({ view: 'photo', screen: 'on' })
    expect(playing()).toBe(true)

    await wall.setState({ view: 'photo', brightness: 0 })
    expect(playing()).toBe(false)

    // Dimmed for the night, but not out: it plays.
    await wall.setState({ view: 'photo', brightness: 20 })
    expect(playing()).toBe(true)
  })
})

describe('settings changed on the settings page', () => {
  const update = (changes: Record<string, unknown>) => ({
    type: 'settings.updated',
    display_id: 'hallway',
    settings: { id: 'hallway', name: 'Hallway', theme: 'light', highlight_font: 'caprasimo', style: 'soft', styles: { month: 'soft', week: 'soft', week_parts: 'soft', agenda: 'soft', days: 'soft', today: 'soft', stars: 'soft' }, week_start: 'monday', timezone: 'Europe/London', burn_in: true, motion: 'off', takeover_art: 'behind', orientation: 'auto', night_text: 'none', week_hours: { from: 7, to: 21 }, day_parts: { afternoon: 12, evening: 17 }, weather_on_dates: { month: true, week: true, week_parts: true, agenda: true }, weather_animations: {}, wind_above: null, wind_unit: null, show_locations: true, photo_sources: [], cameras: [], share: { enabled: true, hold_minutes: 5 }, ...changes },
  })

  it('re-themes the wall at once', async () => {
    const wall = await openWall()
    expect(wall.stage().attributes('data-theme')).toBe('light')
    const socket = FakeSocket.all.at(-1)!

    socket.push(update({ theme: 'dark' }))
    await flushPromises()

    expect(wall.stage().attributes('data-theme')).toBe('dark')
  })

  it('shows the night text it is now asked for', async () => {
    eventsAnswer = [swimming]
    const wall = await openWall({ state: state({ view: 'night' }) })
    expect(wall.wrapper.find('[data-testid="night-text"]').exists()).toBe(false)

    FakeSocket.all.at(-1)!.push(update({ night_text: 'first_event' }))
    await flushPromises()

    expect(wall.wrapper.find('[data-testid="night-text"]').text()).toBe('Tomorrow 08:30 \u00B7 Swimming')
  })

  it('gives the views the display\'s event locations switch, on at first and off when turned off', async () => {
    const wall = await openWall({ state: state({ view: 'agenda' }) })
    expect(wall.wrapper.findComponent(AgendaView).props('showLocations')).toBe(true)

    FakeSocket.all.at(-1)!.push(update({ show_locations: false }))
    await flushPromises()

    expect(wall.wrapper.findComponent(AgendaView).props('showLocations')).toBe(false)
    expect(JSON.parse(localStorage.getItem('wallcal:display:hallway')!).settings.show_locations).toBe(false)
  })

  it('counts cached settings from before the switch as locations on', async () => {
    localStorage.setItem('wallcal:display:hallway', JSON.stringify({
      settings: { id: 'hallway', name: 'Hallway', theme: 'light', highlight_font: 'caprasimo', style: 'soft', styles: { month: 'soft', week: 'soft', week_parts: 'soft', agenda: 'soft', days: 'soft', today: 'soft', stars: 'soft' }, week_start: 'monday', timezone: 'Europe/London' },
      state: state({ view: 'agenda' }),
      events: [],
      saved_at: NOW.toISOString(),
    }))
    fetchMock.mockRejectedValue(new Error('offline'))
    const wrapper = await mountSuspended(DisplayPage, { route: '/display?id=hallway' })
    mounted.push(wrapper)

    expect(wrapper.findComponent(AgendaView).props('showLocations')).toBe(true)
  })

  it('ignores a bad one, and keeps the cache in step with a good one', async () => {
    const wall = await openWall()
    const socket = FakeSocket.all.at(-1)!

    socket.push(update({ theme: 'purple' }))
    await flushPromises()
    expect(wall.stage().attributes('data-theme')).toBe('light')

    socket.push(update({ theme: 'dark' }))
    await flushPromises()
    expect(JSON.parse(localStorage.getItem('wallcal:display:hallway')!).settings.theme).toBe('dark')
  })
})

describe('the night view', () => {
  it('is the night view, not a placeholder, and shows the clock', async () => {
    const wall = await openWall({ state: state({ view: 'night' }) })

    expect(wall.wrapper.find('[data-testid="night-view"]').exists()).toBe(true)
    expect(wall.wrapper.find('[data-testid="night-clock"]').text()).toBe('10:00')
    expect(wall.wrapper.find('[data-testid="night-text"]').exists()).toBe(false)
  })

  it('shows the first event of the next 24 hours when the display asks for it', async () => {
    settingsExtra = { night_text: 'first_event' }
    eventsAnswer = [swimming]
    const wall = await openWall({ state: state({ view: 'night' }) })

    expect(wall.wrapper.find('[data-testid="night-text"]').text()).toBe('Tomorrow 08:30 \u00B7 Swimming')
  })

  it('shows the next alarm the server sends, and drops it when it goes', async () => {
    settingsExtra = { night_text: 'next_alarm' }
    const wall = await openWall({ state: state({ view: 'night' }) })
    expect(wall.wrapper.find('[data-testid="night-text"]').exists()).toBe(false)

    await wall.setAlarm('2026-11-01T06:45:00.000Z')
    expect(wall.wrapper.find('[data-testid="night-text"]').text()).toBe('Tomorrow 06:45')

    await wall.setAlarm(null)
    expect(wall.wrapper.find('[data-testid="night-text"]').exists()).toBe(false)
  })

  it('keeps the alarm in the cache for the next load', async () => {
    const wall = await openWall({ state: state({ view: 'night' }) })

    await wall.setAlarm('2026-11-01T06:45:00.000Z')

    expect(JSON.parse(localStorage.getItem('wallcal:display:hallway')!).alarm).toBe('2026-11-01T06:45:00.000Z')
  })

  it('is not taken over by a special day', async () => {
    const wall = await openWall({ state: state({ view: 'night' }), specialDays: resolution() })

    expect(wall.stage().attributes('data-palette')).toBeUndefined()
    expect(wall.wrapper.find('[data-testid="takeover-full"]').exists()).toBe(false)
  })
})

describe('preloading tomorrow\'s art', () => {
  const tomorrow = resolution({ tomorrow_art: ['bonfire.webp', 'sparkler.png'] })

  it('does nothing in the daytime', async () => {
    await openWall({ specialDays: tomorrow })

    expect(FakeImage.all).toEqual([])
  })

  it('loads and decodes each file once from 18:00 wall time', async () => {
    vi.setSystemTime(new Date('2026-10-31T17:59:00Z'))
    const wall = await openWall({ specialDays: tomorrow })
    expect(FakeImage.all).toEqual([])

    vi.setSystemTime(new Date('2026-10-31T18:00:01Z'))
    await wall.tick(1000)
    expect(FakeImage.all.map(image => [image.src, image.decoded])).toEqual([['/special-days/bonfire.webp', 1], ['/special-days/sparkler.png', 1]])

    // Not again, even when the server sends the same list again or the clock ticks on.
    await wall.setSpecialDays(tomorrow)
    await wall.tick(60_000)
    expect(FakeImage.all).toHaveLength(2)
  })

  it('loads one that is added later in the evening', async () => {
    vi.setSystemTime(new Date('2026-10-31T19:00:00Z'))
    const wall = await openWall({ specialDays: tomorrow })

    await wall.setSpecialDays({ ...tomorrow, tomorrow_art: [...tomorrow.tomorrow_art, 'ghost.svg'] })

    expect(FakeImage.all.map(image => image.src)).toEqual(['/special-days/bonfire.webp', '/special-days/sparkler.png', '/special-days/ghost.svg'])
  })

  it('does not mind a file that will not decode', async () => {
    vi.setSystemTime(new Date('2026-10-31T19:00:00Z'))
    FakeImage.broken = true

    await expect(openWall({ specialDays: tomorrow })).resolves.toBeDefined()
    expect(FakeImage.all).toHaveLength(2)
  })

  it('does not preload during a preview, which has no tomorrow', async () => {
    vi.setSystemTime(new Date('2026-10-31T19:00:00Z'))
    const wall = await openWall({ specialDays: { ...tomorrow, tomorrow_art: [] } })
    await wall.setState({ preview: { special_day: 'christmas', until: '2026-10-31T19:05:00.000Z' } })
    await wall.setSpecialDays(tomorrow)

    expect(FakeImage.all).toEqual([])
  })
})

describe('orientation', () => {
  const stageSize = (wall: Awaited<ReturnType<typeof openWall>>) => {
    const style = wall.stage().attributes('style')!
    return [style.match(/width: (\d+)px/)![1], style.match(/height: (\d+)px/)![1]].map(Number)
  }
  const night = () => state({ view: 'night' })
  const nightStage = (wall: Awaited<ReturnType<typeof openWall>>) => wall.wrapper.findComponent(NightView).props('stage')

  it('is the 2560×1440 stage in a landscape window', async () => {
    resizeWindow(1920, 1080)
    const wall = await openWall({ state: night() })

    expect(stageSize(wall)).toEqual([2560, 1440])
    expect(wall.stage().attributes('data-orientation')).toBe('landscape')
    expect(nightStage(wall)).toEqual({ width: 2560, height: 1440, orientation: 'landscape' })
  })

  it('is the 1440×2560 stage for the night view in a portrait window, scaled to fit', async () => {
    resizeWindow(720, 1280)
    const wall = await openWall({ state: night() })

    expect(stageSize(wall)).toEqual([1440, 2560])
    expect(wall.stage().attributes('data-orientation')).toBe('portrait')
    expect(wall.stage().attributes('style')).toContain('scale(0.5, 0.5)')
    expect(nightStage(wall)).toEqual({ width: 1440, height: 2560, orientation: 'portrait' })
  })

  /** Every view has a portrait layout now; this takes one away for a test, to check the letterbox a later view would get. */
  const withoutPortraitLayout = (view: View) => {
    const index = PORTRAIT_VIEWS.indexOf(view)
    ;(PORTRAIT_VIEWS as View[]).splice(index, 1)
    onTestFinished(() => { (PORTRAIT_VIEWS as View[]).splice(index, 0, view) })
  }

  it('is the 1440×2560 stage for the week in a portrait window', async () => {
    resizeWindow(720, 1280)
    const wall = await openWall({ state: state({ view: 'week' }) })

    expect(stageSize(wall)).toEqual([1440, 2560])
    expect(wall.stage().attributes('data-orientation')).toBe('portrait')
  })

  it('is the 1440×2560 stage for the week and photo view in a portrait window, with the photo on top', async () => {
    resizeWindow(720, 1280)
    const wall = await openWall({ state: state({ view: 'week_photo' }) })

    expect(wall.stage().attributes('data-orientation')).toBe('portrait')
    expect(wall.wrapper.findAll('[data-testid^="layout-pane-"]').map(pane => pane.attributes('data-testid'))).toEqual(['layout-pane-photo', 'layout-pane-week'])
    const side = () => wall.wrapper.findComponent({ name: 'OfflineBadge' }).props('side')
    expect(side()).toBe('right')

    // The photo pane has the stage's top right here, so the badge gives way.
    await wall.jump(15 * 60_000)
    expect(wall.wrapper.find('[data-testid="photo-pill"]').attributes('data-corner')).toBe('top-right')
    expect(side()).toBe('left')
  })

  it('letterboxes a view with no portrait layout on the landscape stage, in a portrait window', async () => {
    withoutPortraitLayout('week')
    resizeWindow(720, 1280)
    const wall = await openWall({ state: state({ view: 'week' }) })

    expect(stageSize(wall)).toEqual([2560, 1440])
    expect(wall.stage().attributes('data-orientation')).toBe('landscape')
    expect(wall.stage().attributes('style')).toContain(`scale(${720 / 2560}, ${720 / 2560})`)
  })

  it('follows the view from the portrait stage to the landscape one and back', async () => {
    withoutPortraitLayout('week')
    resizeWindow(720, 1280)
    const wall = await openWall({ state: night() })
    expect(stageSize(wall)).toEqual([1440, 2560])

    await wall.setState({ view: 'week' })
    expect(stageSize(wall)).toEqual([2560, 1440])
    await wall.setState({ view: 'night' })
    expect(stageSize(wall)).toEqual([1440, 2560])
  })

  it('follows the window as it is resized', async () => {
    resizeWindow(1920, 1080)
    const wall = await openWall({ state: night() })
    expect(stageSize(wall)).toEqual([2560, 1440])

    resizeWindow(1080, 1920)
    await flushPromises()
    expect(stageSize(wall)).toEqual([1440, 2560])
  })

  it('takes ?orientation=landscape over a portrait window', async () => {
    resizeWindow(720, 1280)
    const wall = await openWall({ state: night(), query: '&orientation=landscape' })

    expect(stageSize(wall)).toEqual([2560, 1440])
  })

  it('takes ?orientation=portrait over a landscape window, for a view with a portrait layout', async () => {
    resizeWindow(1920, 1080)
    const wall = await openWall({ state: night(), query: '&orientation=portrait' })

    expect(stageSize(wall)).toEqual([1440, 2560])
    expect(wall.stage().attributes('style')).toContain(`translate(656px, 0px) scale(${608 / 1440}, ${1080 / 2560})`)
  })

  it('turns the portrait stage onto an unrotated landscape window with ?rotate=90, filling it', async () => {
    resizeWindow(2560, 1440)
    const wall = await openWall({ state: night(), query: '&rotate=90' })

    expect(stageSize(wall)).toEqual([1440, 2560])
    expect(wall.stage().attributes('style')).toContain('translate(1280px, 720px) rotate(90deg) translate(-720px, -1280px) translate(0px, 0px) scale(1, 1)')
  })

  it('takes the display\'s setting, and a change to it at once', async () => {
    resizeWindow(1920, 1080)
    settingsExtra = { orientation: 'portrait' }
    const wall = await openWall({ state: night() })
    expect(stageSize(wall)).toEqual([1440, 2560])

    FakeSocket.all.at(-1)!.push({ type: 'settings.updated', display_id: 'hallway', settings: { id: 'hallway', name: 'Hallway', theme: 'light', highlight_font: 'caprasimo', style: 'soft', styles: { month: 'soft', week: 'soft', week_parts: 'soft', agenda: 'soft', days: 'soft', today: 'soft', stars: 'soft' }, week_start: 'monday', timezone: 'Europe/London', burn_in: true, motion: 'off', takeover_art: 'behind', orientation: 'landscape', night_text: 'none', week_hours: { from: 7, to: 21 }, day_parts: { afternoon: 12, evening: 17 }, weather_on_dates: { month: true, week: true, week_parts: true, agenda: true }, weather_animations: {}, wind_above: null, wind_unit: null, show_locations: true, photo_sources: [], cameras: [], share: { enabled: true, hold_minutes: 5 } } })
    await flushPromises()
    expect(stageSize(wall)).toEqual([2560, 1440])
  })

  it('lets the query win over the display\'s setting', async () => {
    resizeWindow(1920, 1080)
    settingsExtra = { orientation: 'portrait' }
    const wall = await openWall({ state: night(), query: '&orientation=landscape' })

    expect(stageSize(wall)).toEqual([2560, 1440])
  })

  it('ignores a query that is not an orientation', async () => {
    resizeWindow(720, 1280)
    const wall = await openWall({ state: night(), query: '&orientation=sideways' })

    expect(stageSize(wall)).toEqual([1440, 2560])
  })

  it('treats settings with no orientation (cached before PR 5.10) as auto', async () => {
    resizeWindow(720, 1280)
    settingsExtra = { orientation: undefined }
    const wall = await openWall({ state: night() })

    expect(stageSize(wall)).toEqual([1440, 2560])
    resizeWindow(1920, 1080)
    await flushPromises()
    expect(stageSize(wall)).toEqual([2560, 1440])
  })

  it('treats cached settings with no orientation as auto before the server has answered', async () => {
    resizeWindow(720, 1280)
    localStorage.setItem('wallcal:display:hallway', JSON.stringify({
      settings: { id: 'hallway', name: 'Hallway', theme: 'light', highlight_font: 'caprasimo', style: 'soft', styles: { month: 'soft', week: 'soft', week_parts: 'soft', agenda: 'soft', days: 'soft', today: 'soft', stars: 'soft' }, week_start: 'monday', timezone: 'Europe/London' },
      state: state({ view: 'night' }),
      events: [],
      saved_at: NOW.toISOString(),
    }))
    fetchMock.mockRejectedValue(new Error('offline'))
    const wrapper = await mountSuspended(DisplayPage, { route: '/display?id=hallway' })
    mounted.push(wrapper)

    expect(wrapper.find('[data-testid="stage"]').attributes('data-orientation')).toBe('portrait')
  })

  it('draws the portrait art, not the landscape art, on the portrait stage', async () => {
    resizeWindow(720, 1280)
    const wall = await openWall({ state: state({ view: 'agenda' }), specialDays: resolution() })
    expect(wall.stage().attributes('data-orientation')).toBe('portrait')
    expect(wall.wrapper.find('[data-testid="takeover-full"]').attributes('src')).toBe('/special-days/wall-tall.webp')
    expect(wall.wrapper.find('[data-testid="takeover-extra"]').attributes('src')).toBe('/special-days/bat-tall.png')

    resizeWindow(1920, 1080)
    await wall.setState({ view: 'month' })
    expect(wall.wrapper.find('[data-testid="takeover-full"]').attributes('src')).toBe('/special-days/wall.webp')
    expect(wall.wrapper.find('[data-testid="takeover-extra"]').attributes('src')).toBe('/special-days/bat.png')
  })

  it('puts the art over the view on the portrait stage when takeover_art is over_in_portrait', async () => {
    resizeWindow(720, 1280)
    settingsExtra = { takeover_art: 'over_in_portrait' }
    const wall = await openWall({ state: state({ view: 'agenda' }), specialDays: resolution() })
    expect(wall.stage().attributes('data-orientation')).toBe('portrait')
    const full = wall.wrapper.find('[data-testid="takeover-full"]')
    expect(full.attributes('src')).toBe('/special-days/wall-tall.webp')
    expect(full.attributes('data-place')).toBe('over')
    expect(wall.positionInStage(full.element)).toBeGreaterThan(wall.positionInStage(wall.wrapper.find('[data-testid="agenda-view"]').element))
  })

  it('draws no art on the portrait stage for a takeover with only landscape art', async () => {
    resizeWindow(720, 1280)
    const landscapeOnly = { ...halloween, full_art_portrait: null, backdrop_art: null, backdrop_art_portrait: null, extra_art_portrait: null }
    const wall = await openWall({ state: state({ view: 'agenda' }), specialDays: resolution({ takeover: landscapeOnly }) })
    expect(wall.stage().attributes('data-orientation')).toBe('portrait')
    expect(wall.stage().findAll('img.takeover-art')).toHaveLength(0)
    expect(wall.stage().attributes('data-palette')).toBe('night')
  })
})

describe('styles', () => {
  const soft = { month: 'soft', week: 'soft', week_parts: 'soft', agenda: 'soft', days: 'soft', today: 'soft', stars: 'soft' }
  const styleOfView = (wall: Awaited<ReturnType<typeof openWall>>, testid: string) => wall.wrapper.find(`[data-testid="${testid}"]`).attributes('data-style')

  it('draws the month in Soft when the display says so', async () => {
    const wall = await openWall()

    expect(styleOfView(wall, 'month-view')).toBe('soft')
  })

  it('draws the Classic month when the display\'s styles.month is classic, and the Soft agenda beside it', async () => {
    settingsExtra = { style: 'classic', styles: { ...soft, month: 'classic' } }
    const wall = await openWall()

    expect(styleOfView(wall, 'month-view')).toBe('classic')
    expect(wall.wrapper.findComponent(MonthClassicView).exists()).toBe(true)

    await wall.setState({ view: 'agenda' })

    expect(styleOfView(wall, 'agenda-view')).toBe('soft')
  })

  it('draws the Classic agenda and week when their styles are classic', async () => {
    settingsExtra = { styles: { ...soft, agenda: 'classic', week: 'classic' } }
    const wall = await openWall({ state: state({ view: 'agenda' }) })

    expect(styleOfView(wall, 'agenda-view')).toBe('classic')
    expect(wall.wrapper.findComponent(AgendaClassicView).exists()).toBe(true)

    await wall.setState({ view: 'week' })

    expect(styleOfView(wall, 'week-view')).toBe('classic')
  })

  it('treats settings cached before styles existed as all Soft', async () => {
    settingsExtra = { style: undefined, styles: undefined }
    const wall = await openWall({ state: state({ view: 'week' }) })

    expect(styleOfView(wall, 'week-view')).toBe('soft')

    await wall.setState({ view: 'month' })

    expect(styleOfView(wall, 'month-view')).toBe('soft')
  })

  it('changes the month at once when the settings page changes the style', async () => {
    const wall = await openWall()
    expect(styleOfView(wall, 'month-view')).toBe('soft')

    FakeSocket.all.at(-1)!.push({ type: 'settings.updated', display_id: 'hallway', settings: { id: 'hallway', name: 'Hallway', theme: 'light', highlight_font: 'caprasimo', style: 'classic', styles: { ...soft, month: 'classic' }, week_start: 'monday', timezone: 'Europe/London', burn_in: true, motion: 'off', takeover_art: 'behind', orientation: 'auto', night_text: 'none', week_hours: { from: 7, to: 21 }, day_parts: { afternoon: 12, evening: 17 }, weather_on_dates: { month: true, week: true, week_parts: true, agenda: true }, weather_animations: {}, wind_above: null, wind_unit: null, show_locations: true, photo_sources: [], cameras: [], share: { enabled: true, hold_minutes: 5 } } })
    await flushPromises()

    expect(styleOfView(wall, 'month-view')).toBe('classic')
  })
})

describe('kitchen timers', () => {
  const pasta = { id: 'timer.pasta', label: 'Pasta', status: 'running', ends_at: '2026-10-31T10:05:00.000Z', remaining_seconds: null, duration_seconds: 600 }
  const timersUpdated = (timers: unknown[], display = 'hallway') => ({ type: 'timers.updated', display_id: display, timers })

  it('shows nothing until a timer is pushed, then the card, and takes it away again', async () => {
    const wall = await openWall()
    const send = (message: unknown) => { FakeSocket.all.at(-1)!.push(message); return flushPromises() }
    expect(wall.wrapper.find('[data-testid="timer-stack"]').exists()).toBe(false)

    await send(timersUpdated([pasta]))
    expect(wall.wrapper.find('[data-testid="timer-time"]').text()).toBe('5:00')
    expect(wall.wrapper.find('[data-testid="timer-label"]').text()).toBe('Pasta')

    await send(timersUpdated([]))
    await flushPromises()
    expect(wall.wrapper.find('[data-testid="timer-card"]').exists()).toBe(false)
  })

  it('ignores another display\'s timers', async () => {
    const wall = await openWall()
    FakeSocket.all.at(-1)!.push(timersUpdated([pasta], 'kitchen'))
    await flushPromises()

    expect(wall.wrapper.find('[data-testid="timer-stack"]').exists()).toBe(false)
  })

  it('is under the camera and over the banner, in the stage', async () => {
    const wall = await openWall({ state: state({ overlay: { text: 'Dinner', icon: null, until: '2026-10-31T11:00:00.000Z' } }) })
    FakeSocket.all.at(-1)!.push(timersUpdated([pasta]))
    await flushPromises()

    const banner = wall.wrapper.find('[data-testid="overlay-banner"]').element
    const stack = wall.wrapper.find('[data-testid="timer-stack"]').element
    expect(wall.positionInStage(stack)).toBeGreaterThan(wall.positionInStage(banner))
  })

  it('goes quiet on the night view', async () => {
    const wall = await openWall({ state: state({ view: 'night' }) })
    FakeSocket.all.at(-1)!.push(timersUpdated([pasta]))
    await flushPromises()

    expect(wall.wrapper.find('[data-testid="timer-stack"]').classes()).toContain('quiet')
  })
})
