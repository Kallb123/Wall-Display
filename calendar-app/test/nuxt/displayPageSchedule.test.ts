import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises } from '@vue/test-utils'
import { mockNuxtImport, mountSuspended } from '@nuxt/test-utils/runtime'
import DisplayPage from '~/pages/display.vue'
import { displayStateSchema } from '../../shared/display'
import type { DisplayState, ScheduleRun } from '../../shared/display'
import type { Schedule } from '../../shared/schedules'
import type { SpecialDaysResolution } from '../../shared/special-days'

// The wall running its own schedule while the socket is not open (schedules
// P.6), through the page: the cache holds the state and the schedule library,
// the server is out of reach, and the clock moves the wall on. When the socket
// opens, the server's state wins. The server is pretended as in displayPage.test.ts.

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
  open() {
    this.onopen?.()
  }

  push(message: unknown) {
    this.onmessage?.({ data: JSON.stringify(message) })
  }
}

// Wednesday 28 October 2026, 09:00 in London (on GMT since the 25th).
const NOW = new Date('2026-10-28T09:00:00Z')
const MINUTE = 60_000
const ALL = ['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'] as const

const MORNING: Schedule = {
  id: 'morning',
  name: 'Morning',
  overrides: [],
  entries: [
    { days: [...ALL], from: '09:00', to: '11:00', action: { type: 'playlist', steps: [{ view: 'agenda', seconds: 300 }, { view: 'week', seconds: 300 }] } },
    { days: [...ALL], from: '11:00', to: '12:00', action: { type: 'screen_off', wake_on_presence: false } },
  ],
}

const run: ScheduleRun = { id: 'morning', override: null, entry: 0, window_start: '2026-10-28T09:00:00.000Z', entry_ends_at: '2026-10-28T11:00:00.000Z', kind: 'playlist', step: 0, photo_feed: null, wake_on_presence: false, anchor: null, paused_until: null, paused_by: null, screen_off: false, scene: null }
const state = (changes: Partial<DisplayState> = {}): DisplayState => displayStateSchema.parse({ view: 'agenda', schedule: run, ...changes })

const settings = { id: 'hallway', name: 'Hallway', theme: 'light', highlight_font: 'caprasimo', style: 'soft', styles: { month: 'soft', week: 'soft', week_parts: 'soft', agenda: 'soft', days: 'soft', today: 'soft', stars: 'soft' }, week_start: 'monday', timezone: 'Europe/London' }

const mounted: { unmount: () => void }[] = []

/** Opens the wall with a cache from before the server went away, and a server that does not answer. */
async function openOffline(cache: Record<string, unknown> = {}) {
  localStorage.setItem('wallcal:display:hallway', JSON.stringify({ settings, state: state(), events: [], weather: null, special_days: null, schedules: [MORNING], saved_at: NOW.toISOString(), ...cache }))
  fetchMock.mockRejectedValue(new Error('offline'))
  const wrapper = await mountSuspended(DisplayPage, { route: '/display?id=hallway' })
  mounted.push(wrapper)
  await flushPromises()
  // Mounting waits on setTimeout, so it is not faked until now. The wall's timer was armed with the real one, so a library arriving (the cache's own, again) has the runner look again and arm one on the fake clock.
  vi.useFakeTimers({ toFake: ['Date', 'setInterval', 'clearInterval', 'setTimeout', 'clearTimeout'], now: Date.now() })
  const socket = FakeSocket.all.at(-1)!
  socket.push({ type: 'schedules.updated', schedules: 'schedules' in cache ? cache.schedules ?? [] : [MORNING] })
  await flushPromises()
  return {
    wrapper,
    socket,
    shown: () => (['agenda', 'week', 'month', 'night'] as const).filter(view => wrapper.find(`[data-testid="${view}-view"]`).exists()),
    advance: async (ms: number) => {
      await vi.advanceTimersByTimeAsync(ms)
      await flushPromises()
    },
    send: async (message: unknown) => {
      socket.push(message)
      await flushPromises()
    },
  }
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date', 'setInterval', 'clearInterval'], now: NOW })
  FakeSocket.all = []
  vi.stubGlobal('WebSocket', FakeSocket)
  localStorage.clear()
})

afterEach(() => {
  for (const wrapper of mounted.splice(0)) wrapper.unmount()
  vi.useRealTimers()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

describe('the wall with the server out of reach', () => {
  it('shows the cached step, and moves on at the step boundary by itself', async () => {
    const wall = await openOffline()

    expect(wall.shown()).toEqual(['agenda'])
    await wall.advance(4 * MINUTE)
    expect(wall.shown()).toEqual(['agenda'])
    await wall.advance(MINUTE)
    expect(wall.shown()).toEqual(['week'])
    await wall.advance(5 * MINUTE)
    expect(wall.shown()).toEqual(['agenda'])
  })

  it('catches up when the cache is older than the clock', async () => {
    vi.setSystemTime(new Date('2026-10-28T09:07:00Z'))
    const wall = await openOffline()
    await wall.advance(1000)

    expect(wall.shown()).toEqual(['week'])
  })

  it('does not move when the cache holds no schedule library (an entry from before P.6)', async () => {
    const wall = await openOffline({ schedules: undefined })

    await wall.advance(6 * MINUTE)

    expect(wall.shown()).toEqual(['agenda'])
  })

  it('does not move when the cached state runs no schedule', async () => {
    const wall = await openOffline({ state: state({ schedule: null }) })

    await wall.advance(6 * MINUTE)

    expect(wall.shown()).toEqual(['agenda'])
  })

  it('runs it also when the socket opened and then closed', async () => {
    const wall = await openOffline()
    wall.socket.open()
    await flushPromises()
    wall.socket.onclose?.()
    await wall.advance(5 * MINUTE)

    expect(wall.shown()).toEqual(['week'])
  })
})

describe('the server comes back', () => {
  it('has its state win over what the wall worked out, and the wall stops running the schedule', async () => {
    const wall = await openOffline()
    await wall.advance(5 * MINUTE)
    expect(wall.shown()).toEqual(['week'])

    wall.socket.open()
    await wall.send({ type: 'state.updated', display_id: 'hallway', state: state({ view: 'month', schedule: { ...run, paused_by: 'manual', paused_until: '2026-10-28T09:30:00.000Z' } }) })
    expect(wall.shown()).toEqual(['month'])

    // Past the next step boundary, with the socket open: the server decides, so nothing moves.
    await wall.advance(10 * MINUTE)
    expect(wall.shown()).toEqual(['month'])
  })

  it('keeps the library the server sends, for the next time it is out of reach', async () => {
    const wall = await openOffline({ schedules: [] })
    await wall.advance(6 * MINUTE)
    expect(wall.shown()).toEqual(['agenda'])

    wall.socket.open()
    await wall.send({ type: 'schedules.updated', schedules: [MORNING] })

    expect(JSON.parse(localStorage.getItem('wallcal:display:hallway')!).schedules).toEqual([MORNING])
    wall.socket.onclose?.()
    await wall.advance(1000)
    // The schedule is known now, and 09:06 is in the second step.
    expect(wall.shown()).toEqual(['week'])
  })
})

// A scene step (schedules P.10): the scene's takeover as a preview shows it, without the badge.
describe('a scene step', () => {
  const look: SpecialDaysResolution = {
    today: '2026-12-25',
    from: '2026-11-25',
    to: '2027-02-06',
    current: { id: 'christmas', name: 'Christmas', person: null },
    tiles: [],
    tomorrow_art: [],
    takeover: { id: 'christmas', name: 'Christmas', date: '2026-12-25', greeting: 'Merry Christmas', palette: 'frost', animation: null, full_art: 'snow.webp', extra_art: null, full_art_portrait: 'snow-tall.webp', backdrop_art: null, backdrop_art_portrait: null, extra_art_portrait: null, person: null },
  }
  const WITH_SCENE: Schedule = { ...MORNING, entries: [{ days: [...ALL], from: '09:00', to: '11:00', action: { type: 'playlist', steps: [{ view: 'scene', scene: 'christmas', seconds: 300 }, { view: 'agenda', seconds: 300 }] } }] }
  const SCENES = { christmas: { name: 'Christmas', special_days: look } }
  const sceneState = (changes: Partial<DisplayState> = {}) => state({ view: 'month', schedule: { ...run, scene: 'christmas' }, ...changes })
  const stage = (wall: Awaited<ReturnType<typeof openOffline>>) => wall.wrapper.find('[data-testid="stage"]')

  it('shows the look\'s takeover, with no preview badge and data-scene-step', async () => {
    const wall = await openOffline({ state: sceneState(), scene_looks: SCENES, schedules: [WITH_SCENE] })

    expect(stage(wall).attributes('data-scene-step')).toBe('true')
    expect(stage(wall).attributes('data-preview')).toBeUndefined()
    expect(stage(wall).attributes('data-palette')).toBe('frost')
    expect(wall.wrapper.find('[data-testid="preview-badge"]').exists()).toBe(false)
    expect(wall.wrapper.find('[data-testid="takeover-full"]').attributes('src')).toBe('/special-days/snow.webp')
    // The month is the scene's date's, not today's.
    expect(wall.wrapper.find('[data-testid="month-title"]').text()).toBe('December 2026')
  })

  it('lets a real preview win, with its badge', async () => {
    const wall = await openOffline({ state: sceneState({ preview: { scene: 'other', until: '2026-10-28T09:30:00.000Z' } }), scene_looks: SCENES, schedules: [WITH_SCENE] })

    expect(stage(wall).attributes('data-scene-step')).toBeUndefined()
    expect(stage(wall).attributes('data-preview')).toBe('true')
    expect(wall.wrapper.find('[data-testid="preview-badge"]').exists()).toBe(true)
  })

  it('shows no scene while the run is paused', async () => {
    const paused = { ...run, scene: 'christmas', paused_by: 'manual' as const, paused_until: '2026-10-28T09:30:00.000Z' }
    const wall = await openOffline({ state: sceneState({ schedule: paused }), scene_looks: SCENES, schedules: [WITH_SCENE] })

    expect(stage(wall).attributes('data-scene-step')).toBeUndefined()
    expect(wall.wrapper.find('[data-testid="takeover-full"]').exists()).toBe(false)
  })

  it('shows the normal wall when the look is not known', async () => {
    const wall = await openOffline({ state: sceneState(), schedules: [WITH_SCENE] })

    expect(stage(wall).attributes('data-scene-step')).toBeUndefined()
    expect(wall.wrapper.find('[data-testid="takeover-full"]').exists()).toBe(false)
  })

  it('takes the looks from schedules.updated, and keeps them in the cache', async () => {
    const wall = await openOffline({ state: sceneState(), schedules: [WITH_SCENE] })
    wall.socket.open()
    await wall.send({ type: 'schedules.updated', schedules: [WITH_SCENE], scene_looks: { ...SCENES, bad: { name: 'Bad', special_days: { nonsense: true } } } })

    expect(stage(wall).attributes('data-scene-step')).toBe('true')
    expect(Object.keys(JSON.parse(localStorage.getItem('wallcal:display:hallway')!).scene_looks)).toEqual(['christmas'])
  })
})
