import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { DisplayState, ScheduleRun } from '../../../shared/display'
import type { Schedule } from '../../../shared/schedules'
import { applyScheduleTick, evaluateSchedule, evaluatorRun, NO_SCHEDULE_TICK } from '../../../shared/schedule-tick'
import { defaultDisplayState } from '../../../server/control/commands'
import { createScheduleRunner } from '../../../server/control/runner'
import type { ScheduleRunner } from '../../../server/control/runner'
import { createDisplayControl } from '../../../server/control/service'
import type { DisplayControl } from '../../../server/control/service'
import { createEventBus } from '../../../server/events/bus'
import { migratedMemoryDb } from '../db/helpers'

// The shared tick: what the schedule says at an instant, and what that does to
// the state. The server's runner and the wall's own offline runner both use it.
// Europe/London is on GMT from 25 October, so on 28 October a wall-clock time
// is the same in UTC.

const ALL = ['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'] as const
const ZONE = 'Europe/London'
const at = (time: string) => new Date(`2026-10-28T${time}:00Z`)

const MORNING: Schedule = {
  id: 'morning',
  name: 'Morning',
  entries: [
    { days: [...ALL], from: '09:00', to: '11:00', action: { type: 'playlist', steps: [{ view: 'agenda', seconds: 300 }, { view: 'week', seconds: 300 }] } },
    { days: [...ALL], from: '11:00', to: '12:00', action: { type: 'screen_off', wake_on_presence: true } },
    { days: [...ALL], from: '13:00', to: '14:00', action: { type: 'playlist', steps: [{ view: 'custom', layout: 'kitchen', seconds: 600 }, { view: 'photo', seconds: 600, photo_feed: 'mountains' }] } },
  ],
}

const state = (changes: Partial<DisplayState> = {}): DisplayState => ({ ...defaultDisplayState(), ...changes })

describe('evaluateSchedule', () => {
  it('gives the tick that ends any run when there is no schedule', () => {
    expect(evaluateSchedule(undefined, ZONE, at('09:00'), null, [])).toEqual({ tick: NO_SCHEDULE_TICK, nextAt: null, missingLayout: null, missingScene: null })
  })

  it('shows the playlist step in force, with the window and entry end', () => {
    const { tick, nextAt, missingLayout } = evaluateSchedule(MORNING, ZONE, at('09:07'), null, ['kitchen'])

    expect(tick).toEqual({
      schedule: 'morning',
      override: null,
      entry: 0,
      window_start: '2026-10-28T09:00:00.000Z',
      entry_ends_at: '2026-10-28T11:00:00.000Z',
      kind: 'playlist',
      step: 1,
      wake_on_presence: false,
      show: { view: 'week', layout: null, photo_feed: null, scene: null },
    })
    expect(nextAt).toEqual(at('09:10'))
    expect(missingLayout).toBeNull()
  })

  it('shows nothing for a screen-off entry, and says whether presence may wake it', () => {
    const { tick, nextAt } = evaluateSchedule(MORNING, ZONE, at('11:30'), null, [])

    expect(tick).toMatchObject({ entry: 1, kind: 'screen_off', step: null, wake_on_presence: true, show: null, entry_ends_at: '2026-10-28T12:00:00.000Z' })
    expect(nextAt).toEqual(at('12:00'))
  })

  it('has no entry in a gap, and the end of the gap is the next window', () => {
    const { tick, nextAt } = evaluateSchedule(MORNING, ZONE, at('12:30'), null, [])

    expect(tick).toMatchObject({ schedule: 'morning', entry: null, window_start: null, kind: null, step: null, show: null, entry_ends_at: '2026-10-28T13:00:00.000Z' })
    expect(nextAt).toEqual(at('13:00'))
  })

  it('shows a custom step whose layout is in the library, with its layout and photo feed', () => {
    const custom = evaluateSchedule(MORNING, ZONE, at('13:05'), null, ['kitchen'])
    const photo = evaluateSchedule(MORNING, ZONE, at('13:15'), null, ['kitchen'])

    expect(custom.tick.show).toEqual({ view: 'custom', layout: 'kitchen', photo_feed: null, scene: null })
    expect(photo.tick.show).toEqual({ view: 'photo', layout: null, photo_feed: 'mountains', scene: null })
  })

  it('shows nothing for a custom step whose layout is missing, and names the layout', () => {
    const { tick, missingLayout } = evaluateSchedule(MORNING, ZONE, at('13:05'), null, ['board'])

    expect(missingLayout).toBe('kitchen')
    expect(tick).toMatchObject({ entry: 2, kind: 'playlist', step: 0, show: null })
  })

  it('reads the run only when it is this schedule\'s: a skip anchor moves the step, another schedule\'s does not', () => {
    const anchor = { window_start: '2026-10-28T09:00:00.000Z', at: '2026-10-28T09:03:00.000Z' }
    const own = run({ anchor })
    // Anchored at 09:03, the first step restarts there: 09:07 is 4 minutes in, still the first.
    expect(evaluateSchedule(MORNING, ZONE, at('09:07'), own, []).tick.step).toBe(0)
    expect(evaluateSchedule(MORNING, ZONE, at('09:07'), { ...own, id: 'other' }, []).tick.step).toBe(1)
  })

  it('looks again when a pause by hand ends', () => {
    const paused = run({ paused_by: 'manual', paused_until: '2026-10-28T09:02:00.000Z' })

    expect(evaluateSchedule(MORNING, ZONE, at('09:01'), paused, []).nextAt).toEqual(at('09:02'))
  })
})

describe('evaluatorRun', () => {
  it('is empty without a run, and turns the run\'s instants into dates', () => {
    expect(evaluatorRun(null)).toEqual({})
    expect(evaluatorRun(run({ anchor: { window_start: '2026-10-28T09:00:00.000Z', at: '2026-10-28T09:03:00.000Z' }, paused_until: '2026-10-28T09:30:00.000Z' }))).toEqual({
      anchor: { window_start: at('09:00'), at: at('09:03') },
      paused_until: at('09:30'),
    })
    expect(evaluatorRun(run())).toEqual({ anchor: null, paused_until: null })
  })
})

function run(changes: Partial<ScheduleRun> = {}): ScheduleRun {
  return { id: 'morning', entry: 0, window_start: '2026-10-28T09:00:00.000Z', entry_ends_at: '2026-10-28T11:00:00.000Z', kind: 'playlist', step: 0, photo_feed: null, wake_on_presence: false, anchor: null, paused_until: null, paused_by: null, screen_off: false, ...changes }
}

/** What the clock says at `time`, applied to `from` as the wall does. */
function apply(from: DisplayState, time: string, library: readonly string[] = ['kitchen']) {
  const now = at(time)
  return applyScheduleTick(from, evaluateSchedule(MORNING, ZONE, now, from.schedule, library).tick, now)
}

describe('applyScheduleTick', () => {
  it('only clears the run for the tick that ends any run', () => {
    const running = state({ view: 'week', schedule: run() })

    expect(applyScheduleTick(running, NO_SCHEDULE_TICK, at('09:00'))).toEqual({ ...running, schedule: null })
    const none = state()
    expect(applyScheduleTick(none, NO_SCHEDULE_TICK, at('09:00'))).toBe(none)
  })

  it('puts the step\'s view up and records the run', () => {
    const next = apply(state({ view: 'month' }), '09:06')

    expect(next.view).toBe('week')
    expect(next.schedule).toMatchObject({ id: 'morning', entry: 0, step: 1, kind: 'playlist', window_start: '2026-10-28T09:00:00.000Z', screen_off: false })
  })

  it('sets the layout for a custom step, and records a photo step\'s feed', () => {
    const custom = apply(state(), '13:05')
    const photo = apply(custom, '13:15')

    expect(custom).toMatchObject({ view: 'custom', layout: 'kitchen' })
    expect(photo.view).toBe('photo')
    expect(photo.schedule?.photo_feed).toBe('mountains')
  })

  it('leaves the view alone for a step that shows nothing', () => {
    expect(apply(state({ view: 'month' }), '13:05', ['board'])).toMatchObject({ view: 'month', schedule: { entry: 2, step: 0 } })
  })

  it('does not change the view while a share is on top', () => {
    const shared = state({ view: 'month', shared: { kind: 'photo', source: 'upload', photo: 'a.jpg', until: '2026-10-28T10:00:00.000Z' } as unknown as DisplayState['shared'] })

    expect(apply(shared, '09:06').view).toBe('month')
  })

  it('turns the screen off as a screen-off window begins, and on as it ends', () => {
    const before = apply(state(), '10:59')
    const off = apply(before, '11:00')
    const stillOff = apply(off, '11:30')
    const on = apply(stillOff, '12:00')

    expect(before.screen).toBe('on')
    expect(off).toMatchObject({ screen: 'off', schedule: { kind: 'screen_off', screen_off: true, wake_on_presence: true } })
    expect(stillOff).toEqual({ ...off, schedule: { ...off.schedule, entry_ends_at: off.schedule!.entry_ends_at } })
    expect(on).toMatchObject({ screen: 'on', schedule: { entry: null, kind: null, screen_off: false } })
  })

  it('does not turn the screen on again if someone chose it off themselves', () => {
    const own = state({ screen: 'off', schedule: run({ entry: null, window_start: null, kind: null, step: null, screen_off: false }) })

    expect(apply(own, '12:30').screen).toBe('off')
  })

  it('does not act on a window\'s edge again after a reload in the middle of it', () => {
    const off = apply(state(), '11:00')
    const woken = { ...off, screen: 'on' as const }

    expect(apply(woken, '11:20').screen).toBe('on')
  })

  it('keeps a pause by hand until its time, then lets the step show', () => {
    const paused = state({ view: 'photo', schedule: run({ paused_by: 'manual', paused_until: '2026-10-28T09:20:00.000Z' }) })

    expect(apply(paused, '09:06')).toMatchObject({ view: 'photo', schedule: { paused_by: 'manual' } })
    expect(apply(paused, '09:20')).toMatchObject({ view: 'agenda', schedule: { paused_by: null, paused_until: null } })
  })

  it('ends a pause by hand at a new window, and lets a night pause last', () => {
    const manual = state({ view: 'photo', schedule: run({ window_start: '2026-10-28T08:00:00.000Z', paused_by: 'manual', paused_until: '2026-10-28T23:00:00.000Z' }) })
    const night = state({ view: 'night', schedule: run({ paused_by: 'night', paused_until: null }) })

    expect(apply(manual, '09:06').schedule).toMatchObject({ paused_by: null })
    expect(apply(night, '09:06')).toMatchObject({ view: 'night', schedule: { paused_by: 'night' } })
  })

  it('turns the screen on at the end of a window even while paused', () => {
    const off = apply(state(), '11:00')
    const paused = { ...off, schedule: { ...off.schedule!, paused_by: 'night' as const } }

    expect(apply(paused, '12:00').screen).toBe('on')
  })
})

// The server's runner and the wall's offline runner (evaluateSchedule then
// applyScheduleTick) must reach the same state at every instant.
describe('agreement with the server\'s steps', () => {
  const runners: ScheduleRunner[] = []
  const controls: DisplayControl[] = []

  beforeEach(() => {
    vi.useFakeTimers({ now: at('08:00') })
  })

  afterEach(() => {
    for (const runner of runners.splice(0)) runner.stop()
    for (const control of controls.splice(0)) control.stop()
    vi.useRealTimers()
  })

  function server(known: readonly string[]) {
    const handle = migratedMemoryDb()
    const log = { info: vi.fn(), warn: vi.fn(), error: vi.fn() }
    const wired: { runner?: ScheduleRunner } = {}
    const control = createDisplayControl({
      db: handle.db,
      displays: [{ id: 'hallway', month_return_minutes: 15, week_start: 'monday' }],
      timeZone: ZONE,
      layouts: known.map(id => ({ id, name: id, components: ['week'], photo_feed: null })),
      bus: createEventBus(),
      refresh: () => Promise.resolve([]),
      nextStepAnchor: displayId => wired.runner?.nextStepAnchor(displayId) ?? null,
      log,
    })
    controls.push(control)
    const runner = createScheduleRunner({ displays: () => [{ id: 'hallway', schedule: 'morning' }], schedules: () => [MORNING], layoutIds: () => known, timeZone: ZONE, control, log })
    wired.runner = runner
    runners.push(runner)
    return control
  }

  it.each([[['kitchen']], [[]]])('reaches the same state at each instant of a day, with the layouts %j', (known) => {
    const control = server(known)
    const instants = ['08:00', '09:00', '09:04', '09:05', '09:10', '10:55', '11:00', '11:59', '12:00', '12:30', '13:00', '13:09', '13:10', '13:20', '14:00', '15:00']
    // The wall takes over from the server's state at 09:00, then looks at the clock every minute, as a runner that is never late would.
    let wall: DisplayState | null = null
    let checked = 0
    for (let minute = 8 * 60; minute <= 15 * 60; minute++) {
      const time = `${String(Math.floor(minute / 60)).padStart(2, '0')}:${String(minute % 60).padStart(2, '0')}`
      vi.advanceTimersByTime(at(time).getTime() - Date.now())
      if (time === '09:00') wall = structuredClone(control.getState('hallway'))
      if (wall === null) continue
      wall = apply(wall, time, known)
      if (instants.includes(time)) {
        // `last_calendar_view` is the server's own bookkeeping for the photo toggle (commands.ts), which the wall's tick does not keep.
        expect({ ...wall, last_calendar_view: null }, time).toEqual({ ...control.getState('hallway'), last_calendar_view: null })
        checked++
      }
    }
    expect(checked).toBe(instants.length - 1)
  })
})
