import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises } from '@vue/test-utils'
import { mockNuxtImport, mountSuspended } from '@nuxt/test-utils/runtime'
import PhotoView from '~/components/views/PhotoView.vue'
import { NO_SPECIAL_DAYS } from '~/utils/views'
import type { ViewProps } from '~/utils/views'
import type { PhotoInfo } from '../../shared/photos'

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

const gives = (photo: PhotoInfo | null, interval_seconds?: number) => () => ({ photo, interval_seconds })
const offline = () => {
  throw new Error('offline')
}

const keep = (photos: PhotoInfo[], interval_seconds: number | null = null) =>
  localStorage.setItem('wallcal:photos:hallway', JSON.stringify({ photos: photos.map(p => ({ orientation: p.orientation, photo: p })), interval_seconds }))
const stored = () => JSON.parse(localStorage.getItem('wallcal:photos:hallway') ?? '{"photos":[],"interval_seconds":null}') as { photos: { orientation: string, photo: PhotoInfo }[], interval_seconds: number | null }
const kept = () => stored().photos.map(k => k.photo.url)
const after = async (seconds: number) => {
  await vi.advanceTimersByTimeAsync(seconds * 1000)
  await settle()
}

describe('photos offline', () => {
  it('shows a kept photo when the server cannot be reached', async () => {
    keep([A, B, C])
    answers = [offline]
    const view = await open()

    expect(view.srcs()).toEqual([A.url, null])
    expect(view.empty()).toBe(false)
  })

  it('moves on to the next kept photo after the kept interval, without photo.next', async () => {
    keep([A, B, C], 30)
    answers = [offline, offline, offline]
    const view = await open()
    expect(view.srcs()).toEqual([A.url, null])

    await after(29)
    expect(view.srcs()).toEqual([A.url, null])
    await after(2)
    expect(view.srcs()).toEqual([A.url, B.url])
    expect(view.top()).toEqual([1])

    await after(30)
    expect(view.srcs()).toEqual([C.url, B.url])
  })

  it('uses 60 seconds when nothing has said how long', async () => {
    keep([A, B])
    answers = [offline, offline]
    const view = await open()

    await after(59)
    expect(view.srcs()).toEqual([A.url, null])
    await after(2)
    expect(view.srcs()).toEqual([A.url, B.url])
  })

  it('uses the interval of the last answer in preference to the kept one', async () => {
    keep([A, B, C], 600)
    answers = [gives(A, 20), offline, offline]
    const view = await open()
    await view.update({ photoNext: 1 })
    expect(view.srcs()).toEqual([A.url, B.url])

    await after(19)
    expect(view.srcs()[1]).toBe(B.url)
    expect(requests).toHaveLength(2)
    await after(2)
    expect(requests).toHaveLength(3)
    expect(view.srcs()[0]).toBe(C.url)
  })

  it('only shows photos of the box\'s shape', async () => {
    keep([photo('t', { orientation: 'portrait' }), A])
    answers = [offline]
    const view = await open()

    expect(view.srcs()).toEqual([A.url, null])
  })

  it('passes over a kept photo whose image cannot be had', async () => {
    keep([A, B, C])
    FakeImage.onDecode = image => (image.src === A.url || image.src === B.url ? Promise.reject(new Error('gone')) : Promise.resolve())
    answers = [offline]
    const view = await open()

    expect(view.srcs()).toEqual([C.url, null])
  })

  it('stays empty when every kept image fails', async () => {
    keep([A, B])
    FakeImage.onDecode = () => Promise.reject(new Error('gone'))
    answers = [offline]
    const view = await open()

    expect(view.empty()).toBe(true)
  })

  it('goes back to the server when it answers, clearing the offline timer', async () => {
    keep([A, B, C], 30)
    answers = [offline, gives(C)]
    const view = await open()
    expect(view.srcs()).toEqual([A.url, null])

    await after(31)
    expect(requests).toHaveLength(2)
    expect(view.srcs()).toEqual([A.url, C.url])

    await after(10 * 60)
    expect(requests).toHaveLength(2)
    expect(view.srcs()[1]).toBe(C.url)
    expect(view.top()).toEqual([1])
  })

  it('keeps a photo the server hands out, newest last, with its interval', async () => {
    keep([A, B], 45)
    answers = [gives(C, 90)]
    await open()

    expect(kept()).toEqual([A.url, B.url, C.url])
    expect(stored().interval_seconds).toBe(90)
  })

  it('keeps the photo for the orientation it asked for', async () => {
    answers = [gives(A)]
    await open()

    expect(stored().photos).toMatchObject([{ orientation: 'landscape', photo: { url: A.url } }])
  })

  it('does not keep a video', async () => {
    answers = [gives(photo('v', { kind: 'video' }))]
    await open()

    expect(kept()).toEqual([])
  })

  it('does not keep a photo that never came on show', async () => {
    FakeImage.onDecode = () => Promise.reject(new Error('gone'))
    answers = [gives(A)]
    await open()

    expect(kept()).toEqual([])
  })

  it('leaves the existing behaviour alone with nothing kept: a calm message, then a retry', async () => {
    answers = [offline, gives(A)]
    const view = await open()

    expect(view.empty()).toBe(true)
    expect(requests).toHaveLength(1)

    await after(15)
    expect(requests).toHaveLength(2)
    expect(view.srcs()).toEqual([A.url, null])
  })

  it('stops its timer when the view goes away', async () => {
    keep([A, B], 30)
    answers = [offline]
    const view = await open()
    view.wrapper.unmount()
    mounted.pop()

    await after(120)
    expect(requests).toHaveLength(1)
  })
})
