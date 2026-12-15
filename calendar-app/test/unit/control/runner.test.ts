import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { commandSchema } from '../../../shared/display'
import type { Schedule } from '../../../shared/schedules'
import { createScheduleRunner } from '../../../server/control/runner'
import type { ScheduleRunner } from '../../../server/control/runner'
import { createDisplayControl, MAX_TIMER_MS } from '../../../server/control/service'
import type { DisplayControl } from '../../../server/control/service'
import { createEventBus } from '../../../server/events/bus'
import { migratedMemoryDb } from '../db/helpers'

// The schedule runner with a real control (an in-memory database and a real
// bus) and fake timers. The clock is the fake timers' clock. Europe/London is
// on GMT from 25 October, so on 28 October a wall-clock time is the same in UTC.

const MINUTE = 60_000
const HOUR = 60 * MINUTE
const ALL = ['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'] as const
/** Wed 28 Oct 2026, 09:00. */
const START = new Date('2026-10-28T09:00:00Z')
const at = (time: string) => new Date(`2026-10-28T${time}:00Z`)

const MORNING: Schedule = {
  id: 'morning',
  name: 'Morning',
  entries: [
    // 09:00 to 11:00: the agenda for 5 minutes, then the week for 5, round again.
    { days: [...ALL], from: '09:00', to: '11:00', action: { type: 'playlist', steps: [{ view: 'agenda', seconds: 300 }, { view: 'week', seconds: 300 }] } },
    // 11:00 to 12:00: the screen is off.
    { days: [...ALL], from: '11:00', to: '12:00', action: { type: 'screen_off', wake_on_presence: false } },
  ],
  overrides: [],
}

const PHOTOS: Schedule = {
  id: 'photos',
  name: 'Photos',
  entries: [{ days: [...ALL], from: '08:00', to: '20:00', action: { type: 'playlist', steps: [{ view: 'photo', seconds: 600, photo_feed: 'mountains' }] } }],
  overrides: [],
}

const runners: ScheduleRunner[] = []
const controls: DisplayControl[] = []

beforeEach(() => {
  vi.useFakeTimers({ now: START })
})

afterEach(() => {
  for (const runner of runners.splice(0)) runner.stop()
  for (const control of controls.splice(0)) control.stop()
  vi.useRealTimers()
})

interface Options {
  library?: Schedule[]
  chosen?: string | null
  layouts?: string[]
  scenes?: string[]
  overrideDays?: Record<string, Record<string, string[]>>
}

function setup(options: Options = {}) {
  const handle = migratedMemoryDb()
  const bus = createEventBus()
  const log = { info: vi.fn(), warn: vi.fn(), error: vi.fn() }
  const mutable = { library: options.library ?? [MORNING, PHOTOS], chosen: options.chosen === undefined ? 'morning' : options.chosen, layouts: options.layouts ?? ['kitchen'], scenes: options.scenes ?? ['birthday'], overrideDays: options.overrideDays ?? {} }
  const wired: { runner?: ScheduleRunner } = {}
  const control = createDisplayControl({
    db: handle.db,
    displays: [{ id: 'hallway', month_return_minutes: 15, week_start: 'monday' }],
    timeZone: 'Europe/London',
    bus,
    refresh: () => Promise.resolve([]),
    nextStepAnchor: displayId => wired.runner?.nextStepAnchor(displayId) ?? null,
    scheduleExists: id => mutable.library.some(schedule => schedule.id === id),
    chooseSchedule: (_displayId, id) => { mutable.chosen = id },
    log,
  })
  controls.push(control)
  const start = () => {
    const created = createScheduleRunner({
      displays: () => [{ id: 'hallway', schedule: mutable.chosen }],
      schedules: () => mutable.library,
      layoutIds: () => mutable.layouts,
      sceneIds: () => mutable.scenes,
      overrideDays: schedule => mutable.overrideDays[schedule.id] ?? {},
      timeZone: 'Europe/London',
      control,
      log,
    })
    runners.push(created)
    return created
  }
  const runner = start()
  wired.runner = runner
  const state = () => control.getState('hallway')
  return { control, runner, start, mutable, log, state }
}

const MS = (time: string) => at(time).getTime() - START.getTime()
const goTo = (time: string) => vi.advanceTimersByTime(at(time).getTime() - Date.now())

describe('ticks', () => {
  it('ticks at the start, showing the step in force', () => {
    const { state } = setup()

    expect(state()).toMatchObject({ view: 'agenda', schedule: { id: 'morning', entry: 0, step: 0, kind: 'playlist', window_start: '2026-10-28T09:00:00.000Z', entry_ends_at: '2026-10-28T11:00:00.000Z' } })
  })

  it('ticks at each step change, and again at the window edge', () => {
    const { state } = setup()

    goTo('09:04')
    expect(state()).toMatchObject({ view: 'agenda', schedule: { step: 0 } })
    goTo('09:05')
    expect(state()).toMatchObject({ view: 'week', schedule: { step: 1 } })
    goTo('09:10')
    expect(state()).toMatchObject({ view: 'agenda', schedule: { step: 0 } })
    goTo('10:55')
    expect(state()).toMatchObject({ view: 'week', schedule: { step: 1 } })
  })

  it('turns the screen off at the edge of a screen-off window, and on again when it ends', () => {
    const { state } = setup()

    goTo('10:59')
    expect(state().screen).toBe('on')
    goTo('11:00')
    expect(state()).toMatchObject({ screen: 'off', schedule: { kind: 'screen_off', screen_off: true, entry: 1 } })
    goTo('11:59')
    expect(state().screen).toBe('off')
    goTo('12:00')
    expect(state()).toMatchObject({ screen: 'on', schedule: { entry: null, kind: null, screen_off: false } })
  })

  it('is in a gap after the last entry, and the view is left as it was', () => {
    const { state } = setup()

    goTo('12:30')

    expect(state().view).toBe('week')
    expect(state().schedule).toMatchObject({ entry: null, window_start: null, kind: null, step: null })
  })

  it('ticks once at the start and no more until something changes', () => {
    const { control } = setup()
    const spy = vi.spyOn(control, 'applyCommand')

    vi.advanceTimersByTime(4 * MINUTE)

    expect(spy).not.toHaveBeenCalled()
    vi.advanceTimersByTime(MINUTE)
    expect(spy).toHaveBeenCalledTimes(1)
  })
})

describe('the timer', () => {
  it('is re-armed after each tick: one timer, always', () => {
    const { control } = setup()
    const before = vi.getTimerCount()
    expect(before).toBeGreaterThan(0)

    for (const time of ['09:05', '09:10', '09:15', '11:00', '12:00']) {
      goTo(time)
      expect(vi.getTimerCount(), time).toBe(before)
    }
    expect(control.getState('hallway').schedule).not.toBeNull()
  })

  it('is capped at the control\'s longest timer when nothing changes for longer', () => {
    // Only on Saturdays: the next change is days away.
    const saturdays: Schedule = { id: 'weekend', name: 'Weekend', entries: [{ days: ['sat'], from: '09:00', to: '10:00', action: { type: 'screen_off', wake_on_presence: false } }] }
    const { control } = setup({ library: [saturdays], chosen: 'weekend' })
    const spy = vi.spyOn(control, 'applyCommand')

    vi.advanceTimersByTime(MAX_TIMER_MS - 1)
    expect(spy).not.toHaveBeenCalled()
    vi.advanceTimersByTime(1)
    expect(spy).toHaveBeenCalledTimes(1)
    vi.advanceTimersByTime(MAX_TIMER_MS)
    expect(spy).toHaveBeenCalledTimes(2)
  })

  it('looks again in a day for a schedule with no entries', () => {
    const { control, state } = setup({ library: [{ id: 'empty', name: 'Empty', entries: [] }], chosen: 'empty' })
    const spy = vi.spyOn(control, 'applyCommand')

    expect(state().schedule).toMatchObject({ id: 'empty', entry: null, entry_ends_at: null })
    vi.advanceTimersByTime(MAX_TIMER_MS)

    expect(spy).toHaveBeenCalledTimes(1)
  })

  it('is re-armed for when a pause ends', () => {
    const { control, state } = setup()
    control.applyCommand('hallway', { type: 'set_view', view: 'photo' })
    expect(state().schedule?.paused_until).toBe(at('09:30').toISOString())

    goTo('09:29')
    expect(state().view).toBe('photo')
    goTo('09:30')
    // 30 minutes into the cycle: 1800 s mod 600 s = 0, the first step.
    expect(state()).toMatchObject({ view: 'agenda', schedule: { paused_by: null, paused_until: null } })
  })

  it('stops with the runner: no more ticks and no timers', () => {
    const { control, runner } = setup()
    const spy = vi.spyOn(control, 'applyCommand')

    runner.stop()
    vi.advanceTimersByTime(HOUR)
    runner.tick('hallway')

    expect(spy).not.toHaveBeenCalled()
    expect(vi.getTimerCount()).toBe(0)
  })
})

describe('a schedule that is not there', () => {
  it('warns once for a chosen schedule that is not in the library, and runs none', () => {
    const { control, runner, log, state } = setup({ chosen: 'ghost' })
    const spy = vi.spyOn(control, 'applyCommand')

    runner.tick('hallway')
    runner.tick('hallway')
    goTo('10:00')

    expect(log.warn).toHaveBeenCalledTimes(1)
    expect(log.warn).toHaveBeenCalledWith('[schedule] hallway: runs schedule "ghost", which is not in the library, so it runs none')
    expect(state()).toMatchObject({ schedule: null, view: 'month' })
    expect(spy).not.toHaveBeenCalled()
  })

  it('runs none, and says nothing, for a display that has chosen none', () => {
    const { log, state } = setup({ chosen: null })

    goTo('10:00')

    expect(state().schedule).toBeNull()
    expect(log.warn).not.toHaveBeenCalled()
  })

  it('starts when the schedule is added to the library', () => {
    const { mutable, runner, state, log } = setup({ library: [], chosen: 'morning' })
    expect(state().schedule).toBeNull()

    mutable.library = [MORNING]
    runner.tickAll()

    expect(state()).toMatchObject({ view: 'agenda', schedule: { id: 'morning' } })
    expect(log.warn).toHaveBeenCalledTimes(1)
  })

  it('stops, leaving the wall as it is, when the schedule is deleted from the library', () => {
    const { mutable, runner, state } = setup()
    goTo('09:05')

    mutable.library = []
    runner.tickAll()

    expect(state()).toMatchObject({ view: 'week', schedule: null })
  })
})

describe('a step whose layout is missing', () => {
  const kitchen: Schedule = {
    id: 'kitchen',
    name: 'Kitchen',
    entries: [{ days: [...ALL], from: '09:00', to: '11:00', action: { type: 'playlist', steps: [{ view: 'custom', layout: 'ghost', seconds: 300 }, { view: 'week', seconds: 300 }] } }],
  }

  it('is skipped with one warning, however often it comes round', () => {
    const { runner, log, state } = setup({ library: [kitchen], chosen: 'kitchen' })

    expect(state()).toMatchObject({ view: 'month', schedule: { step: 0 } })
    runner.tick('hallway')
    goTo('09:05')
    expect(state().view).toBe('week')
    goTo('09:10')
    expect(state()).toMatchObject({ view: 'week', schedule: { step: 0 } })

    expect(log.warn).toHaveBeenCalledTimes(1)
    expect(log.warn).toHaveBeenCalledWith('[schedule] hallway: Kitchen shows layout "ghost", which does not exist, so that step is skipped')
  })

  it('is shown once the layout exists', () => {
    const { mutable, runner, state, control } = setup({ library: [kitchen], chosen: 'kitchen' })

    mutable.layouts = ['ghost']
    control.setLayouts([{ id: 'ghost', name: 'Ghost', components: ['month'], photo_feed: null }])
    runner.tickAll()

    expect(state()).toMatchObject({ view: 'custom', layout: 'ghost' })
  })
})

describe('a scene step', () => {
  const party: Schedule = {
    id: 'party',
    name: 'Party',
    entries: [{ days: [...ALL], from: '09:00', to: '11:00', action: { type: 'playlist', steps: [{ view: 'scene', scene: 'balloons', seconds: 300 }, { view: 'week', seconds: 300 }] } }],
    overrides: [],
  }

  it('shows the scene over the month view and says which scene it is', () => {
    const { state } = setup({ library: [party], chosen: 'party', scenes: ['balloons'] })

    expect(state()).toMatchObject({ view: 'month', schedule: { step: 0, scene: 'balloons' } })
  })

  it('shows nothing for a missing scene, with one warning, and clears it when the step ends', () => {
    const { runner, log, state } = setup({ library: [party], chosen: 'party', scenes: [] })

    expect(state().schedule?.scene).toBeNull()
    runner.tick('hallway')
    goTo('09:05')
    expect(state()).toMatchObject({ view: 'week', schedule: { scene: null } })

    expect(log.warn).toHaveBeenCalledTimes(1)
    expect(log.warn).toHaveBeenCalledWith('[schedule] hallway: Party shows scene "balloons", which does not exist, so that step shows nothing')
  })

  it('is named in the log', () => {
    const { log } = setup({ library: [party], chosen: 'party', scenes: ['balloons'] })

    expect(log.info).toHaveBeenCalledWith('[schedule] hallway: Party (09:00–11:00) starts: the wall shows scene balloons, then week')
  })
})

describe('a changed choice and an edited library', () => {
  it('follows a change of the chosen schedule at the next tick', () => {
    const { mutable, runner, state } = setup()
    goTo('09:07')
    expect(state().schedule?.id).toBe('morning')

    mutable.chosen = 'photos'
    runner.tick('hallway')

    expect(state()).toMatchObject({ view: 'photo', schedule: { id: 'photos', step: 0, photo_feed: 'mountains' } })
  })

  it('starts the new schedule afresh: a pause on the old one does not carry over', () => {
    const { control, mutable, runner, state } = setup()
    control.applyCommand('hallway', { type: 'pause_schedule', minutes: 20 })

    mutable.chosen = 'photos'
    runner.tick('hallway')

    expect(state()).toMatchObject({ view: 'photo', schedule: { id: 'photos', paused_by: null } })
  })

  it('runs none when the choice is cleared, leaving the wall as it is', () => {
    const { mutable, runner, state, log } = setup()

    mutable.chosen = null
    runner.tick('hallway')

    expect(state()).toMatchObject({ view: 'agenda', schedule: null })
    expect(log.info).toHaveBeenLastCalledWith('[schedule] hallway: runs no schedule')
  })

  it('does not tick again, or arm anything, for a display with no schedule and none before', () => {
    const { control, mutable, runner } = setup({ chosen: null })
    const spy = vi.spyOn(control, 'applyCommand')

    mutable.chosen = null
    runner.tickAll()

    expect(spy).not.toHaveBeenCalled()
  })

  it('takes an edited library at once', () => {
    const { mutable, runner, state } = setup()
    goTo('09:02')
    expect(state().view).toBe('agenda')

    mutable.library = [{ ...MORNING, entries: [{ days: [...ALL], from: '09:00', to: '11:00', action: { type: 'playlist', steps: [{ view: 'photo', seconds: 60 }] } }, MORNING.entries[1]!] }]
    runner.tickAll()

    expect(state().view).toBe('photo')
  })

  it('re-arms for the edited schedule\'s next change', () => {
    const { mutable, runner, state } = setup()
    mutable.library = [{ ...MORNING, entries: [{ days: [...ALL], from: '09:00', to: '11:00', action: { type: 'playlist', steps: [{ view: 'photo', seconds: 60 }, { view: 'month', seconds: 60 }] } }] }]
    runner.tickAll()

    goTo('09:01')
    expect(state().view).toBe('month')
    goTo('09:02')
    expect(state().view).toBe('photo')
  })
})

describe('a restart and a clock jump', () => {
  it('goes on with the same step after a restart in the middle of a window, without touching the screen again', () => {
    const { control, runner, start, state } = setup()
    goTo('11:10')
    expect(state().screen).toBe('off')
    // Someone turns the screen on by hand during the window.
    control.applyCommand('hallway', { type: 'set_screen', screen: 'on' })

    runner.stop()
    const spy = vi.spyOn(control, 'applyCommand')
    start()
    goTo('11:30')

    expect(state()).toMatchObject({ screen: 'on', schedule: { kind: 'screen_off', screen_off: false } })
    expect(spy.mock.calls.filter(([, command]) => command.type === 'set_screen')).toEqual([])
  })

  it('does not turn a screen off again at a restart in a window that already turned it off', () => {
    const { runner, start, state, control } = setup()
    goTo('11:10')
    const before = state()
    runner.stop()
    const spy = vi.spyOn(control, 'applyCommand')

    start()

    expect(state()).toEqual(before)
    expect(spy).toHaveBeenCalledTimes(1)
  })

  it('shows the same step after a restart in the middle of a playlist', () => {
    const { runner, start, state } = setup()
    goTo('09:07')
    expect(state().view).toBe('week')
    runner.stop()

    start()

    expect(state()).toMatchObject({ view: 'week', schedule: { step: 1 } })
  })

  it('catches up at once for a window that began while the app was down', () => {
    const { runner, start, state } = setup()
    goTo('10:30')
    runner.stop()
    vi.setSystemTime(at('11:20'))

    start()

    expect(state()).toMatchObject({ screen: 'off', schedule: { entry: 1, screen_off: true } })
  })

  it('keeps a pause by hand through a restart', () => {
    const { control, runner, start, state } = setup()
    control.applyCommand('hallway', { type: 'set_view', view: 'photo' })
    runner.stop()

    start()

    expect(state()).toMatchObject({ view: 'photo', schedule: { paused_by: 'manual' } })
  })

  it('works out the step from the clock after a jump, when the late timer fires', () => {
    const { state } = setup()

    // The clock jumps an hour on; the timer set for 09:05 fires 5 minutes later by the new clock.
    vi.setSystemTime(at('10:00'))
    vi.advanceTimersByTime(5 * MINUTE)

    // 10:05 is 65 minutes in: 3900 s mod 600 s = 300 s, the second step.
    expect(state()).toMatchObject({ view: 'week', schedule: { step: 1 } })
  })

  it('works out the window from the clock after a jump back', () => {
    const { state } = setup()
    goTo('11:30')
    expect(state().screen).toBe('off')

    vi.setSystemTime(at('09:00'))
    vi.advanceTimersByTime(MS('12:00') - MS('11:30'))

    // The timer for 12:00 fires at 09:30 by the new clock: back in the first window.
    expect(state()).toMatchObject({ screen: 'on', view: 'agenda', schedule: { entry: 0 } })
  })
})

describe('next_step', () => {
  it('moves the playlist on to its next step now, through the control', () => {
    const { control, runner, state } = setup()
    goTo('09:02')
    expect(state().view).toBe('agenda')

    control.applyCommand('hallway', { type: 'next_step' })
    expect(state().schedule?.anchor).toEqual({ window_start: at('09:00').toISOString(), at: at('08:57').toISOString() })
    runner.tick('hallway')

    expect(state()).toMatchObject({ view: 'week', schedule: { step: 1 } })
  })

  it('goes round to the first step after the last', () => {
    const { control, runner, state } = setup()
    goTo('09:07')
    expect(state().view).toBe('week')

    control.applyCommand('hallway', { type: 'next_step' })
    runner.tick('hallway')

    expect(state()).toMatchObject({ view: 'agenda', schedule: { step: 0 } })
  })

  it('counts the next step from now, so it lasts its whole time', () => {
    const { control, runner, state } = setup()
    goTo('09:02')
    control.applyCommand('hallway', { type: 'next_step' })
    runner.tick('hallway')

    goTo('09:06')
    expect(state().view).toBe('week')
    goTo('09:07')
    expect(state().view).toBe('agenda')
  })

  it('ends a pause by hand', () => {
    const { control, runner, state } = setup()
    control.applyCommand('hallway', { type: 'set_view', view: 'photo' })

    control.applyCommand('hallway', { type: 'next_step' })
    runner.tick('hallway')

    expect(state()).toMatchObject({ view: 'week', schedule: { paused_by: null, step: 1 } })
  })

  it('does nothing in a screen-off window, with a playlist of one step, or with no schedule', () => {
    const one = setup({ library: [PHOTOS], chosen: 'photos' })
    one.control.applyCommand('hallway', { type: 'next_step' })
    expect(one.state().schedule?.anchor).toBeNull()

    const off = setup()
    goTo('11:30')
    off.control.applyCommand('hallway', { type: 'next_step' })
    expect(off.state().schedule?.anchor).toBeNull()

    const none = setup({ chosen: null })
    expect(none.control.applyCommand('hallway', { type: 'next_step' }).schedule).toBeNull()
    expect(none.runner.nextStepAnchor('hallway')).toBeNull()
  })

  it('is what the runner answers, as ISO strings', () => {
    const { runner } = setup()
    goTo('09:02')

    expect(runner.nextStepAnchor('hallway')).toEqual({ window_start: '2026-10-28T09:00:00.000Z', at: '2026-10-28T08:57:00.000Z' })
  })
})

describe('the log', () => {
  it('says what a window does when it starts, and not for each step', () => {
    const { log } = setup()

    goTo('09:20')
    goTo('11:00')

    const lines = log.info.mock.calls.map(([line]) => line)
    expect(lines).toEqual([
      '[schedule] hallway: Morning (09:00–11:00) starts: the wall shows agenda, then week',
      '[schedule] hallway: Morning (11:00–12:00) starts: the screen goes off',
    ])
  })

  it('says when no entry is in force, and when the schedule is paused for a window', () => {
    const { log, control } = setup()
    goTo('11:30')
    control.applyCommand('hallway', { type: 'set_screen', screen: 'on' })
    log.info.mockClear()

    goTo('12:00')

    expect(log.info).toHaveBeenCalledWith('[schedule] hallway: Morning: no entry is in force')
  })

  it('names a layout step by its layout', () => {
    const schedule: Schedule = { id: 'k', name: 'K', entries: [{ days: [...ALL], from: '09:00', to: '10:00', action: { type: 'playlist', steps: [{ view: 'custom', layout: 'kitchen', seconds: 60 }] } }] }
    const { log } = setup({ library: [schedule], chosen: 'k' })

    expect(log.info).toHaveBeenCalledWith('[schedule] hallway: K (09:00–10:00) starts: the wall shows layout kitchen')
  })
})

describe('errors', () => {
  it('logs a command the control refuses, and still arms the timer', () => {
    const { control, runner, log } = setup()
    vi.spyOn(control, 'applyCommand').mockImplementation(() => { throw new Error('database is locked') })

    expect(() => runner.tick('hallway')).not.toThrow()

    expect(log.error).toHaveBeenCalledWith('[schedule] hallway: could not apply the schedule: database is locked')
    expect(vi.getTimerCount()).toBeGreaterThan(0)
  })

  it('carries on at the next change after a failed tick', () => {
    const { control, state } = setup()
    const real = control.applyCommand.bind(control)
    vi.spyOn(control, 'applyCommand').mockImplementationOnce(() => { throw new Error('database is locked') }).mockImplementation(real)

    goTo('09:05')
    expect(state().view).toBe('agenda')
    goTo('09:10')
    expect(state().view).toBe('agenda')
    goTo('09:15')
    expect(state()).toMatchObject({ view: 'week', schedule: { step: 1 } })
  })
})

// Date overrides (PR P.9): the runner hands the schedule's override days to the evaluator.

const HOLIDAYS: Schedule = {
  ...MORNING,
  id: 'holidays',
  name: 'Holidays',
  overrides: [
    // A birthday on top of the week, 09:30 to 10:00.
    { id: 'birthday', name: 'Birthday', dates: { type: 'special_day', scene: 'birthday' }, mode: 'on_top', entries: [{ from: '09:30', to: '10:00', action: { type: 'playlist', steps: [{ view: 'month', seconds: 600 }] } }] },
    // A bank holiday replaces the day.
    { id: 'bank-holiday', name: 'Bank holiday', dates: { type: 'special_day', special_day: 'bank-holiday' }, mode: 'replace_day', entries: [{ from: '00:00', to: '00:00', action: { type: 'playlist', steps: [{ view: 'photo', seconds: 600 }, { view: 'agenda', seconds: 300 }] } }] },
  ],
}

describe('date overrides', () => {
  it('runs the week on a day no override covers', () => {
    const { state } = setup({ library: [HOLIDAYS], chosen: 'holidays', overrideDays: { holidays: { birthday: ['2026-10-30'], 'bank-holiday': ['2026-12-25'] } } })

    expect(state()).toMatchObject({ view: 'agenda', schedule: { id: 'holidays', override: null, entry: 0 } })
  })

  it('runs a replace-day override all day, and names it in the run and the log', () => {
    const { state, log } = setup({ library: [HOLIDAYS], chosen: 'holidays', overrideDays: { holidays: { birthday: [], 'bank-holiday': ['2026-10-28'] } } })

    expect(state()).toMatchObject({ view: 'photo', schedule: { override: 'bank-holiday', entry: 0, step: 0, kind: 'playlist', window_start: '2026-10-28T00:00:00.000Z', entry_ends_at: '2026-10-29T00:00:00.000Z' } })
    expect(log.info).toHaveBeenCalledWith('[schedule] hallway: Holidays (Bank holiday: 00:00–00:00) starts: the wall shows photo, then agenda')
    goTo('09:10')
    expect(state()).toMatchObject({ view: 'agenda', schedule: { override: 'bank-holiday', step: 1 } })
  })

  it('puts an on-top override over the week for its window and goes back to the week after', () => {
    const { state, log } = setup({ library: [HOLIDAYS], chosen: 'holidays', overrideDays: { holidays: { birthday: ['2026-10-28'], 'bank-holiday': [] } } })

    expect(state()).toMatchObject({ view: 'agenda', schedule: { override: null, entry: 0 } })
    goTo('09:30')
    expect(state()).toMatchObject({ view: 'month', schedule: { override: 'birthday', entry: 0 } })
    expect(log.info).toHaveBeenCalledWith('[schedule] hallway: Holidays (Birthday: 09:30–10:00) starts: the wall shows month')
    goTo('10:00')
    expect(state()).toMatchObject({ schedule: { override: null, entry: 0 } })
    goTo('10:01')
    expect(state().schedule).toMatchObject({ override: null, entry: 0, window_start: '2026-10-28T09:00:00.000Z' })
  })

  it('lets the higher override win where two cover the same day', () => {
    const { state } = setup({ library: [HOLIDAYS], chosen: 'holidays', overrideDays: { holidays: { birthday: ['2026-10-28'], 'bank-holiday': ['2026-10-28'] } } })

    // The on-top birthday is first in the list, so it wins at 09:30; the bank holiday carries the rest of the day.
    expect(state().schedule).toMatchObject({ override: 'bank-holiday' })
    goTo('09:30')
    expect(state().schedule).toMatchObject({ override: 'birthday' })
  })

  it('works the override out again when the special days change (tickAll), and drops it when they no longer cover the day', () => {
    const { state, runner, mutable } = setup({ library: [HOLIDAYS], chosen: 'holidays' })
    expect(state().schedule).toMatchObject({ override: null })

    mutable.overrideDays = { holidays: { 'bank-holiday': ['2026-10-28'] } }
    runner.tickAll()
    expect(state().schedule).toMatchObject({ override: 'bank-holiday', window_start: '2026-10-28T00:00:00.000Z' })

    mutable.overrideDays = { holidays: { 'bank-holiday': ['2026-10-29'] } }
    runner.tickAll()
    expect(state().schedule).toMatchObject({ override: null, entry: 0, window_start: '2026-10-28T09:00:00.000Z' })
  })

  it('moves the playlist on with next_step inside an override', () => {
    const { state, control, runner } = setup({ library: [HOLIDAYS], chosen: 'holidays', overrideDays: { holidays: { 'bank-holiday': ['2026-10-28'] } } })

    control.applyCommand('hallway', { type: 'next_step' })
    runner.tick('hallway')

    expect(state()).toMatchObject({ view: 'agenda', schedule: { override: 'bank-holiday', step: 1 } })
  })
})

describe('schedule_until', () => {
  const NOON_PLUS = '2026-10-28T13:00:00.000Z'

  it('runs that schedule until then without changing the display\'s own choice, and the display goes back after', () => {
    const { state, mutable, control, runner } = setup({ library: [MORNING, PHOTOS], chosen: 'morning' })
    expect(state().schedule).toMatchObject({ id: 'morning' })

    control.applyCommand('hallway', { type: 'set_schedule', schedule: 'photos', until: NOON_PLUS })
    runner.tick('hallway')

    expect(state()).toMatchObject({ view: 'photo', schedule: { id: 'photos' }, schedule_until: { schedule: 'photos', until: NOON_PLUS } })
    expect(mutable.chosen).toBe('morning')

    goTo('12:59')
    expect(state().schedule).toMatchObject({ id: 'photos' })
    goTo('13:00')
    expect(state().schedule_until).toBeNull()
    expect(state().schedule).toMatchObject({ id: 'morning' })
  })

  it('is ended by a set_schedule without until, which sets the preference as before', () => {
    const { state, mutable, control, runner } = setup({ library: [MORNING, PHOTOS], chosen: 'morning' })
    control.applyCommand('hallway', { type: 'set_schedule', schedule: 'photos', until: NOON_PLUS })
    runner.tick('hallway')

    control.applyCommand('hallway', { type: 'set_schedule', schedule: 'morning' })
    runner.tick('hallway')

    expect(state().schedule_until).toBeNull()
    expect(mutable.chosen).toBe('morning')
    expect(state().schedule).toMatchObject({ id: 'morning' })
  })

  it('is ended by choosing none', () => {
    const { state, mutable, control, runner } = setup({ library: [MORNING, PHOTOS], chosen: 'morning' })
    control.applyCommand('hallway', { type: 'set_schedule', schedule: 'photos', until: NOON_PLUS })

    control.applyCommand('hallway', { type: 'set_schedule', schedule: null })
    runner.tick('hallway')

    expect(state().schedule_until).toBeNull()
    expect(mutable.chosen).toBeNull()
  })

  it('runs for a display that has no schedule of its own, and none after', () => {
    const { state, control, runner } = setup({ library: [MORNING, PHOTOS], chosen: null })
    expect(state().schedule).toBeNull()

    control.applyCommand('hallway', { type: 'set_schedule', schedule: 'photos', until: NOON_PLUS })
    runner.tick('hallway')
    expect(state().schedule).toMatchObject({ id: 'photos' })

    goTo('13:00')
    expect(state().schedule_until).toBeNull()
    expect(state().schedule).toBeNull()
  })

  it('is kept through a restart and still ends on time', () => {
    const { state, start, runner, control } = setup({ library: [MORNING, PHOTOS], chosen: 'morning' })
    control.applyCommand('hallway', { type: 'set_schedule', schedule: 'photos', until: NOON_PLUS })
    runner.tick('hallway')
    runner.stop()

    start()
    expect(state().schedule).toMatchObject({ id: 'photos' })
    goTo('13:00')
    expect(state().schedule).toMatchObject({ id: 'morning' })
  })

  it('refuses an until in the past, or more than 30 days ahead, and one without a schedule', () => {
    const { control, state } = setup({ library: [MORNING, PHOTOS], chosen: 'morning' })

    expect(() => control.applyCommand('hallway', { type: 'set_schedule', schedule: 'photos', until: '2026-10-28T08:59:59.000Z' })).toThrow('until must be in the future')
    expect(() => control.applyCommand('hallway', { type: 'set_schedule', schedule: 'photos', until: START.toISOString() })).toThrow('until must be in the future')
    expect(() => control.applyCommand('hallway', { type: 'set_schedule', schedule: 'photos', until: '2026-11-27T09:00:01.000Z' })).toThrow('at most 30 days ahead')
    expect(() => control.applyCommand('hallway', { type: 'set_schedule', schedule: 'nope', until: NOON_PLUS })).toThrow('Unknown schedule "nope"')
    expect(() => control.applyCommand('hallway', { type: 'set_schedule', schedule: 'photos', until: '2026-11-27T09:00:00.000Z' })).not.toThrow()
    expect(commandSchema.safeParse({ type: 'set_schedule', schedule: null, until: NOON_PLUS }).success).toBe(false)
    expect(state().schedule_until).toMatchObject({ schedule: 'photos' })
  })
})
