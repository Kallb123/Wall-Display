import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises } from '@vue/test-utils'
import { mockNuxtImport, mountSuspended } from '@nuxt/test-utils/runtime'
import PhotoView from '~/components/views/PhotoView.vue'
import { NO_SPECIAL_DAYS } from '~/utils/views'
import type { ViewProps } from '~/utils/views'
import { DEFAULT_PANE_OPTIONS } from '../../shared/layouts'
import type { ResolvedPaneOptions } from '../../shared/layouts'
import type { PhotoInfo } from '../../shared/photos'
import type { CalendarEvent } from '../../shared/types/events'
import type { WeatherHour, WeatherSnapshot } from '../../shared/weather'

// The photo frame view with the server pretended: `$fetch` answers
// /api/photos/next from a queue the test controls, and `Image` is a stand-in
// whose decode() the test can hold back. The looks are in test/visual/photo.spec.ts.

const { fetchMock } = vi.hoisted(() => ({ fetchMock: vi.fn() }))
mockNuxtImport('$fetch', () => fetchMock)

class FakeImage {
  static all: FakeImage[] = []
  /** Called with each image as decode() starts, to hold it back or fail it. */
  static onDecode: (image: FakeImage) => Promise<void> = () => Promise.resolve()
  src = ''
  constructor() {
    FakeImage.all.push(this)
  }

  decode() {
    return FakeImage.onDecode(this)
  }
}

const NOW = new Date('2026-10-28T09:41:00Z')

const photo = (name: string, changes: Partial<PhotoInfo> = {}): PhotoInfo => ({
  id: `local:${name}.jpg`, url: `/photos/${name.padEnd(64, '0')}.webp`, width: 1280, height: 720, orientation: 'landscape', taken_at: null, provider: 'local', ...changes,
})
const A = photo('a')
const B = photo('b')
const C = photo('c')

const weather: WeatherSnapshot = {
  current: { condition: 'rainy', temperature: 12.4 },
  daily: [{ date: '2026-10-28', condition: 'rainy', high: 14, low: 8 }],
  hourly: [],
  temperature_unit: '°C',
  updated_at: NOW.toISOString(),
}

/** An hour of the hourly forecast, on 28 October (Europe/London is on GMT then, so local and UTC hours are the same). */
const hour = (at: string, changes: Partial<WeatherHour> = {}): WeatherHour => ({
  time: `2026-10-28T${at}:00:00.000Z`, condition: 'cloudy', temperature: 11, precipitation: 0, precipitation_probability: 10, ...changes,
})
const withHours = (hourly: WeatherHour[]): WeatherSnapshot => ({ ...weather, hourly })
const HOURS: WeatherHour[] = [
  hour('10', { condition: 'rainy', temperature: 10.4, precipitation: 1.2, precipitation_probability: 60 }),
  hour('12', { condition: 'cloudy', temperature: 12.6, precipitation: 0, precipitation_probability: 0 }),
  hour('15', { condition: 'sunny', temperature: 14, precipitation: null, precipitation_probability: null }),
  hour('19', { condition: 'clear-night', temperature: 9, precipitation: 0.4, precipitation_probability: null }),
]

function event(changes: Partial<CalendarEvent> = {}): CalendarEvent {
  return {
    id: 1, calendar_id: 'family', title: 'Swimming', display_title: 'Swimming', icon: null, location: null,
    start: '2026-10-28T15:30:00Z', end: '2026-10-28T16:30:00Z', all_day: false, start_date: null, end_date: null,
    people: [{ id: 'theo', name: 'Theo', initial: 'T', colour: '#5F94C4' }], ...changes,
  }
}

const props = (overrides: Partial<ViewProps> = {}): ViewProps => ({
  view: 'photo', stage: { width: 2560, height: 1440, orientation: 'landscape' }, events: [], now: NOW, timezone: 'Europe/London', month: '2026-10', weekStart: 'monday', weekOf: '2026-10-28', weekHours: { from: 7, to: 21 }, dayParts: { afternoon: 12, evening: 17 }, weather: null, specialDays: NO_SPECIAL_DAYS,
  displayId: 'hallway', photoNext: 0, socketOpens: 0, ...overrides,
})

/** What /api/photos/next answers, one per request in order; a function answers for itself. */
let answers: (() => unknown | Promise<unknown>)[]
let requests: { url: string, query: unknown }[]

const mounted: { unmount: () => void }[] = []

async function open(overrides: Partial<ViewProps> = {}) {
  const wrapper = await mountSuspended(PhotoView, { props: props(overrides) })
  mounted.push(wrapper)
  await settle()
  const update = async (changes: Partial<ViewProps>) => {
    await wrapper.setProps(props({ ...overrides, ...changes }))
    await settle()
  }
  const layer = (index: 0 | 1) => wrapper.find(`[data-testid="photo-layer-${index}"]`)
  return {
    wrapper,
    update,
    layer,
    /** The layers' urls: what each is showing. */
    srcs: () => [layer(0).attributes('src') ?? null, layer(1).attributes('src') ?? null],
    top: () => [0, 1].filter(i => layer(i as 0 | 1).classes().includes('top')),
    empty: () => wrapper.find('[data-testid="photo-empty"]').exists(),
  }
}

async function settle() {
  await flushPromises()
  await vi.advanceTimersByTimeAsync(0)
  await flushPromises()
}

const fade = async () => {
  await vi.advanceTimersByTimeAsync(1500)
  await flushPromises()
}

beforeEach(() => {
  localStorage.clear()
  vi.useFakeTimers({ now: NOW })
  answers = []
  requests = []
  FakeImage.all = []
  FakeImage.onDecode = () => Promise.resolve()
  fetchMock.mockImplementation(async (url: string, options?: { query?: unknown }) => {
    requests.push({ url, query: options?.query })
    const answer = answers.shift()
    if (!answer) throw new Error('no answer queued')
    return answer()
  })
  vi.stubGlobal('Image', FakeImage)
})

afterEach(() => {
  for (const wrapper of mounted.splice(0)) wrapper.unmount()
  vi.useRealTimers()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

const gives = (photo: PhotoInfo | null) => () => ({ photo })

describe('fetching photos', () => {
  it('asks for the display\'s next photo when it opens, and shows it after it is decoded', async () => {
    answers = [gives(A)]
    const view = await open()

    expect(requests).toEqual([{ url: '/api/photos/next', query: { display: 'hallway', orientation: 'landscape', width: 2560, height: 1440 , media: 1 } }])
    expect(FakeImage.all.map(image => image.src)).toEqual([A.url])
    expect(view.srcs()).toEqual([A.url, null])
    expect(view.top()).toEqual([0])
    expect(view.empty()).toBe(false)
  })

  it('does not show a photo until its image has been decoded', async () => {
    let finish!: () => void
    FakeImage.onDecode = () => new Promise<void>((resolve) => { finish = resolve })
    answers = [gives(A)]
    const view = await open()

    expect(view.srcs()).toEqual([null, null])
    expect(view.empty()).toBe(true)

    finish()
    await settle()

    expect(view.srcs()).toEqual([A.url, null])
    expect(view.empty()).toBe(false)
  })

  it('asks for nothing without a display id', async () => {
    const view = await open({ displayId: null })

    expect(requests).toEqual([])
    expect(view.empty()).toBe(true)
  })

  it('does not ask for anything again by itself while a photo is showing', async () => {
    answers = [gives(A)]
    await open()

    await vi.advanceTimersByTimeAsync(10 * 60_000)

    expect(requests).toHaveLength(1)
  })

  it('asks for the next photo on every photo.next the socket hears', async () => {
    answers = [gives(A), gives(B), gives(C)]
    const view = await open()

    await view.update({ photoNext: 1 })
    expect(requests).toHaveLength(2)

    await view.update({ photoNext: 2 })
    expect(requests).toHaveLength(3)
  })

  it('leaves it be when the count has not risen', async () => {
    answers = [gives(A), gives(B)]
    const view = await open({ photoNext: 3 })

    await view.update({ photoNext: 3, now: new Date(NOW.getTime() + 1000) })

    expect(requests).toHaveLength(1)
  })
})

describe('the stage\'s orientation', () => {
  const portrait = { width: 1440, height: 2560, orientation: 'portrait' as const }

  it('says which shape of photo it wants', async () => {
    answers = [gives(A)]
    await open({ stage: portrait })

    expect(requests).toEqual([{ url: '/api/photos/next', query: { display: 'hallway', orientation: 'portrait', width: 1440, height: 2560, media: 1 } }])
  })

  it('asks again at once when the orientation changes, since the photo on show is the wrong shape', async () => {
    answers = [gives(A), gives(B)]
    const view = await open()

    await view.update({ stage: portrait })

    expect(requests.map(request => request.query)).toEqual([
      { display: 'hallway', orientation: 'landscape', width: 2560, height: 1440 , media: 1 },
      { display: 'hallway', orientation: 'portrait', width: 1440, height: 2560, media: 1 },
    ])
    expect(view.srcs()).toEqual([A.url, B.url])
    expect(view.top()).toEqual([1])
  })

  it('ignores the answer to a question asked for the other orientation', async () => {
    let finish!: () => void
    answers = [() => new Promise((resolve) => { finish = () => resolve({ photo: A }) }), gives(B)]
    const view = await open()

    await view.update({ stage: portrait })
    finish()
    await settle()

    expect(view.srcs()).toEqual([B.url, null])
  })
})

describe('the crossfade', () => {
  it('puts the next photo on the other layer, on top, with the old one solid beneath it', async () => {
    answers = [gives(A), gives(B)]
    const view = await open()

    await view.update({ photoNext: 1 })

    expect(view.srcs()).toEqual([A.url, B.url])
    expect(view.top()).toEqual([1])
    expect(view.layer(0).classes()).toContain('under')
    expect(view.layer(1).classes()).not.toContain('under')
  })

  it('lets go of the old photo once the fade is over', async () => {
    answers = [gives(A), gives(B)]
    const view = await open()
    await view.update({ photoNext: 1 })

    await fade()

    expect(view.srcs()).toEqual([null, B.url])
    expect(view.layer(0).classes()).not.toContain('under')
    expect(view.top()).toEqual([1])
  })

  it('goes back to the first layer for the one after, and so on', async () => {
    answers = [gives(A), gives(B), gives(C)]
    const view = await open()
    await view.update({ photoNext: 1 })
    await fade()

    await view.update({ photoNext: 2 })

    expect(view.srcs()).toEqual([C.url, B.url])
    expect(view.top()).toEqual([0])
    expect(view.layer(1).classes()).toContain('under')
  })

  it('waits for a fade to end before starting the next, so a quick run of skips each fades', async () => {
    answers = [gives(A), gives(B), gives(C)]
    const view = await open()
    await view.update({ photoNext: 1 })
    expect(view.srcs()).toEqual([A.url, B.url])

    // The answer comes mid-fade.
    await vi.advanceTimersByTimeAsync(500)
    await view.update({ photoNext: 2 })
    expect(view.srcs()).toEqual([A.url, B.url])
    expect(view.top()).toEqual([1])

    await fade()
    expect(view.srcs()).toEqual([C.url, B.url])
    expect(view.top()).toEqual([0])
  })

  it('does not fade to the photo it is already showing', async () => {
    answers = [gives(A), gives(A)]
    const view = await open()

    await view.update({ photoNext: 1 })

    expect(requests).toHaveLength(2)
    expect(view.srcs()).toEqual([A.url, null])
    expect(view.top()).toEqual([0])
  })
})

describe('the slow drift', () => {
  /** What a layer's drift is, read from its classes and style: undefined for a still layer. */
  const driftOf = (view: Awaited<ReturnType<typeof open>>, index: 0 | 1) => {
    const layer = view.layer(index)
    const name = layer.classes().find(name => name.startsWith('drift-'))
    const style = (layer.element as HTMLElement).style
    return name === undefined
      ? undefined
      : { name, from: style.getPropertyValue('--drift-from'), to: style.getPropertyValue('--drift-to'), seconds: style.getPropertyValue('--drift-seconds'), state: style.getPropertyValue('animation-play-state') }
  }

  it('has none at all while motion is left out: no class, no style', async () => {
    answers = [gives(A), gives(B)]
    const view = await open()
    await view.update({ photoNext: 1 })

    for (const index of [0, 1] as const) {
      expect(view.layer(index).classes().some(name => name.startsWith('drift'))).toBe(false)
      expect(view.layer(index).attributes('style')).toBeUndefined()
    }
  })

  it('gives a photo shown with motion on a drift, for the interval and the crossfade, running', async () => {
    fetchMock.mockImplementation(async () => ({ photo: A, interval_seconds: 60 }))
    const view = await open({ motion: true })

    expect(driftOf(view, 0)).toEqual({ name: 'drift-a', from: 'scale(1)', to: 'scale(1.04) translate(-1%, -1%)', seconds: '61.5s', state: '' })
    expect(driftOf(view, 1)).toBeUndefined()
  })

  it('falls back to a minute when the server gives no interval', async () => {
    answers = [gives(A)]
    const view = await open({ motion: true })

    expect(driftOf(view, 0)!.seconds).toBe('60s')
  })

  it('gives the next photo a different drift, and the layer beneath keeps its own through the fade', async () => {
    answers = [gives(A), gives(B)]
    const view = await open({ motion: true })
    const first = driftOf(view, 0)

    await view.update({ photoNext: 1 })

    expect(view.layer(0).classes()).toContain('under')
    expect(driftOf(view, 0)).toEqual(first)
    expect(driftOf(view, 1)).toBeDefined()
    expect(driftOf(view, 1)!.from).not.toBe(first!.from)

    await fade()

    expect(view.srcs()).toEqual([null, B.url])
    expect(driftOf(view, 0)).toBeUndefined()
    expect(driftOf(view, 1)).toBeDefined()
  })

  it('restarts a reused layer by giving it the other keyframes', async () => {
    answers = [gives(A), gives(B), gives(C)]
    const view = await open({ motion: true })
    await view.update({ photoNext: 1 })
    await fade()
    await view.update({ photoNext: 2 })

    // The first layer had `a` for the first photo and has `b` for the third.
    expect(driftOf(view, 0)!.name).toBe('drift-b')
    expect(driftOf(view, 1)!.name).toBe('drift-a')
    expect(driftOf(view, 0)!.from).not.toBe(driftOf(view, 1)!.from)
  })

  it('pauses where it is when motion goes off, and carries on when it comes back', async () => {
    answers = [gives(A)]
    const view = await open({ motion: true })
    const running = driftOf(view, 0)!

    await view.update({ motion: false })
    expect(driftOf(view, 0)).toEqual({ ...running, state: 'paused' })

    await view.update({ motion: true })
    expect(driftOf(view, 0)).toEqual(running)
  })

  it('begins from rest when motion comes on with a photo on show that has none', async () => {
    answers = [gives(A), gives(B)]
    const view = await open()
    expect(driftOf(view, 0)).toBeUndefined()

    await view.update({ motion: true })
    expect(driftOf(view, 0)).toBeDefined()

    // And the next photo after it has one of its own.
    await view.update({ motion: true, photoNext: 1 })
    expect(driftOf(view, 1)).toBeDefined()
  })

  it('does not drift a photo shown with motion off, and leaves the pill out of it', async () => {
    answers = [gives(A)]
    const view = await open({ motion: false })

    expect(driftOf(view, 0)).toBeUndefined()
    expect(view.wrapper.find('[data-testid="photo-pill"]').attributes('style')).toBeUndefined()
  })
})

describe('answers that are late, empty or wrong', () => {
  it('ignores a slower answer to an earlier request', async () => {
    let late!: (value: unknown) => void
    answers = [gives(A), () => new Promise(resolve => (late = resolve)), gives(C)]
    const view = await open()

    await view.update({ photoNext: 1 }) // Request 2: slow.
    await view.update({ photoNext: 2 }) // Request 3: quick.
    expect(view.srcs()).toEqual([A.url, C.url])

    late({ photo: B })
    await settle()
    await fade()

    expect(view.srcs()).toEqual([null, C.url])
    expect(FakeImage.all.map(image => image.src)).not.toContain(B.url)
  })

  it('ignores an earlier answer that arrives while a newer request is still out', async () => {
    let slow!: (value: unknown) => void
    let slower!: (value: unknown) => void
    answers = [gives(A), () => new Promise(resolve => (slow = resolve)), () => new Promise(resolve => (slower = resolve))]
    const view = await open()
    await view.update({ photoNext: 1 })
    await view.update({ photoNext: 2 })

    slow({ photo: B })
    await settle()
    expect(view.srcs()).toEqual([A.url, null])

    slower({ photo: C })
    await settle()
    expect(view.srcs()).toEqual([A.url, C.url])
  })

  it('keeps the current photo when the answer is null', async () => {
    answers = [gives(A), gives(null)]
    const view = await open()

    await view.update({ photoNext: 1 })
    await fade()

    expect(view.srcs()).toEqual([A.url, null])
    expect(view.top()).toEqual([0])
    expect(view.empty()).toBe(false)
  })

  it('keeps the current photo when the request fails, or the answer is not a photo response', async () => {
    answers = [gives(A), () => { throw new Error('offline') }, () => ({ photo: { id: 'x' } }), () => ({})]
    const view = await open()

    for (const count of [1, 2, 3]) await view.update({ photoNext: count })

    expect(requests).toHaveLength(4)
    expect(view.srcs()).toEqual([A.url, null])
    expect(view.empty()).toBe(false)
  })

  it('keeps the current photo when the new one can not be decoded', async () => {
    answers = [gives(A), gives(B)]
    const view = await open()
    FakeImage.onDecode = () => Promise.reject(new Error('broken'))

    await view.update({ photoNext: 1 })
    await fade()

    expect(view.srcs()).toEqual([A.url, null])
    expect(view.top()).toEqual([0])
  })
})

describe('the photo\'s credit', () => {
  const credit = (view: Awaited<ReturnType<typeof open>>) => view.wrapper.find('[data-testid="photo-credit"]')
  const credited = (name: string, text: string) => photo(name, { credit: text })

  it('is shown as a quiet line once the photo is on show, and not at all for a photo with none', async () => {
    answers = [gives(credited('a', 'Jane Doe on Unsplash')), gives(photo('b', { credit: null }))]
    const view = await open()

    expect(credit(view).text()).toBe('Jane Doe on Unsplash')
    expect(credit(view).classes()).not.toContain('compact')

    await view.update({ photoNext: 1 })
    await fade()
    expect(credit(view).exists()).toBe(false)
  })

  it('changes with the photo', async () => {
    answers = [gives(credited('a', 'Jane Doe on Unsplash')), gives(credited('b', 'Sam Roe on Unsplash'))]
    const view = await open()

    await view.update({ photoNext: 1 })
    await fade()

    expect(credit(view).text()).toBe('Sam Roe on Unsplash')
  })

  it('is left out for a photo with no credit field at all, so such a frame is drawn as ever', async () => {
    answers = [gives(A)]
    const view = await open()

    expect(credit(view).exists()).toBe(false)
  })

  it('is left out with nothing on show, and while the overlay banner is showing', async () => {
    answers = [gives(null)]
    expect(credit(await open()).exists()).toBe(false)

    answers = [gives(credited('a', 'Jane Doe on Unsplash'))]
    const view = await open({ overlayShowing: true })
    expect(credit(view).exists()).toBe(false)
    await view.update({ overlayShowing: false })
    expect(credit(view).exists()).toBe(true)
  })

  it('is smaller in a pane of a custom layout', async () => {
    answers = [gives(credited('a', 'Jane Doe on Unsplash'))]
    const view = await open({ pane: true })

    expect(credit(view).classes()).toContain('compact')
  })
})

describe('with nothing to show', () => {
  it('says so calmly and still has the pill', async () => {
    answers = [gives(null)]
    const view = await open()

    expect(view.empty()).toBe(true)
    expect(view.wrapper.find('[data-testid="photo-empty"]').text()).toBe('No photos yet')
    expect(view.wrapper.find('[data-testid="photo-pill"]').exists()).toBe(true)
    expect(view.wrapper.find('[data-testid="photo-clock"]').text()).toBe('09:41')
  })

  it('tries again after a while, and shows the photo when one comes', async () => {
    answers = [gives(null), () => { throw new Error('offline') }, gives(A)]
    const view = await open()
    expect(requests).toHaveLength(1)

    await vi.advanceTimersByTimeAsync(15_000)
    await settle()
    expect(requests).toHaveLength(2)
    expect(view.empty()).toBe(true)

    await vi.advanceTimersByTimeAsync(15_000)
    await settle()
    expect(requests).toHaveLength(3)
    expect(view.srcs()).toEqual([A.url, null])
    expect(view.empty()).toBe(false)

    await vi.advanceTimersByTimeAsync(60_000)
    expect(requests).toHaveLength(3)
  })

  it('tries again when the socket opens', async () => {
    answers = [() => { throw new Error('offline') }, gives(A)]
    const view = await open()
    expect(view.empty()).toBe(true)

    await view.update({ socketOpens: 1 })

    expect(requests).toHaveLength(2)
    expect(view.srcs()).toEqual([A.url, null])
  })

  it('does not ask again when the socket opens while a photo is showing', async () => {
    answers = [gives(A)]
    const view = await open()

    await view.update({ socketOpens: 1 })

    expect(requests).toHaveLength(1)
  })

  it('does not ask again when the socket opens while a request is already out', async () => {
    answers = [() => new Promise(() => {})]
    const view = await open()

    await view.update({ socketOpens: 1 })

    expect(requests).toHaveLength(1)
  })

  it('stops asking once it is gone', async () => {
    answers = [gives(null)]
    const view = await open()

    view.wrapper.unmount()
    await vi.advanceTimersByTimeAsync(60_000)

    expect(requests).toHaveLength(1)
  })
})

describe('the pill', () => {
  it('is in the top-left corner unless told otherwise', async () => {
    answers = [gives(A)]
    const view = await open()

    const pill = view.wrapper.find('[data-testid="photo-pill"]')
    expect(pill.attributes('data-corner')).toBe('top-left')
    expect(pill.classes()).toContain('corner-top-left')
  })

  it('moves to the corner it is given, and keeps showing the clock there', async () => {
    answers = [gives(A)]
    const view = await open({ photoCorner: 'bottom-right' })
    expect(view.wrapper.find('[data-testid="photo-pill"]').classes()).toContain('corner-bottom-right')

    await view.update({ photoCorner: 'top-right' })

    const pill = view.wrapper.find('[data-testid="photo-pill"]')
    expect(pill.attributes('data-corner')).toBe('top-right')
    expect(pill.classes()).toContain('corner-top-right')
    expect(view.wrapper.findAll('[data-testid="photo-pill"]')).toHaveLength(1)
    expect(pill.find('[data-testid="photo-clock"]').text()).toBe('09:41')
  })

  it('shows the clock in the display\'s zone, in 24 hours', async () => {
    answers = [gives(A)]
    const view = await open({ now: new Date('2026-07-01T13:05:00Z') })

    // British summer time.
    expect(view.wrapper.find('[data-testid="photo-clock"]').text()).toBe('14:05')
  })

  it('shows the weather icon and temperature, and leaves them out with no weather', async () => {
    answers = [gives(A), gives(A)]
    const without = await open()
    expect(without.wrapper.find('[data-testid="photo-weather"]').exists()).toBe(false)

    const withWeather = await open({ weather })
    const line = withWeather.wrapper.find('[data-testid="photo-weather"]')
    expect(line.text()).toBe('12°')
    expect(line.find('svg').classes()).toContain('lucide-cloud-rain-icon')
    expect(line.attributes('title')).toBe('Rain')
  })

  it('leaves out weather that is too old to claim', async () => {
    answers = [gives(A)]
    const view = await open({ weather: { ...weather, updated_at: '2026-10-28T04:00:00.000Z' } })

    expect(view.wrapper.find('[data-testid="photo-weather"]').exists()).toBe(false)
  })

  it('shows just the icon when there is no temperature', async () => {
    answers = [gives(A)]
    const view = await open({ weather: { ...weather, current: { condition: 'sunny', temperature: null } } })

    const line = view.wrapper.find('[data-testid="photo-weather"]')
    expect(line.text()).toBe('')
    expect(line.find('svg').exists()).toBe(true)
  })

  it('shows the next event with its person\'s colour, time and title', async () => {
    answers = [gives(A)]
    const view = await open({ events: [event()] })

    const chip = view.wrapper.find('[data-testid="photo-next-event"]')
    expect(chip.find('[data-testid="photo-next-time"]').text()).toBe('15:30')
    expect(chip.find('[data-testid="photo-next-title"]').text()).toBe('Swimming')
    expect(chip.find('.marker').attributes('style')).toContain('#5F94C4')
  })

  it('says "Tomorrow" for one tomorrow, and "Until" for one that is on', async () => {
    answers = [gives(A), gives(A)]
    const tomorrow = await open({ events: [event({ start: '2026-10-29T08:00:00Z', end: '2026-10-29T09:00:00Z' })] })
    expect(tomorrow.wrapper.find('[data-testid="photo-next-time"]').text()).toBe('Tomorrow 08:00')

    const ongoing = await open({ events: [event({ start: '2026-10-28T09:00:00Z', end: '2026-10-28T10:30:00Z' })] })
    expect(ongoing.wrapper.find('[data-testid="photo-next-time"]').text()).toBe('Until 10:30')
  })

  it('uses a neutral marker for an event with nobody on it', async () => {
    answers = [gives(A)]
    const view = await open({ events: [event({ people: [] })] })

    // The pill's own marker colour: white on glass, the theme's muted colour on its tile colour.
    expect(view.wrapper.find('.marker').attributes('style')).toContain('var(--pill-marker)')
  })

  it('leaves the chip out when there is no event to come', async () => {
    answers = [gives(A)]
    const view = await open({ events: [event({ start: '2026-10-28T07:00:00Z', end: '2026-10-28T08:00:00Z' }), event({ id: 2, all_day: true, start_date: '2026-10-28', end_date: '2026-10-29' })] })

    expect(view.wrapper.find('[data-testid="photo-next-event"]').exists()).toBe(false)
    expect(view.wrapper.find('[data-testid="photo-clock"]').exists()).toBe(true)
  })

  it('moves on to the next event as time passes', async () => {
    answers = [gives(A)]
    const events = [event({ id: 1, display_title: 'First', start: '2026-10-28T10:00:00Z', end: '2026-10-28T10:30:00Z' }), event({ id: 2, display_title: 'Second', start: '2026-10-28T12:00:00Z', end: '2026-10-28T13:00:00Z' })]
    const view = await open({ events })
    expect(view.wrapper.find('[data-testid="photo-next-title"]').text()).toBe('First')

    await view.update({ now: new Date('2026-10-28T10:31:00Z') })

    expect(view.wrapper.find('[data-testid="photo-next-title"]').text()).toBe('Second')
    expect(view.wrapper.find('[data-testid="photo-clock"]').text()).toBe('10:31')
  })
})

describe('as a pane of the week and photo view', () => {
  const pane = (overrides: Partial<ViewProps> = {}): Partial<ViewProps> => ({ view: 'week_photo', stage: { width: 1440, height: 1000, orientation: 'landscape' }, pane: true, ...overrides })

  it('asks for the rendition the pane\'s shape wants', async () => {
    answers = [gives(A), gives(B)]
    const view = await open(pane())
    expect(requests.map(request => request.query)).toEqual([{ display: 'hallway', orientation: 'landscape', width: 1440, height: 1000 , media: 1 }])

    await view.update(pane({ stage: { width: 1100, height: 1440, orientation: 'portrait' } }))
    expect(requests.map(request => request.query).at(-1)).toEqual({ display: 'hallway', orientation: 'portrait', width: 1100, height: 1440 , media: 1 })
  })

  it('has the compact pill, and leaves the next event to the week', async () => {
    answers = [gives(A)]
    const view = await open(pane({ events: [event()], weather }))

    expect(view.wrapper.find('[data-testid="photo-pill"]').classes()).toContain('compact')
    expect(view.wrapper.find('[data-testid="photo-clock"]').text()).toBe('09:41')
    expect(view.wrapper.find('[data-testid="photo-weather"]').exists()).toBe(true)
    expect(view.wrapper.find('[data-testid="photo-next-event"]').exists()).toBe(false)
  })

  it('has the ordinary pill when it is not a pane', async () => {
    answers = [gives(A)]
    const view = await open({ events: [event()] })

    expect(view.wrapper.find('[data-testid="photo-pill"]').classes()).not.toContain('compact')
    expect(view.wrapper.find('[data-testid="photo-next-event"]').exists()).toBe(true)
  })
})

describe('the overlays a layout chooses', () => {
  const overlays = (options: Partial<ResolvedPaneOptions>, overrides: Partial<ViewProps> = {}): Partial<ViewProps> => ({
    pane: true, weather, paneOptions: { ...DEFAULT_PANE_OPTIONS, ...options }, ...overrides,
  })
  const pills = (view: Awaited<ReturnType<typeof open>>) => view.wrapper.findAll('[data-testid="photo-pill"]')

  it('shows the time and the weather and no date by default', async () => {
    answers = [gives(A)]
    const view = await open(overlays({}))

    expect(pills(view)).toHaveLength(1)
    expect(view.wrapper.find('[data-testid="photo-clock"]').exists()).toBe(true)
    expect(view.wrapper.find('[data-testid="photo-weather"]').exists()).toBe(true)
    expect(view.wrapper.find('[data-testid="photo-date"]').exists()).toBe(false)
  })

  it('draws the pills on glass unless the layout puts them on the theme\'s colour', async () => {
    answers = [gives(A)]
    const glass = await open(overlays({}))
    expect(glass.wrapper.find('[data-testid="photo-view"]').classes()).not.toContain('theme-overlays')

    answers = [gives(A)]
    const theme = await open(overlays({ overlay_style: 'theme' }))
    expect(theme.wrapper.find('[data-testid="photo-view"]').classes()).toContain('theme-overlays')
    expect(pills(theme)).toHaveLength(1)
  })

  it('draws each overlay at the size the layout chose, and the standard size with no zoom', async () => {
    answers = [gives(A)]
    const zoom = (view: Awaited<ReturnType<typeof open>>, id: string) => (view.wrapper.find(`[data-testid="${id}"]`).element as HTMLElement).style.zoom
    const standard = await open(overlays({ show_date: true }))
    expect(zoom(standard, 'photo-clock')).toBe('')
    expect(zoom(standard, 'photo-weather')).toBe('')
    expect(zoom(standard, 'photo-date')).toBe('')

    answers = [gives(A)]
    const sized = await open(overlays({ show_date: true, time_size: 'xxl', weather_size: 'xs', date_size: 'l' }))
    expect(zoom(sized, 'photo-clock')).toBe('1.8')
    expect(zoom(sized, 'photo-weather')).toBe('0.65')
    expect(zoom(sized, 'photo-date')).toBe('1.25')
  })

  describe('the time\'s animation', () => {
    const LATER = new Date('2026-10-28T09:42:00Z')
    const clock = (view: Awaited<ReturnType<typeof open>>) => view.wrapper.find('[data-testid="photo-clock"]')
    const changing = (view: Awaited<ReturnType<typeof open>>) => clock(view).findAll('[data-changing="true"]')

    it('is plain text when the layout asks for none', async () => {
      answers = [gives(A)]
      const view = await open(overlays({}))
      expect(clock(view).element.innerHTML.replace(/<!--.*?-->/g, '')).toBe('09:41')
    })

    it.each([['fade', 900], ['slide', 700], ['roll', 1400], ['flip', 700]] as const)('%s animates only the digit that changed, then comes to rest', async (time_animation, ms) => {
      answers = [gives(A)]
      const view = await open(overlays({ time_animation }))
      expect(clock(view).text()).toBe('09:41')
      expect(changing(view)).toHaveLength(0)

      await view.update(overlays({ time_animation }, { now: LATER }))
      expect(changing(view)).toHaveLength(1)
      expect(clock(view).find('[role="img"]').attributes('aria-label')).toBe('09:42')
      await vi.advanceTimersByTimeAsync(ms - 1)
      expect(changing(view)).toHaveLength(1)
      await vi.advanceTimersByTimeAsync(1)
      expect(changing(view)).toHaveLength(0)
      expect(clock(view).text()).toBe('09:42')
    })

    it('changes at once while the screen is off', async () => {
      answers = [gives(A)]
      const view = await open(overlays({ time_animation: 'flip' }, { mediaPlays: false }))
      await view.update(overlays({ time_animation: 'flip' }, { mediaPlays: false, now: LATER }))
      expect(changing(view)).toHaveLength(0)
      expect(clock(view).text()).toBe('09:42')
    })

    it('blinks the colon on for a second and off for the next, and leaves it lit while the screen is off', async () => {
      answers = [gives(A)]
      const view = await open(overlays({ blink_colon: true }))
      const unlit = () => clock(view).find('[data-testid="clock-colon"]').classes().includes('unlit')
      expect(clock(view).text()).toBe('09:41')
      const seen: boolean[] = []
      for (let second = 0; second < 4; second++) {
        seen.push(unlit())
        await vi.advanceTimersByTimeAsync(1000)
      }
      expect(seen).toEqual([false, true, false, true])

      await vi.advanceTimersByTimeAsync(1000)
      expect(unlit()).toBe(true)
      await view.update(overlays({ blink_colon: true }, { mediaPlays: false }))
      expect(unlit()).toBe(false)
      await vi.advanceTimersByTimeAsync(1000)
      expect(unlit()).toBe(false)
    })
  })

  it('shows the date in the display\'s zone, in the time\'s pill when they share a corner', async () => {
    answers = [gives(A)]
    const view = await open(overlays({ show_date: true }, { photoCorner: 'top-right' }))

    expect(pills(view)).toHaveLength(1)
    const pill = pills(view)[0]!
    expect(pill.attributes('data-corner')).toBe('top-right')
    expect(pill.find('[data-testid="photo-clock"]').exists()).toBe(true)
    expect(pill.find('[data-testid="photo-date"]').text()).toBe('Wednesday 28 October')
  })

  it('puts the time and the date in pills of their own in the corners chosen', async () => {
    answers = [gives(A)]
    const view = await open(overlays({ show_date: true, time_corner: 'bottom-left', date_corner: 'top-right' }, { photoCorner: 'top-left' }))

    expect(pills(view).map(pill => pill.attributes('data-corner'))).toEqual(['top-right', 'bottom-left'])
    expect(pills(view)[0]!.find('[data-testid="photo-date"]').exists()).toBe(true)
    expect(pills(view)[0]!.find('[data-testid="photo-clock"]').exists()).toBe(false)
    expect(pills(view)[1]!.find('[data-testid="photo-clock"]').exists()).toBe(true)
    expect(pills(view)[1]!.find('[data-testid="photo-weather"]').exists()).toBe(true)
  })

  it('keeps a chosen corner still while the walking one moves', async () => {
    answers = [gives(A)]
    const view = await open(overlays({ show_date: true, date_corner: 'bottom-left' }, { photoCorner: 'top-left' }))
    await view.update(overlays({ show_date: true, date_corner: 'bottom-left' }, { photoCorner: 'top-right' }))

    expect(pills(view).map(pill => pill.attributes('data-corner'))).toEqual(['top-right', 'bottom-left'])
  })

  it('takes a chosen bottom corner to the top on its side while the overlay banner shows', async () => {
    answers = [gives(A)]
    const view = await open(overlays({ time_corner: 'bottom-right' }, { overlayShowing: true }))

    expect(pills(view).map(pill => pill.attributes('data-corner'))).toEqual(['top-right'])
  })

  it('leaves the weather off when asked, and the time when asked', async () => {
    answers = [gives(A), gives(A)]
    const noWeather = await open(overlays({ show_weather: false }))
    expect(noWeather.wrapper.find('[data-testid="photo-clock"]').exists()).toBe(true)
    expect(noWeather.wrapper.find('[data-testid="photo-weather"]').exists()).toBe(false)

    const weatherOnly = await open(overlays({ show_time: false }))
    expect(pills(weatherOnly)).toHaveLength(1)
    expect(weatherOnly.wrapper.find('[data-testid="photo-clock"]').exists()).toBe(false)
    expect(weatherOnly.wrapper.find('[data-testid="photo-weather"]').exists()).toBe(true)
  })

  it('draws no pill with the time off and no weather to show, or with everything off', async () => {
    answers = [gives(A), gives(A)]
    const noData = await open(overlays({ show_time: false }, { weather: null }))
    expect(pills(noData)).toHaveLength(0)

    const allOff = await open(overlays({ show_time: false, show_weather: false, show_date: false }))
    expect(pills(allOff)).toHaveLength(0)
  })

  const next = (view: Awaited<ReturnType<typeof open>>) => view.wrapper.find('[data-testid="photo-next-event"]')
  const place = (view: Awaited<ReturnType<typeof open>>) => view.wrapper.find('[data-testid="photo-next-location"]')

  it('shows the next event only when the layout asks for it, as a pane and alone on the stage', async () => {
    answers = [gives(A), gives(A), gives(A), gives(A)]
    for (const pane of [true, false]) {
      expect(next(await open(overlays({}, { pane, events: [event()] }))).exists()).toBe(false)
      expect(next(await open(overlays({ show_next_event: true }, { pane, events: [event()] }))).exists()).toBe(true)
    }
  })

  it('puts the next event in the corner chosen, at its own size, with or without the clock', async () => {
    answers = [gives(A), gives(A)]
    const view = await open(overlays({ show_next_event: true, next_event_corner: 'bottom-left', next_event_size: 'l' }, { events: [event()] }))
    expect(pills(view).map(pill => pill.attributes('data-corner'))).toEqual(['top-left', 'bottom-left'])
    expect(pills(view)[1]!.find('[data-testid="photo-next-event"]').attributes('style')).toContain('1.25')
    expect(pills(view)[1]!.find('[data-testid="photo-clock"]').exists()).toBe(false)

    const alone = await open(overlays({ show_next_event: true, show_time: false, show_weather: false }, { events: [event()] }))
    expect(pills(alone)).toHaveLength(1)
    expect(next(alone).exists()).toBe(true)
  })

  it('draws no pill for the next event alone when there is none to come', async () => {
    answers = [gives(A)]
    const view = await open(overlays({ show_next_event: true, next_event_corner: 'bottom-left' }, { events: [] }))
    expect(pills(view).map(pill => pill.attributes('data-corner'))).toEqual(['top-left'])
  })

  it('keeps the clock\'s pill as it is while the next event comes and goes', async () => {
    answers = [gives(A)]
    const view = await open(overlays({ show_next_event: true }, { events: [] }))
    const before = pills(view)[0]!.element
    await view.update({ events: [event()] })
    expect(next(view).exists()).toBe(true)
    expect(pills(view)[0]!.element).toBe(before)
  })

  it('shows where the next event is only when asked, and only a location worth showing', async () => {
    answers = [gives(A), gives(A)]
    const located = event({ location: 'Leisure Centre, 12 High Street, Town' })
    expect(place(await open(overlays({ show_next_event: true }, { events: [located] }))).exists()).toBe(false)

    const view = await open(overlays({ show_next_event: true, show_next_location: true }, { events: [located] }))
    expect(place(view).text()).toBe('Leisure Centre')
    await view.update({ events: [event({ location: 'https://example.com/meet' })] })
    expect(next(view).exists()).toBe(true)
    expect(place(view).exists()).toBe(false)
  })
})

describe('the box the photo is drawn in', () => {
  const pane = { width: 1000, height: 1440, orientation: 'portrait' as const }

  it('sends the size of its own box, a pane\'s and not the stage\'s', async () => {
    answers = [gives(A)]
    await open({ stage: { width: 1920, height: 1080, orientation: 'landscape' } })

    expect(requests.map(request => request.query)).toEqual([{ display: 'hallway', orientation: 'landscape', width: 1920, height: 1080 , media: 1 }])
  })

  it('asks again when a new size turns the photo on show from not close to close', async () => {
    // 4:3 photo: not close to a 2:1 pane of 2000 x 1000? 2.0/1.333 = 1.5, so far; a 16:9 pane is close.
    const fourThree = photo('d', { width: 4032, height: 3024 })
    answers = [gives(fourThree), gives(B)]
    const view = await open({ stage: { width: 2000, height: 1000, orientation: 'landscape' } })

    await view.update({ stage: { width: 1920, height: 1080, orientation: 'landscape' } })

    expect(requests.map(request => request.query)).toEqual([
      { display: 'hallway', orientation: 'landscape', width: 2000, height: 1000 , media: 1 },
      { display: 'hallway', orientation: 'landscape', width: 1920, height: 1080 , media: 1 },
    ])
  })

  it('does not ask again for a new size that leaves the verdict as it was', async () => {
    answers = [gives(photo('d', { width: 4032, height: 3024 })), gives(B)]
    const view = await open({ stage: { width: 1920, height: 1080, orientation: 'landscape' } })

    await view.update({ stage: { width: 1600, height: 1000, orientation: 'landscape' } })

    expect(requests).toHaveLength(1)
  })

  it('checks the answer to a question in flight against the size the box has become', async () => {
    let finish!: () => void
    const fourThree = photo('d', { width: 4032, height: 3024 })
    answers = [() => new Promise((resolve) => { finish = () => resolve({ photo: fourThree }) }), gives(B)]
    const view = await open({ stage: { width: 2000, height: 1000, orientation: 'landscape' } })

    // Resized, with nothing on show yet and the first question still unanswered.
    await view.update({ stage: { width: 1920, height: 1080, orientation: 'landscape' } })
    finish()
    await settle()

    expect(requests.map(request => request.query)).toEqual([
      { display: 'hallway', orientation: 'landscape', width: 2000, height: 1000 , media: 1 },
      { display: 'hallway', orientation: 'landscape', width: 1920, height: 1080 , media: 1 },
    ])
  })

  it('asks for a box of at least one pixel, whatever the stage says', async () => {
    answers = [gives(A)]
    await open({ stage: { width: 0, height: 0, orientation: 'landscape' } })

    expect(requests.map(request => request.query)).toEqual([{ display: 'hallway', orientation: 'landscape', width: 1, height: 1, media: 1 }])
  })

  it('keeps a pane\'s size apart from the stage\'s', async () => {
    answers = [gives(A)]
    await open({ stage: pane })

    expect(requests.map(request => request.query)).toEqual([{ display: 'hallway', orientation: 'portrait', width: 1000, height: 1440 , media: 1 }])
  })
})

describe('the next event\'s calendar icon', () => {
  it('goes before the title in the chip, and an event without one stays bare', async () => {
    answers = [gives(A)]
    const view = await open({ events: [event({ display_title: 'Dinner', icon: '🍽️' })] })
    expect(view.wrapper.find('[data-testid="photo-next-title"]').text()).toBe('🍽️ Dinner')

    await view.update({ events: [event({ display_title: 'Dinner', icon: null })] })

    expect(view.wrapper.find('[data-testid="photo-next-title"]').text()).toBe('Dinner')
  })
})

describe('today\'s forecast', () => {
  const overlays = (options: Partial<ResolvedPaneOptions>, overrides: Partial<ViewProps> = {}): Partial<ViewProps> => ({
    pane: true, weather: withHours(HOURS), paneOptions: { ...DEFAULT_PANE_OPTIONS, ...options }, ...overrides,
  })
  const parts = (view: Awaited<ReturnType<typeof open>>) => view.wrapper.findAll('[data-testid="photo-forecast-part"]')

  it('is off by default, as a pane and on the full-screen frame', async () => {
    answers = [gives(A), gives(A)]
    const pane = await open(overlays({}))
    expect(pane.wrapper.find('[data-testid="photo-forecast"]').exists()).toBe(false)
    const full = await open({ weather: withHours(HOURS) })
    expect(full.wrapper.find('[data-testid="photo-forecast"]').exists()).toBe(false)
  })

  it('shows a column for each part still to come, with its icon, temperature and rain', async () => {
    answers = [gives(A)]
    const view = await open(overlays({ show_forecast: true }))

    expect(view.wrapper.find('[data-testid="photo-forecast"]').exists()).toBe(true)
    expect(view.wrapper.find('[data-testid="photo-forecast-tomorrow"]').exists()).toBe(false)
    expect(parts(view).map(part => part.attributes('data-part'))).toEqual(['morning', 'noon', 'afternoon', 'evening'])
    const [morning, noon, afternoon, evening] = parts(view)
    expect(morning!.text()).toContain('Morning')
    expect(morning!.find('svg').exists()).toBe(true)
    expect(morning!.find('[data-testid="photo-forecast-temp"]').text()).toBe('10°')
    expect(morning!.find('[data-testid="photo-forecast-rain"]').text()).toBe('60%')
    expect(morning!.find('[data-testid="photo-forecast-rain"]').classes()).not.toContain('dry')
    expect(noon!.find('[data-testid="photo-forecast-temp"]').text()).toBe('13°')
    expect(noon!.find('[data-testid="photo-forecast-rain"]').text()).toBe('0%')
    expect(noon!.find('[data-testid="photo-forecast-rain"]').classes()).toContain('dry')
    // Nothing known about the rain: no rain line at all.
    expect(afternoon!.find('[data-testid="photo-forecast-rain"]').exists()).toBe(false)
    expect(evening!.find('[data-testid="photo-forecast-rain"]').text()).toBe('Light')
  })

  it('leaves out the parts that are over', async () => {
    answers = [gives(A)]
    const view = await open(overlays({ show_forecast: true }, { now: new Date('2026-10-28T15:10:00Z') }))

    expect(parts(view).map(part => part.attributes('data-part'))).toEqual(['afternoon', 'evening'])
  })

  it('shows tomorrow\'s parts under a heading once the evening is over', async () => {
    answers = [gives(A)]
    const tomorrow = [hour('08', { condition: 'sunny', temperature: 8 }), hour('12', { condition: 'cloudy' })].map(h => ({ ...h, time: h.time.replace('10-28', '10-29') }))
    const view = await open(overlays({ show_forecast: true }, { now: new Date('2026-10-28T22:30:00Z'), weather: withHours([...HOURS, ...tomorrow]) }))

    expect(view.wrapper.find('[data-testid="photo-forecast-tomorrow"]').text()).toBe('Tomorrow')
    expect(parts(view).map(part => part.attributes('data-part'))).toEqual(['morning', 'noon'])
  })

  it('shares the time\'s pill when they are in the same corner, the forecast last', async () => {
    answers = [gives(A)]
    const view = await open(overlays({ show_forecast: true, show_date: true }, { photoCorner: 'top-right' }))

    const pill = view.wrapper.findAll('[data-testid="photo-pill"]')
    expect(pill).toHaveLength(1)
    const order = ['photo-clock', 'photo-date', 'photo-forecast'].map(id => pill[0]!.html().indexOf(`data-testid="${id}"`))
    expect(order.every(at => at >= 0)).toBe(true)
    expect(order).toEqual([...order].sort((a, b) => a - b))
  })

  it('has a pill of its own in the corner chosen for it', async () => {
    answers = [gives(A)]
    const view = await open(overlays({ show_forecast: true, forecast_corner: 'bottom-left' }, { photoCorner: 'top-left' }))

    const pills = view.wrapper.findAll('[data-testid="photo-pill"]')
    expect(pills.map(pill => pill.attributes('data-corner'))).toEqual(['top-left', 'bottom-left'])
    expect(pills[1]!.find('[data-testid="photo-forecast"]').exists()).toBe(true)
    expect(pills[1]!.find('[data-testid="photo-clock"]').exists()).toBe(false)
  })

  it('shows no forecast, and no pill for it, when there is no hourly forecast', async () => {
    answers = [gives(A), gives(A)]
    const view = await open(overlays({ show_forecast: true, forecast_corner: 'bottom-left' }, { weather: weather }))
    expect(view.wrapper.find('[data-testid="photo-forecast"]').exists()).toBe(false)
    expect(view.wrapper.findAll('[data-testid="photo-pill"]')).toHaveLength(1)

    const noWeather = await open(overlays({ show_forecast: true, show_time: false, show_weather: false }, { weather: null }))
    expect(noWeather.wrapper.findAll('[data-testid="photo-pill"]')).toHaveLength(0)
  })
})

describe('the photo\'s date', () => {
  const overlays = (options: Partial<ResolvedPaneOptions>, overrides: Partial<ViewProps> = {}): Partial<ViewProps> => ({
    pane: true, weather, paneOptions: { ...DEFAULT_PANE_OPTIONS, ...options }, ...overrides,
  })
  const taken = (view: Awaited<ReturnType<typeof open>>) => view.wrapper.find('[data-testid="photo-taken-date"]')
  const pillAt = (view: Awaited<ReturnType<typeof open>>, corner: string) => view.wrapper.find(`[data-testid="photo-pill"][data-corner="${corner}"]`)
  const dated = (name: string, at: string | null) => photo(name, { provider: 'immich', taken_at: at })

  it('is off by default, as a pane and on the full-screen frame', async () => {
    answers = [gives(dated('a', '2019-07-14T13:05:00Z')), gives(dated('a', '2019-07-14T13:05:00Z'))]
    expect(taken(await open(overlays({}))).exists()).toBe(false)
    expect(taken(await open()).exists()).toBe(false)
  })

  it('shows the day the photo was taken, in the display\'s time zone, in the corner chosen', async () => {
    answers = [gives(dated('a', '2019-07-14T23:30:00Z'))]
    const view = await open(overlays({ show_photo_date: true, photo_date_corner: 'bottom-right' }, { photoCorner: 'top-left' }))

    expect(pillAt(view, 'bottom-right').find('[data-testid="photo-taken-date"]').text()).toBe('15 July 2019')
    expect(pillAt(view, 'top-left').find('[data-testid="photo-taken"]').exists()).toBe(false)
  })

  it('shares the walking pill by default, after today\'s date', async () => {
    answers = [gives(dated('a', '2019-07-14T13:05:00Z'))]
    const view = await open(overlays({ show_photo_date: true, show_date: true }, { photoCorner: 'top-right' }))

    const pill = pillAt(view, 'top-right')
    expect(pill.find('[data-testid="photo-date"]').text()).toBe('Wednesday 28 October')
    expect(pill.find('[data-testid="photo-taken-date"]').text()).toBe('14 July 2019')
    const html = pill.html()
    expect(html.indexOf('photo-date')).toBeLessThan(html.indexOf('photo-taken'))
  })

  it('changes with the photo, and leaves out a pill of its own for a photo with no date', async () => {
    answers = [gives(dated('a', '2019-07-14T13:05:00Z')), gives(dated('b', '2021-03-02T10:00:00Z')), gives(dated('c', null))]
    const view = await open(overlays({ show_photo_date: true, photo_date_corner: 'bottom-left' }))
    expect(taken(view).text()).toBe('14 July 2019')

    await view.update({ photoNext: 1 })
    await fade()
    expect(taken(view).text()).toBe('2 March 2021')

    await view.update({ photoNext: 2 })
    await fade()
    expect(taken(view).exists()).toBe(false)
    expect(pillAt(view, 'bottom-left').exists()).toBe(false)
  })

  it('has nothing to show before a photo is on show', async () => {
    answers = [gives(null)]
    const view = await open(overlays({ show_photo_date: true, photo_date_corner: 'bottom-left' }))

    expect(pillAt(view, 'bottom-left').exists()).toBe(false)
  })
})

describe('pills that join', () => {
  // happy-dom does no layout, so the sizes are faked: each pill is as wide as `widths` says for its corner, and the pane 1920 wide.
  let widths: Record<string, number>
  let observed: Set<Element>

  beforeEach(() => {
    widths = {}
    observed = new Set()
    vi.stubGlobal('ResizeObserver', class {
      observe(element: Element) { observed.add(element) }
      unobserve(element: Element) { observed.delete(element) }
      disconnect() { observed.clear() }
    })
    vi.spyOn(HTMLElement.prototype, 'offsetWidth', 'get').mockImplementation(function (this: HTMLElement) {
      return this.classList.contains('pill') ? widths[this.dataset.corner ?? ''] ?? 0 : 0
    })
    vi.spyOn(HTMLElement.prototype, 'offsetHeight', 'get').mockImplementation(function (this: HTMLElement) {
      return this.classList.contains('pill-body') ? (this.closest('.pill')!.getAttribute('data-corner')!.endsWith('left') ? 200 : 300) : 0
    })
    vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockImplementation(function (this: HTMLElement) {
      return this.classList.contains('view') ? 1920 : 0
    })
  })

  const layout = (pane = false): Partial<ViewProps> => ({
    pane, weather: { ...weather, hourly: HOURS }, paneOptions: { ...DEFAULT_PANE_OPTIONS, show_forecast: true, time_corner: 'bottom-left', forecast_corner: 'bottom-right' },
  })
  const bridges = (view: Awaited<ReturnType<typeof open>>) => view.wrapper.findAll('[data-testid="photo-pill-bridge"]')
  const pills = (view: Awaited<ReturnType<typeof open>>) => view.wrapper.findAll('[data-testid="photo-pill"]')

  it('draws one bar behind two bottom pills that nearly meet, and clears the pills', async () => {
    widths = { 'bottom-left': 900, 'bottom-right': 850 }
    answers = [gives(A)]
    const view = await open(layout())

    expect(bridges(view)).toHaveLength(1)
    expect(bridges(view)[0]!.attributes('data-edge')).toBe('bottom')
    // Both are as tall as the taller one (300 px; happy-dom applies no padding).
    expect(bridges(view)[0]!.attributes('style')).toContain('height: 300px')
    expect(pills(view).map(pill => pill.attributes('data-joined'))).toEqual(['true', 'true'])
    expect(pills(view).map(pill => pill.attributes('style'))).toEqual(['min-height: 300px;', 'min-height: 300px;'])
  })

  it('leaves pills with room between them as they are', async () => {
    widths = { 'bottom-left': 600, 'bottom-right': 600 }
    answers = [gives(A)]
    const view = await open(layout())

    expect(bridges(view)).toHaveLength(0)
    expect(pills(view).map(pill => pill.attributes('data-joined'))).toEqual([undefined, undefined])
  })

  it('joins with the compact inset in a pane', async () => {
    // 48 px in at each side of a 1920 px pane leaves 1824 px.
    widths = { 'bottom-left': 800, 'bottom-right': 800 }
    answers = [gives(A)]
    const compact = await open(layout(true))
    // 1920 - 96 - 1600 = 224: apart.
    expect(bridges(compact)).toHaveLength(0)

    widths = { 'bottom-left': 880, 'bottom-right': 880 }
    answers = [gives(A)]
    const joined = await open(layout(true))
    // 1920 - 96 - 1760 = 64: joined.
    expect(bridges(joined)).toHaveLength(1)
    expect(bridges(joined)[0]!.classes()).toContain('compact')
  })

  it('watches the pane and the pills, and lets go of them when it goes', async () => {
    widths = { 'bottom-left': 900, 'bottom-right': 850 }
    answers = [gives(A)]
    const view = await open(layout())

    expect(observed.size).toBe(3)
    view.wrapper.unmount()
    expect(observed.size).toBe(0)
  })

  it('draws nothing joined when sizes cannot be observed', async () => {
    vi.stubGlobal('ResizeObserver', undefined)
    answers = [gives(A)]
    const view = await open(layout())

    expect(pills(view)).toHaveLength(2)
    expect(bridges(view)).toHaveLength(0)
  })
})

// Videos and animations (PR 4.7): the clip is a <video> made off screen and put in a `.clip` box over the poster's layer. happy-dom plays nothing, so `play`, `pause` and `load` are stand-ins that record what was asked of them.
describe('videos and animations', () => {
  const VIDEO_URL = `/photos/${'v'.repeat(64)}.mp4`
  const clip = (name: string, changes: Partial<PhotoInfo> = {}) => photo(name, { kind: 'video', video_url: VIDEO_URL, duration_ms: 8000, loop: false, ...changes })

  let videos: HTMLVideoElement[]
  let plays: HTMLVideoElement[]
  let pauses: HTMLVideoElement[]
  let loads: HTMLVideoElement[]
  const visibility = vi.fn<() => DocumentVisibilityState>()

  beforeEach(() => {
    videos = []
    plays = []
    pauses = []
    loads = []
    visibility.mockReturnValue('visible')
    const create = document.createElement.bind(document) as (tag: string, options?: ElementCreationOptions) => HTMLElement
    vi.spyOn(document, 'createElement').mockImplementation(((tag: string, options?: ElementCreationOptions) => {
      const element = create(tag, options)
      if (tag === 'video') videos.push(element as HTMLVideoElement)
      return element
    }) as typeof document.createElement)
    vi.spyOn(HTMLMediaElement.prototype, 'play').mockImplementation(function (this: HTMLMediaElement) {
      plays.push(this as HTMLVideoElement)
      return Promise.resolve()
    })
    vi.spyOn(HTMLMediaElement.prototype, 'pause').mockImplementation(function (this: HTMLMediaElement) {
      pauses.push(this as HTMLVideoElement)
    })
    vi.spyOn(HTMLMediaElement.prototype, 'load').mockImplementation(function (this: HTMLMediaElement) {
      loads.push(this as HTMLVideoElement)
    })
    vi.spyOn(document, 'visibilityState', 'get').mockImplementation(visibility)
  })

  const ready = async (video: HTMLVideoElement | undefined) => {
    video!.dispatchEvent(new Event('canplaythrough'))
    await settle()
  }
  const clipBox = (view: Awaited<ReturnType<typeof open>>, index: 0 | 1) => view.wrapper.find(`[data-testid="photo-clip-${index}"]`)
  const released = (video: HTMLVideoElement) => !video.hasAttribute('src') && loads.includes(video)
  const reducedMotion = (reduce: boolean) => vi.stubGlobal('matchMedia', (query: string) => ({ matches: reduce && query.includes('reduce'), media: query, addEventListener: () => {}, removeEventListener: () => {} }))

  it('asks for media', async () => {
    answers = [gives(A)]
    await open()

    expect(requests[0]!.query).toMatchObject({ media: 1 })
  })

  it('shows a video once it can play through: the poster on its layer, the clip over it, playing at once as the first item', async () => {
    const V = clip('v')
    answers = [gives(V)]
    const view = await open()

    expect(view.srcs()).toEqual([null, null])
    expect(videos).toHaveLength(1)
    expect(plays).toEqual([])

    await ready(videos[0])

    const video = videos[0]!
    expect(view.srcs()).toEqual([V.url, null])
    expect(clipBox(view, 0).exists()).toBe(true)
    expect(clipBox(view, 0).classes()).toContain('top')
    expect(clipBox(view, 0).attributes('data-kind')).toBe('video')
    expect(clipBox(view, 1).exists()).toBe(false)
    expect(clipBox(view, 0).element.contains(video)).toBe(true)
    expect(video.getAttribute('src')).toBe(VIDEO_URL)
    expect(video.getAttribute('data-testid')).toBe('photo-video')
    expect(video.muted).toBe(true)
    expect(video.hasAttribute('muted')).toBe(true)
    expect(video.hasAttribute('playsinline')).toBe(true)
    expect(video.hasAttribute('disablepictureinpicture')).toBe(true)
    expect(video.loop).toBe(false)
    expect(plays).toEqual([video])
  })

  it('shows the poster anyway after ten seconds and starts the clip then', async () => {
    const V = clip('v')
    answers = [gives(V)]
    const view = await open()

    await vi.advanceTimersByTimeAsync(9999)
    expect(view.srcs()).toEqual([null, null])

    await vi.advanceTimersByTimeAsync(1)
    await settle()

    expect(view.srcs()).toEqual([V.url, null])
    expect(clipBox(view, 0).exists()).toBe(true)
    expect(plays).toEqual([videos[0]])
  })

  it('shows the poster alone when the clip fails to load', async () => {
    const V = clip('v')
    answers = [gives(V)]
    const view = await open()

    videos[0]!.dispatchEvent(new Event('error'))
    await settle()

    expect(view.srcs()).toEqual([V.url, null])
    expect(clipBox(view, 0).exists()).toBe(false)
    expect(released(videos[0]!)).toBe(true)
    expect(plays).toEqual([])
  })

  it('lets go of a clip that fails while it is on show, and keeps the poster', async () => {
    const V = clip('v')
    answers = [gives(V)]
    const view = await open()
    await ready(videos[0])

    videos[0]!.dispatchEvent(new Event('error'))
    await settle()

    expect(released(videos[0]!)).toBe(true)
    expect(view.srcs()).toEqual([V.url, null])
  })

  it('an animation loops', async () => {
    const V = clip('v', { kind: 'animation', loop: true, duration_ms: null })
    answers = [gives(V)]
    const view = await open()
    await ready(videos[0])

    expect(videos[0]!.loop).toBe(true)
    expect(clipBox(view, 0).attributes('data-kind')).toBe('animation')
  })

  it('treats an answer with no kind as a photo, and a photo as one too', async () => {
    answers = [gives(A), gives(photo('p', { kind: 'photo', video_url: null }))]
    const view = await open()
    await view.update({ photoNext: 1 })

    expect(videos).toEqual([])
    expect(clipBox(view, 0).exists()).toBe(false)
    expect(clipBox(view, 1).exists()).toBe(false)
  })

  it('starts the clip of a video after a photo only when the fade ends', async () => {
    const V = clip('v')
    answers = [gives(A), gives(V)]
    const view = await open()
    await view.update({ photoNext: 1 })
    await ready(videos[0])

    expect(view.top()).toEqual([1])
    expect(clipBox(view, 1).classes()).toContain('top')
    expect(plays).toEqual([])

    await vi.advanceTimersByTimeAsync(1499)
    expect(plays).toEqual([])

    await fade()
    expect(plays).toEqual([videos[0]])
  })

  it('stops the outgoing clip as the fade starts and lets go of it, and its box, when the fade ends', async () => {
    const V = clip('v')
    answers = [gives(V), gives(A)]
    const view = await open()
    await ready(videos[0])
    const first = videos[0]!

    await view.update({ photoNext: 1 })

    expect(view.top()).toEqual([1])
    expect(pauses).toContain(first)
    expect(first.hasAttribute('src')).toBe(true)
    expect(clipBox(view, 0).exists()).toBe(true)
    expect(clipBox(view, 0).classes()).toContain('under')

    await fade()

    expect(released(first)).toBe(true)
    expect(clipBox(view, 0).exists()).toBe(false)
    expect(view.srcs()).toEqual([null, A.url])
  })

  it('has one clip playing at a time through a video to video change', async () => {
    const V = clip('v')
    const W = clip('w', { video_url: `/photos/${'w'.repeat(64)}.mp4` })
    answers = [gives(V), gives(W)]
    const view = await open()
    await ready(videos[0])
    await view.update({ photoNext: 1 })
    await ready(videos[1])

    expect(plays).toEqual([videos[0]])

    await fade()

    expect(released(videos[0]!)).toBe(true)
    expect(plays).toEqual([videos[0], videos[1]])
    expect(clipBox(view, 1).element.contains(videos[1]!)).toBe(true)
  })

  it('never drifts a layer that holds a clip, and still drifts a photo', async () => {
    const V = clip('v')
    answers = [gives(V), gives(A)]
    const view = await open({ motion: true })
    await ready(videos[0])

    expect(view.layer(0).classes().some(name => name.startsWith('drift'))).toBe(false)

    await view.update({ photoNext: 1 })
    expect(view.layer(1).classes().some(name => name.startsWith('drift'))).toBe(true)
    expect(view.layer(0).classes().some(name => name.startsWith('drift'))).toBe(false)
  })

  it('does not start a drift when motion comes on over a clip', async () => {
    const V = clip('v')
    answers = [gives(V)]
    const view = await open({ motion: false })
    await ready(videos[0])

    await view.update({ motion: true })

    expect(view.layer(0).classes().some(name => name.startsWith('drift'))).toBe(false)
  })

  it('lets go of the clip while media may not play, and plays it again from the start when it may', async () => {
    const V = clip('v')
    answers = [gives(V)]
    const view = await open({ mediaPlays: true })
    await ready(videos[0])
    const video = videos[0]!
    plays.length = 0

    await view.update({ mediaPlays: false })

    expect(released(video)).toBe(true)
    expect(clipBox(view, 0).exists()).toBe(true)
    expect(view.srcs()).toEqual([V.url, null])

    await view.update({ mediaPlays: true })

    expect(video.getAttribute('src')).toBe(VIDEO_URL)
    expect(plays).toEqual([video])
  })

  it('makes a clip without a file while playback is suspended, and gives it its file when it comes back', async () => {
    const V = clip('v')
    answers = [gives(V)]
    const view = await open({ mediaPlays: false })

    expect(view.srcs()).toEqual([V.url, null])
    expect(videos[0]!.hasAttribute('src')).toBe(false)
    expect(plays).toEqual([])

    await view.update({ mediaPlays: true })

    expect(videos[0]!.getAttribute('src')).toBe(VIDEO_URL)
    expect(plays).toEqual([videos[0]])
  })

  it('lets go of the clip when the page is hidden and plays it again when it is visible', async () => {
    const V = clip('v')
    answers = [gives(V)]
    const view = await open()
    await ready(videos[0])
    const video = videos[0]!
    plays.length = 0

    visibility.mockReturnValue('hidden')
    document.dispatchEvent(new Event('visibilitychange'))
    await settle()
    expect(released(video)).toBe(true)

    visibility.mockReturnValue('visible')
    document.dispatchEvent(new Event('visibilitychange'))
    await settle()
    expect(video.getAttribute('src')).toBe(VIDEO_URL)
    expect(plays).toEqual([video])
    expect(clipBox(view, 0).exists()).toBe(true)
  })

  it('leaves a clip beneath a fade let go of when playback comes back, and plays the one on top when its fade ends', async () => {
    const V = clip('v')
    const W = clip('w', { video_url: `/photos/${'w'.repeat(64)}.mp4` })
    answers = [gives(V), gives(W)]
    const view = await open({ mediaPlays: true })
    await ready(videos[0])
    await view.update({ photoNext: 1 })
    await ready(videos[1])

    await view.update({ mediaPlays: false })
    await view.update({ mediaPlays: true })

    // Mid fade: the old clip stays let go of, and the new one waits for the end of the fade.
    expect(videos[0]!.hasAttribute('src')).toBe(false)
    expect(plays).toEqual([videos[0]])

    await fade()

    expect(plays).toEqual([videos[0], videos[1]])
    expect(videos[1]!.getAttribute('src')).toBe(W.video_url)
  })

  it('shows only the poster, and makes no video, with reduced motion', async () => {
    reducedMotion(true)
    const V = clip('v')
    answers = [gives(V)]
    const view = await open()

    expect(videos).toEqual([])
    expect(view.srcs()).toEqual([V.url, null])
    expect(clipBox(view, 0).exists()).toBe(false)
  })

  it('releases a clip that is superseded while it is prepared, and never shows it', async () => {
    const V = clip('v')
    answers = [gives(V), gives(A)]
    const view = await open()
    const first = videos[0]!

    await view.update({ photoNext: 1 })

    expect(released(first)).toBe(true)
    expect(view.srcs()).toEqual([A.url, null])
    expect(clipBox(view, 0).exists()).toBe(false)
    first.dispatchEvent(new Event('canplaythrough'))
    await settle()
    expect(plays).toEqual([])
    expect(clipBox(view, 0).exists()).toBe(false)
  })

  it('plays the same video again when it is handed out again after it ended', async () => {
    const V = clip('v')
    answers = [gives(V), gives(V), gives(V)]
    const view = await open()
    await ready(videos[0])
    const video = videos[0]!
    plays.length = 0

    // Still playing: nothing to do.
    await view.update({ photoNext: 1 })
    expect(plays).toEqual([])

    Object.defineProperty(video, 'ended', { value: true, configurable: true })
    video.currentTime = 5
    await view.update({ photoNext: 2 })

    expect(video.currentTime).toBe(0)
    expect(plays).toEqual([video])
    expect(videos).toHaveLength(1)
  })

  it('lets go of every clip, and one being prepared, when it goes', async () => {
    const V = clip('v')
    const W = clip('w', { video_url: `/photos/${'w'.repeat(64)}.mp4` })
    answers = [gives(V), gives(W)]
    const view = await open()
    await ready(videos[0])
    await view.update({ photoNext: 1 })

    view.wrapper.unmount()
    await settle()

    expect(released(videos[0]!)).toBe(true)
    expect(released(videos[1]!)).toBe(true)
  })

  describe('where the clip lies', () => {
    const style = (view: Awaited<ReturnType<typeof open>>) => clipBox(view, 0).attributes('style') ?? ''

    it('fits a portrait clip whole in the landscape frame', async () => {
      answers = [gives(clip('v', { width: 720, height: 1280, orientation: 'portrait' }))]
      const view = await open()
      await ready(videos[0])

      expect(style(view)).toContain('--clip-width: 31.6406%')
      expect(style(view)).toContain('--clip-height: 100%')
      expect(style(view)).toContain('--clip-left: 34.1797%')
      expect(style(view)).toContain('--clip-top: 0%')
    })

    it('fills the layer for a clip of the frame\'s own shape', async () => {
      answers = [gives(clip('v', { width: 1920, height: 1080 }))]
      const view = await open()
      await ready(videos[0])

      expect(style(view)).toContain('--clip-width: 100%')
      expect(style(view)).toContain('--clip-height: 100%')
    })

    it('is placed against the box and its bleed', async () => {
      answers = [gives(clip('v', { width: 1000, height: 1000 }))]
      const view = await open({ pane: true, stage: { width: 1000, height: 1000, orientation: 'landscape' }, bleed: { top: 0, right: 0, bottom: 0, left: 100 } })
      await ready(videos[0])

      // The layer is 1100 wide; a square clip in a square box covers it, so it is 110% high and as wide as the layer.
      expect(style(view)).toContain('--clip-width: 100%')
      expect(style(view)).toContain('--clip-height: 110%')
    })
  })
})
