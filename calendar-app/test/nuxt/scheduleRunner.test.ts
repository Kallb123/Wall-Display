import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { effectScope, nextTick, ref } from 'vue'
import type { Ref } from 'vue'
import { OFFLINE_SCHEDULE_MAX_WAIT_MS, useScheduleRunner } from '~/composables/useScheduleRunner'
import { displayStateSchema } from '../../shared/display'
import type { DisplayState, ScheduleRun } from '../../shared/display'
import type { Schedule } from '../../shared/schedules'

// The wall's own schedule runner while the socket is not open (schedules P.6).
// The clock is the fake timers' clock. Europe/London is on GMT from 25 October,
// so on 28 October a wall-clock time is the same in UTC.

const MINUTE = 60_000
const ALL = ['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'] as const
const at = (time: string) => new Date(`2026-10-28T${time}:00Z`)
const goTo = (time: string) => vi.advanceTimersByTime(at(time).getTime() - Date.now())

const MORNING: Schedule = {
  id: 'morning',
  name: 'Morning',
  overrides: [],
  entries: [
    { days: [...ALL], from: '09:00', to: '11:00', action: { type: 'playlist', steps: [{ view: 'agenda', seconds: 300 }, { view: 'week', seconds: 300 }] } },
    { days: [...ALL], from: '11:00', to: '12:00', action: { type: 'screen_off', wake_on_presence: false } },
  ],
}
const SATURDAYS: Schedule = { id: 'weekend', name: 'Weekend', overrides: [], entries: [{ days: ['sat'], from: '09:00', to: '10:00', action: { type: 'screen_off', wake_on_presence: false } }] }

function runOf(changes: Partial<ScheduleRun> = {}): ScheduleRun {
  return { id: 'morning', override: null, entry: 0, window_start: '2026-10-28T09:00:00.000Z', entry_ends_at: '2026-10-28T11:00:00.000Z', kind: 'playlist', step: 0, photo_feed: null, wake_on_presence: false, anchor: null, paused_until: null, paused_by: null, screen_off: false, scene: null, ...changes }
}

const stateOf = (changes: Partial<DisplayState> = {}): DisplayState => displayStateSchema.parse({ view: 'month', ...changes })

interface Setup {
  state: Ref<DisplayState>
  active: Ref<boolean>
  schedules: Ref<Schedule[]>
  timeZone: Ref<string | null>
  layoutIds: Ref<string[]>
  overrideDays: Ref<Record<string, readonly string[]>>
  sceneIds: Ref<string[] | undefined>
  stop: () => void
}

const scopes: (() => void)[] = []

function setup(initial: Partial<DisplayState> = { schedule: runOf() }, options: { active?: boolean, schedules?: Schedule[], timeZone?: string | null, overrideDays?: Record<string, readonly string[]>, sceneIds?: string[] } = {}): Setup {
  const state = ref(stateOf(initial)) as Ref<DisplayState>
  const active = ref(options.active ?? true)
  const schedules = ref(options.schedules ?? [MORNING])
  const timeZone = ref<string | null>(options.timeZone === undefined ? 'Europe/London' : options.timeZone)
  const layoutIds = ref<string[]>([])
  const overrideDays = ref<Record<string, readonly string[]>>(options.overrideDays ?? {})
  const sceneIds = ref<string[] | undefined>(options.sceneIds)
  const scope = effectScope()
  scope.run(() => useScheduleRunner(state, { active: () => active.value, schedules: () => schedules.value, timeZone: () => timeZone.value, layoutIds: () => layoutIds.value, overrideDays: () => overrideDays.value, sceneIds: () => sceneIds.value }))
  scopes.push(() => scope.stop())
  return { state, active, schedules, timeZone, layoutIds, overrideDays, sceneIds, stop: () => scope.stop() }
}

beforeEach(() => {
  vi.useFakeTimers({ now: at('09:00') })
})

afterEach(() => {
  for (const stop of scopes.splice(0)) stop()
  vi.useRealTimers()
  vi.restoreAllMocks()
})

describe('taking over', () => {
  it('moves the state to the step in force as soon as the socket is not open', () => {
    vi.setSystemTime(at('09:07'))
    const { state } = setup({ view: 'month', schedule: runOf({ step: 0 }) })

    expect(state.value).toMatchObject({ view: 'week', schedule: { id: 'morning', entry: 0, step: 1, kind: 'playlist' } })
  })

  it('advances at each step boundary and again at the window edge', () => {
    const { state } = setup()

    expect(state.value.view).toBe('agenda')
    goTo('09:04')
    expect(state.value).toMatchObject({ view: 'agenda', schedule: { step: 0 } })
    goTo('09:05')
    expect(state.value).toMatchObject({ view: 'week', schedule: { step: 1 } })
    goTo('09:10')
    expect(state.value).toMatchObject({ view: 'agenda', schedule: { step: 0 } })
    goTo('10:55')
    expect(state.value).toMatchObject({ view: 'week', schedule: { step: 1 } })
  })

  it('turns the screen off at a screen-off entry and on again at its end', () => {
    const { state } = setup()

    goTo('10:59')
    expect(state.value.screen).toBe('on')
    goTo('11:00')
    expect(state.value).toMatchObject({ screen: 'off', schedule: { kind: 'screen_off', screen_off: true, entry: 1 } })
    goTo('11:59')
    expect(state.value.screen).toBe('off')
    goTo('12:00')
    expect(state.value).toMatchObject({ screen: 'on', schedule: { entry: null, kind: null, screen_off: false } })
  })

  it('keeps one timer at a time, and none once stopped', () => {
    const { stop } = setup()
    expect(vi.getTimerCount()).toBe(1)

    for (const time of ['09:05', '09:10', '11:00', '12:00']) {
      goTo(time)
      expect(vi.getTimerCount(), time).toBe(1)
    }
    stop()
    expect(vi.getTimerCount()).toBe(0)
  })

  it('looks at the clock at least once a minute, so a clock that jumps is caught', () => {
    const { state } = setup({ schedule: runOf({ id: 'weekend' }) }, { schedules: [SATURDAYS] })
    expect(OFFLINE_SCHEDULE_MAX_WAIT_MS).toBe(MINUTE)
    const spy = vi.spyOn(globalThis, 'setTimeout')

    // The next change is days away (a Saturday-only schedule on a Wednesday), but it still looks again in a minute.
    vi.advanceTimersByTime(MINUTE - 1)
    expect(spy).not.toHaveBeenCalled()
    vi.advanceTimersByTime(1)
    expect(spy).toHaveBeenCalledTimes(1)
    expect(spy.mock.calls[0]![1]).toBe(MINUTE)
    expect(state.value.schedule).toMatchObject({ id: 'weekend', entry: null })
  })

  it('catches a clock that jumps past a boundary within a minute', () => {
    const { state } = setup()

    vi.setSystemTime(at('09:20'))
    vi.advanceTimersByTime(MINUTE)

    expect(state.value.schedule).toMatchObject({ step: 0 })
    vi.setSystemTime(at('11:30'))
    vi.advanceTimersByTime(MINUTE)
    expect(state.value).toMatchObject({ screen: 'off', schedule: { kind: 'screen_off' } })
  })

  it('takes over when the socket closes after the wall was following the server', async () => {
    const { state, active } = setup({ view: 'photo', schedule: runOf({ step: 0 }) }, { active: false })

    goTo('09:05')
    expect(state.value.view).toBe('photo')
    active.value = true
    await nextTick()

    expect(state.value).toMatchObject({ view: 'week', schedule: { step: 1 } })
  })

  it('looks again at once for a new library, a new time zone, a new layout list or another run', async () => {
    const { state, schedules, timeZone, layoutIds } = setup({ schedule: runOf({ id: 'custom-one' }) }, { schedules: [] })
    expect(state.value.view).toBe('month')

    schedules.value = [{ id: 'custom-one', name: 'One', overrides: [], entries: [{ days: [...ALL], from: '08:00', to: '20:00', action: { type: 'playlist', steps: [{ view: 'custom', layout: 'kitchen', seconds: 600 }] } }] }]
    await nextTick()
    // The layout is not known, so the step shows nothing.
    expect(state.value.view).toBe('month')

    layoutIds.value = ['kitchen']
    await nextTick()
    expect(state.value).toMatchObject({ view: 'custom', layout: 'kitchen' })

    timeZone.value = null
    state.value = { ...state.value, view: 'week' }
    await nextTick()
    expect(state.value.view).toBe('week')
  })

  it('shows the step that is due when the run is replaced by another schedule\'s', async () => {
    const other: Schedule = { id: 'photos', name: 'Photos', overrides: [], entries: [{ days: [...ALL], from: '08:00', to: '20:00', action: { type: 'playlist', steps: [{ view: 'photo', seconds: 600, photo_feed: 'mountains' }] } }] }
    const { state } = setup(undefined, { schedules: [MORNING, other] })
    expect(state.value.view).toBe('agenda')

    state.value = { ...state.value, schedule: runOf({ id: 'photos' }) }
    await nextTick()

    expect(state.value).toMatchObject({ view: 'photo', schedule: { id: 'photos', photo_feed: 'mountains' } })
  })
})

describe('handing back', () => {
  it('stops changing the state and clears its timer when the socket opens', async () => {
    const { state, active } = setup()
    goTo('09:05')
    expect(state.value.view).toBe('week')

    active.value = false
    await nextTick()

    expect(vi.getTimerCount()).toBe(0)
    goTo('09:10')
    goTo('11:00')
    expect(state.value).toMatchObject({ view: 'week', screen: 'on', schedule: { step: 1 } })
  })

  it('keeps the state the server set while the socket is open', async () => {
    const { state, active } = setup()
    active.value = false
    await nextTick()

    state.value = stateOf({ view: 'photo', screen: 'on', schedule: runOf({ step: 0, paused_by: 'manual', paused_until: '2026-10-28T09:30:00.000Z' }) })
    await nextTick()
    goTo('09:20')

    expect(state.value).toMatchObject({ view: 'photo', schedule: { paused_by: 'manual' } })
    expect(vi.getTimerCount()).toBe(0)
  })

  it('does nothing at all when the page is gone', () => {
    const { state, stop } = setup()
    stop()

    goTo('09:05')

    expect(state.value.view).toBe('agenda')
    expect(vi.getTimerCount()).toBe(0)
  })

  it('does nothing while it is not active to begin with', () => {
    const { state } = setup({ view: 'month', schedule: runOf() }, { active: false })

    goTo('09:05')

    expect(state.value.view).toBe('month')
    expect(vi.getTimerCount()).toBe(0)
  })
})

describe('leaving the state alone', () => {
  it('without a run', () => {
    const { state } = setup({ view: 'month', schedule: null })
    const before = state.value

    goTo('09:05')

    expect(state.value).toBe(before)
  })

  it('with a run whose schedule is not in the library', () => {
    const { state } = setup({ view: 'month', schedule: runOf({ id: 'ghost' }) })
    const before = state.value

    goTo('09:05')

    expect(state.value).toBe(before)
  })

  it('with a cache from before the library was kept (no schedules)', () => {
    const { state } = setup({ view: 'month', schedule: runOf() }, { schedules: [] })
    const before = state.value

    goTo('10:00')

    expect(state.value).toBe(before)
  })

  it('without a time zone, and then runs once there is one', async () => {
    const { state, timeZone } = setup({ view: 'month', schedule: runOf() }, { timeZone: null })
    const before = state.value
    goTo('09:05')
    expect(state.value).toBe(before)

    timeZone.value = 'Europe/London'
    await nextTick()

    expect(state.value).toMatchObject({ view: 'week', schedule: { step: 1 } })
  })

  it('and says so, without throwing, for a time zone that does not exist', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})

    const { state } = setup({ view: 'month', schedule: runOf() }, { timeZone: 'Not/AZone' })

    expect(state.value.view).toBe('month')
    expect(warn).toHaveBeenCalledWith('[schedule] could not run the schedule offline:', expect.anything())
    expect(vi.getTimerCount()).toBe(1)
  })
})

describe('a pause by hand', () => {
  it('holds the view until it ends offline, then the step due shows', () => {
    const paused = runOf({ paused_by: 'manual', paused_until: '2026-10-28T09:30:00.000Z' })
    const { state } = setup({ view: 'photo', schedule: paused })

    expect(state.value.view).toBe('photo')
    goTo('09:29')
    expect(state.value).toMatchObject({ view: 'photo', schedule: { paused_by: 'manual' } })
    goTo('09:30')
    // 30 minutes into the cycle: 1800 s mod 600 s = 0, the first step.
    expect(state.value).toMatchObject({ view: 'agenda', schedule: { paused_by: null, paused_until: null, step: 0 } })
  })

  it('also ends at the next entry', () => {
    const paused = runOf({ paused_by: 'manual', paused_until: '2026-10-28T12:30:00.000Z' })
    const { state } = setup({ view: 'photo', schedule: paused })

    goTo('10:59')
    expect(state.value).toMatchObject({ view: 'photo', screen: 'on' })
    goTo('11:00')
    expect(state.value).toMatchObject({ screen: 'off', schedule: { kind: 'screen_off', paused_by: null, screen_off: true } })
  })
})

describe('date overrides', () => {
  // Wednesday 28 October 2026. The week shows the agenda and the week alternately from 09:00; the override replaces the day with the photo frame.
  const BIRTHDAY: Schedule = {
    ...MORNING,
    overrides: [{
      id: 'birthdays',
      name: 'Birthdays',
      dates: { type: 'special_day', scene: 'birthday' },
      mode: 'replace_day',
      entries: [{ from: '08:00', to: '10:30', action: { type: 'playlist', steps: [{ view: 'photo', seconds: 600 }] } }],
    }],
  }

  it('shows the override on a day the server resolved, with no server', () => {
    const { state } = setup({ view: 'month', schedule: runOf() }, { schedules: [BIRTHDAY], overrideDays: { birthdays: ['2026-10-28'] } })

    expect(state.value).toMatchObject({ view: 'photo', schedule: { id: 'morning', override: 'birthdays', entry: 0 } })
  })

  it('shows the week when the day is not one of the override\'s', () => {
    const { state } = setup({ view: 'month', schedule: runOf() }, { schedules: [BIRTHDAY], overrideDays: { birthdays: ['2026-10-29'] } })

    expect(state.value).toMatchObject({ view: 'agenda', schedule: { override: null, entry: 0 } })
  })

  it('looks again at once when the override days change', async () => {
    const { state, overrideDays } = setup({ view: 'month', schedule: runOf() }, { schedules: [BIRTHDAY] })
    expect(state.value.view).toBe('agenda')

    overrideDays.value = { birthdays: ['2026-10-28'] }
    await nextTick()
    expect(state.value).toMatchObject({ view: 'photo', schedule: { override: 'birthdays' } })

    // The override's window is over at 10:30, and the replaced week has nothing after it: a gap.
    goTo('10:30')
    expect(state.value.schedule).toMatchObject({ override: null, entry: null })
  })
})

describe('scene steps', () => {
  const SCENE_SCHEDULE: Schedule = {
    id: 'morning',
    name: 'Morning',
    overrides: [],
    entries: [{ days: [...ALL], from: '09:00', to: '11:00', action: { type: 'playlist', steps: [{ view: 'scene', scene: 'christmas', seconds: 300 }, { view: 'agenda', seconds: 300 }] } }],
  }

  it('shows the scene on the month while it is among the looks', () => {
    const { state } = setup({ view: 'agenda', schedule: runOf() }, { schedules: [SCENE_SCHEDULE], sceneIds: ['christmas'] })

    expect(state.value).toMatchObject({ view: 'month', schedule: { step: 0, scene: 'christmas' } })
  })

  it('shows every scene when no looks were ever received', () => {
    const { state } = setup({ view: 'agenda', schedule: runOf() }, { schedules: [SCENE_SCHEDULE] })

    expect(state.value).toMatchObject({ view: 'month', schedule: { scene: 'christmas' } })
  })

  it('skips a scene that is not in the looks', () => {
    const { state } = setup({ view: 'agenda', schedule: runOf() }, { schedules: [SCENE_SCHEDULE], sceneIds: ['birthday'] })

    expect(state.value.schedule?.scene ?? null).toBeNull()
    expect(state.value.view).not.toBe('month')
  })
})
