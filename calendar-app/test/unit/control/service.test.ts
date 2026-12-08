import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Command, DisplayState } from '../../../shared/display'
import { defaultDisplayState } from '../../../server/control/commands'
import { createDisplayControl, UnknownCameraError, UnknownDisplayError, UnknownLayoutError, UnknownScheduleError } from '../../../server/control/service'
import type { DisplayControl } from '../../../server/control/service'
import type { LayoutSummary } from '../../../shared/layouts'
import { loadDisplayState, saveDisplayState } from '../../../server/control/store'
import { createEventBus } from '../../../server/events/bus'
import { displayState } from '../../../server/db/schema'
import { migratedMemoryDb } from '../db/helpers'

// The display control with an in-memory database, a real bus and fake timers.
// The clock is the fake timers' clock, so a month pinned "now" reverts when
// the test advances time.

const MINUTE = 60_000
const RETURN_MINUTES = 15
const START = new Date('2026-10-28T12:00:00Z')

const DISPLAYS = [
  { id: 'hallway', month_return_minutes: RETURN_MINUTES, week_start: 'monday', schedules: [{ id: 'mornings' }, { id: 'daytime-photos' }] },
  { id: 'kitchen', month_return_minutes: 5, week_start: 'sunday' },
] as const

const setMonth = (month: string): Command => ({ type: 'set_month', month })

function setup(handle = migratedMemoryDb(), refresh: () => Promise<unknown> = () => Promise.resolve([])) {
  const bus = createEventBus()
  const log = { info: vi.fn(), warn: vi.fn(), error: vi.fn() }
  const stateUpdates = vi.fn<(payload: { displayId: string, state: DisplayState }) => void>()
  const photoNext = vi.fn<(payload: { displayId: string }) => void>()
  bus.on('state.updated', stateUpdates)
  bus.on('photo.next', photoNext)
  const refreshSpy = vi.fn(refresh)
  const control = createDisplayControl({ db: handle.db, displays: DISPLAYS, timeZone: 'Europe/London', bus, refresh: refreshSpy, log })
  controls.push(control)
  return { control, handle, bus, log, stateUpdates, photoNext, refresh: refreshSpy }
}

const controls: DisplayControl[] = []

beforeEach(() => {
  vi.useFakeTimers({ now: START })
})

afterEach(() => {
  for (const control of controls.splice(0)) control.stop()
  vi.useRealTimers()
})

describe('initial_state', () => {
  const withInitial = (handle: ReturnType<typeof migratedMemoryDb>) => {
    const control = createDisplayControl({
      db: handle.db,
      displays: [
        { ...DISPLAYS[0], initial_state: { view: 'agenda', auto_presence: false } },
        DISPLAYS[1],
      ],
      timeZone: 'Europe/London',
      bus: createEventBus(),
      refresh: () => Promise.resolve([]),
    })
    controls.push(control)
    return control
  }

  it('starts a display with no stored state from its initial_state, and leaves the others on the default', () => {
    const control = withInitial(migratedMemoryDb())

    expect(control.getState('hallway')).toMatchObject({ view: 'agenda', last_calendar_view: 'agenda', auto_presence: false, auto_brightness: true })
    expect(control.getState('kitchen')).toMatchObject({ view: 'month', auto_presence: true })
  })

  it('ignores it for a display that has a stored state', () => {
    const handle = migratedMemoryDb()
    saveDisplayState(handle.db, 'hallway', { ...defaultDisplayState(), view: 'week', auto_presence: true })

    expect(withInitial(handle).getState('hallway')).toMatchObject({ view: 'week', auto_presence: true })
  })

  it('stores what a command changes, so the initial_state is not used again', () => {
    const handle = migratedMemoryDb()
    withInitial(handle).applyCommand('hallway', { type: 'set_view', view: 'week' })

    expect(withInitial(handle).getState('hallway')).toMatchObject({ view: 'week', auto_presence: false })
  })
})

describe('next_view', () => {
  it('skips the week and photo view until a photo source is set up', () => {
    const { handle, bus } = setup()
    let photos = false
    const control = createDisplayControl({ db: handle.db, displays: DISPLAYS, timeZone: 'Europe/London', bus, photosConfigured: () => photos, refresh: () => Promise.resolve([]) })
    controls.push(control)
    control.applyCommand('hallway', { type: 'set_view', view: 'week_parts' })

    expect(control.applyCommand('hallway', { type: 'next_view' }).view).toBe('month')

    photos = true
    control.applyCommand('hallway', { type: 'set_view', view: 'week_parts' })
    expect(control.applyCommand('hallway', { type: 'next_view' }).view).toBe('week_photo')
  })
})

describe('the state of a display', () => {
  it('starts as the default for a display with nothing stored', () => {
    const { control } = setup()

    expect(control.getState('hallway')).toEqual({
      view: 'month', month: null, month_set_at: null, week: null, week_set_at: null, screen: 'on', photo_source: 'immich', last_calendar_view: 'month', brightness: 100, auto_presence: true, auto_brightness: true, overlay: null, preview: null, camera: null, layout: null, monitor_input: null, monitor_app: null, schedules_off: [], schedule: null,
    })
  })

  it('knows the configured displays and no others', () => {
    const { control } = setup()

    expect(control.hasDisplay('hallway')).toBe(true)
    expect(control.hasDisplay('garage')).toBe(false)
    expect(() => control.getState('garage')).toThrow(UnknownDisplayError)
    expect(() => control.applyCommand('garage', { type: 'next_view' })).toThrow('Unknown display "garage"')
  })

  it('keeps each display apart', () => {
    const { control } = setup()

    control.applyCommand('hallway', { type: 'set_view', view: 'week' })

    expect(control.getState('hallway').view).toBe('week')
    expect(control.getState('kitchen').view).toBe('month')
  })

  it('is stored, and a new service reads it back', () => {
    const first = setup()
    first.control.applyCommand('hallway', { type: 'set_view', view: 'agenda' })
    first.control.applyCommand('hallway', { type: 'set_brightness', brightness: 40 })
    first.control.stop()

    const second = setup(first.handle)

    expect(second.control.getState('hallway')).toMatchObject({ view: 'agenda', brightness: 40 })
    expect(second.control.getState('kitchen').view).toBe('month')
  })

  it('writes one row per display and updates it in place', () => {
    const { control, handle } = setup()

    control.applyCommand('hallway', { type: 'set_view', view: 'agenda' })
    control.applyCommand('hallway', { type: 'set_view', view: 'week' })

    const rows = handle.db.select().from(displayState).all()
    expect(rows.map(row => row.displayId)).toEqual(['hallway'])
    expect(loadDisplayState(handle.db, 'hallway')?.view).toBe('week')
  })

  it('starts from the defaults, with a warning, when the stored state is corrupt', () => {
    const handle = migratedMemoryDb()
    handle.db.insert(displayState).values({ displayId: 'hallway', state: { view: 'upside-down' } }).run()

    const { control, log } = setup(handle)

    expect(control.getState('hallway').view).toBe('month')
    expect(log.warn).toHaveBeenCalledTimes(1)
    expect(log.warn.mock.calls[0]![0]).toContain('hallway')
    expect(log.warn.mock.calls[0]![0]).not.toContain('upside-down')
  })

  it('fills in fields a stored state does not have yet', () => {
    const handle = migratedMemoryDb()
    handle.db.insert(displayState).values({ displayId: 'hallway', state: { view: 'week' } }).run()

    expect(setup(handle).control.getState('hallway')).toMatchObject({ view: 'week', screen: 'on', brightness: 100 })
  })
})

describe('applying commands', () => {
  it('returns the new state', () => {
    const { control } = setup()

    expect(control.applyCommand('hallway', { type: 'set_screen', screen: 'off' })).toMatchObject({ screen: 'off' })
  })

  it('announces a change once, with the whole new state', () => {
    const { control, stateUpdates } = setup()

    control.applyCommand('hallway', { type: 'set_view', view: 'agenda' })

    expect(stateUpdates).toHaveBeenCalledTimes(1)
    expect(stateUpdates).toHaveBeenCalledWith({ displayId: 'hallway', state: expect.objectContaining({ view: 'agenda', screen: 'on' }) })
  })

  it('says nothing about a command that changes nothing', () => {
    const { control, stateUpdates, handle } = setup()

    control.applyCommand('hallway', { type: 'set_view', view: 'month' })
    control.applyCommand('hallway', { type: 'set_brightness', brightness: 100 })
    control.applyCommand('hallway', { type: 'set_month', month: 'current' })

    expect(stateUpdates).not.toHaveBeenCalled()
    expect(handle.db.select().from(displayState).all()).toEqual([])
  })

  it('does not say it again for the same command twice', () => {
    const { control, stateUpdates } = setup()

    control.applyCommand('hallway', { type: 'set_screen', screen: 'off' })
    control.applyCommand('hallway', { type: 'set_screen', screen: 'off' })

    expect(stateUpdates).toHaveBeenCalledTimes(1)
  })

  it('announces photo_next to the bus, without a state change', () => {
    const { control, photoNext, stateUpdates } = setup()

    control.applyCommand('kitchen', { type: 'photo_next' })

    expect(photoNext).toHaveBeenCalledWith({ displayId: 'kitchen' })
    expect(stateUpdates).not.toHaveBeenCalled()
  })

  it('announces set_presence_camera to the bus, without a state change', () => {
    const { control, bus, stateUpdates } = setup()
    const switched = vi.fn()
    bus.on('presence_camera.set', switched)

    control.applyCommand('kitchen', { type: 'set_presence_camera', on: false })
    control.applyCommand('hallway', { type: 'set_presence_camera', on: true })

    expect(switched.mock.calls).toEqual([[{ displayId: 'kitchen', on: false }], [{ displayId: 'hallway', on: true }]])
    expect(stateUpdates).not.toHaveBeenCalled()
  })

  it('announces show_wall to the bus, without a state change', () => {
    const { control, bus, stateUpdates } = setup()
    const shown = vi.fn()
    bus.on('wall.show', shown)

    control.applyCommand('kitchen', { type: 'show_wall' })
    control.applyCommand('hallway', { type: 'show_wall' })

    expect(shown.mock.calls).toEqual([[{ displayId: 'kitchen' }], [{ displayId: 'hallway' }]])
    expect(stateUpdates).not.toHaveBeenCalled()
  })

  it('does not announce the screen coming on: on the CEC route the Pi agent takes the input itself', () => {
    const { control, bus } = setup()
    const shown = vi.fn()
    bus.on('wall.show', shown)

    control.applyCommand('hallway', { type: 'set_screen', screen: 'off' })
    control.applyCommand('hallway', { type: 'set_screen', screen: 'on' })

    expect(shown).not.toHaveBeenCalled()
  })

  it('keeps what the monitor shows, from the monitor_input command, and announces nothing on the wall bus', () => {
    const { control, bus, stateUpdates } = setup()
    const shown = vi.fn()
    bus.on('wall.show', shown)

    expect(control.applyCommand('hallway', { type: 'monitor_input', input: 'other' })).toMatchObject({ monitor_input: 'other', monitor_app: null })
    expect(control.getState('hallway').monitor_input).toBe('other')
    expect(stateUpdates).toHaveBeenCalledTimes(1)
    expect(shown).not.toHaveBeenCalled()
  })

  it('toggle_photo flips between the photo frame and the view it replaced, announcing each change', () => {
    const { control, stateUpdates } = setup()
    control.applyCommand('hallway', { type: 'set_view', view: 'week' })

    expect(control.applyCommand('hallway', { type: 'toggle_photo' })).toMatchObject({ view: 'photo', last_calendar_view: 'week' })
    expect(control.applyCommand('hallway', { type: 'toggle_photo' })).toMatchObject({ view: 'week', last_calendar_view: 'week' })
    expect(stateUpdates).toHaveBeenCalledTimes(3)
  })

  it('refresh starts a sync of the calendars without waiting for it', () => {
    let finish!: () => void
    const { control, refresh, stateUpdates } = setup(undefined, () => new Promise<void>((resolve) => { finish = resolve }))

    const state = control.applyCommand('hallway', { type: 'refresh' })

    expect(refresh).toHaveBeenCalledTimes(1)
    expect(state.view).toBe('month')
    expect(stateUpdates).not.toHaveBeenCalled()
    finish()
  })

  it('logs a refresh that fails, and carries on', async () => {
    const { control, log } = setup(undefined, () => Promise.reject(new Error('feed down')))

    expect(() => control.applyCommand('hallway', { type: 'refresh' })).not.toThrow()
    await vi.advanceTimersByTimeAsync(0)

    expect(log.error).toHaveBeenCalledTimes(1)
    expect(log.error.mock.calls[0]![0]).toContain('feed down')
  })

  it('does not change the state when it cannot be stored', () => {
    const { control, handle, stateUpdates } = setup()
    handle.sqlite.close()

    expect(() => control.applyCommand('hallway', { type: 'set_view', view: 'agenda' })).toThrow()

    expect(control.getState('hallway').view).toBe('month')
    expect(stateUpdates).not.toHaveBeenCalled()
  })
})

describe('the pinned week timer', () => {
  it('sends the week back after month_return_minutes and announces it', () => {
    const { control, stateUpdates } = setup()
    control.applyCommand('hallway', { type: 'set_week', week: '2026-12-07' })
    expect(control.getState('hallway')).toMatchObject({ view: 'week', week: '2026-12-07' })
    stateUpdates.mockClear()

    vi.advanceTimersByTime(RETURN_MINUTES * MINUTE - 1)
    expect(stateUpdates).not.toHaveBeenCalled()
    vi.advanceTimersByTime(1)

    expect(stateUpdates).toHaveBeenCalledTimes(1)
    expect(stateUpdates).toHaveBeenCalledWith({ displayId: 'hallway', state: expect.objectContaining({ week: null, week_set_at: null }) })
  })

  it('starts the week on the display\'s own week_start', () => {
    const { control } = setup()

    expect(control.applyCommand('hallway', { type: 'set_week', week: '2026-12-09' }).week).toBe('2026-12-07')
    expect(control.applyCommand('kitchen', { type: 'set_week', week: '2026-12-09' }).week).toBe('2026-12-06')
  })
})

describe('the pinned month timer', () => {
  it('sends the month back after month_return_minutes and announces it', () => {
    const { control, stateUpdates } = setup()
    control.applyCommand('hallway', setMonth('2026-12'))
    stateUpdates.mockClear()

    vi.advanceTimersByTime(RETURN_MINUTES * MINUTE - 1)
    expect(stateUpdates).not.toHaveBeenCalled()
    vi.advanceTimersByTime(1)

    expect(stateUpdates).toHaveBeenCalledTimes(1)
    expect(stateUpdates).toHaveBeenCalledWith({ displayId: 'hallway', state: expect.objectContaining({ month: null, month_set_at: null }) })
    expect(control.getState('hallway').month).toBeNull()
  })

  it('stores the reverted state', () => {
    const { control, handle } = setup()
    control.applyCommand('hallway', setMonth('2026-12'))

    vi.advanceTimersByTime(RETURN_MINUTES * MINUTE)

    expect(loadDisplayState(handle.db, 'hallway')?.month).toBeNull()
  })

  it('uses the return time of each display', () => {
    const { control } = setup()
    control.applyCommand('hallway', setMonth('2026-12'))
    control.applyCommand('kitchen', setMonth('2026-12'))

    vi.advanceTimersByTime(5 * MINUTE)

    expect(control.getState('kitchen').month).toBeNull()
    expect(control.getState('hallway').month).toBe('2026-12')
  })

  it('waits longer when the month is picked again', () => {
    const { control } = setup()
    control.applyCommand('hallway', setMonth('2026-12'))
    vi.advanceTimersByTime(10 * MINUTE)
    control.applyCommand('hallway', setMonth('next'))

    vi.advanceTimersByTime(10 * MINUTE)
    expect(control.getState('hallway').month).toBe('2027-01')
    vi.advanceTimersByTime(5 * MINUTE)

    expect(control.getState('hallway').month).toBeNull()
  })

  it('has nothing left to run once the view leaves the month', () => {
    const { control, stateUpdates } = setup()
    control.applyCommand('hallway', setMonth('2026-12'))
    control.applyCommand('hallway', { type: 'set_view', view: 'agenda' })
    stateUpdates.mockClear()

    vi.advanceTimersByTime(RETURN_MINUTES * MINUTE * 2)

    expect(stateUpdates).not.toHaveBeenCalled()
    expect(vi.getTimerCount()).toBe(0)
  })

  it('reverts a month that was pinned before a restart, on time', () => {
    const first = setup()
    first.control.applyCommand('hallway', setMonth('2026-12'))
    first.control.stop()

    // The app is down for five minutes, then starts again.
    vi.advanceTimersByTime(5 * MINUTE)
    const second = setup(first.handle)
    expect(second.control.getState('hallway').month).toBe('2026-12')
    second.stateUpdates.mockClear()

    vi.advanceTimersByTime(10 * MINUTE)

    expect(second.stateUpdates).toHaveBeenCalledWith({ displayId: 'hallway', state: expect.objectContaining({ month: null }) })
  })

  it('reverts a month whose time ran out while the app was down, straight away', () => {
    const first = setup()
    first.control.applyCommand('hallway', setMonth('2026-12'))
    first.control.stop()
    vi.advanceTimersByTime(60 * MINUTE)

    const second = setup(first.handle)

    expect(second.control.getState('hallway').month).toBeNull()
    expect(loadDisplayState(second.handle.db, 'hallway')?.month).toBeNull()
  })

  it('also reverts on a read, if the timer has not got there yet', () => {
    const { control } = setup()
    control.applyCommand('hallway', setMonth('2026-12'))

    // Move the clock without running the timers.
    vi.setSystemTime(new Date(START.getTime() + RETURN_MINUTES * MINUTE))

    expect(control.getState('hallway').month).toBeNull()
  })
})

describe('the preview timer', () => {
  it('clears the preview when its time is up and announces it, so the display goes back by itself', () => {
    const { control, stateUpdates } = setup()
    control.applyCommand('hallway', { type: 'preview_special_day', id: 'christmas', seconds: 60 })
    expect(control.getState('hallway').preview).toEqual({ special_day: 'christmas', until: '2026-10-28T12:01:00.000Z' })
    expect(stateUpdates).toHaveBeenLastCalledWith({ displayId: 'hallway', state: expect.objectContaining({ preview: { special_day: 'christmas', until: '2026-10-28T12:01:00.000Z' } }) })
    stateUpdates.mockClear()

    vi.advanceTimersByTime(59_999)
    expect(stateUpdates).not.toHaveBeenCalled()
    vi.advanceTimersByTime(1)

    expect(stateUpdates).toHaveBeenCalledTimes(1)
    expect(stateUpdates).toHaveBeenCalledWith({ displayId: 'hallway', state: expect.objectContaining({ preview: null }) })
    expect(control.getState('hallway').preview).toBeNull()
    expect(vi.getTimerCount()).toBe(0)
  })

  it('stores the preview, and the cleared state', () => {
    const { control, handle } = setup()
    control.applyCommand('hallway', { type: 'preview_special_day', scene: 'birthday', seconds: 30 })
    expect(loadDisplayState(handle.db, 'hallway')?.preview).toEqual({ scene: 'birthday', until: '2026-10-28T12:00:30.000Z' })

    vi.advanceTimersByTime(30_000)

    expect(loadDisplayState(handle.db, 'hallway')?.preview).toBeNull()
  })

  it('restarts the timer when a new preview replaces the old one', () => {
    const { control } = setup()
    control.applyCommand('hallway', { type: 'preview_special_day', id: 'christmas', seconds: 30 })
    vi.advanceTimersByTime(20_000)
    control.applyCommand('hallway', { type: 'preview_special_day', scene: 'birthday', seconds: 30 })

    vi.advanceTimersByTime(20_000)
    expect(control.getState('hallway').preview).toEqual({ scene: 'birthday', until: '2026-10-28T12:00:50.000Z' })
    vi.advanceTimersByTime(10_000)

    expect(control.getState('hallway').preview).toBeNull()
  })

  it('only previews on the display it was sent to', () => {
    const { control } = setup()
    control.applyCommand('hallway', { type: 'preview_special_day', id: 'christmas', seconds: 60 })

    expect(control.getState('kitchen').preview).toBeNull()
  })

  it('ends a preview whose time ran out while the app was down, straight away', () => {
    const first = setup()
    first.control.applyCommand('hallway', { type: 'preview_special_day', id: 'christmas', seconds: 60 })
    first.control.stop()
    vi.advanceTimersByTime(5 * MINUTE)

    const second = setup(first.handle)

    expect(second.control.getState('hallway').preview).toBeNull()
    expect(loadDisplayState(second.handle.db, 'hallway')?.preview).toBeNull()
  })
})

describe('the overlay timer', () => {
  it('clears the overlay when its time is up and announces it', () => {
    const { control, stateUpdates } = setup()
    control.applyCommand('hallway', { type: 'set_overlay', overlay: { text: 'Bins out tonight', ttl: 600 } })
    stateUpdates.mockClear()

    vi.advanceTimersByTime(600_000)

    expect(stateUpdates).toHaveBeenCalledTimes(1)
    expect(control.getState('hallway').overlay).toBeNull()
  })

  it('keeps waiting through an overlay longer than a day', () => {
    const { control } = setup()
    control.applyCommand('hallway', { type: 'set_overlay', overlay: { text: 'Away', ttl: 3 * 24 * 3600 } })

    vi.advanceTimersByTime(2 * 24 * 3600 * 1000)
    expect(control.getState('hallway').overlay).not.toBeNull()
    vi.advanceTimersByTime(24 * 3600 * 1000)

    expect(control.getState('hallway').overlay).toBeNull()
  })
})

describe('stopping', () => {
  it('cancels every timer', () => {
    const { control } = setup()
    control.applyCommand('hallway', setMonth('2026-12'))
    control.applyCommand('kitchen', { type: 'set_overlay', overlay: { text: 'Hi', ttl: 60 } })
    expect(vi.getTimerCount()).toBe(2)

    control.stop()

    expect(vi.getTimerCount()).toBe(0)
  })

  it('leaves nothing running after later commands', () => {
    const { control, stateUpdates } = setup()
    control.stop()

    control.applyCommand('hallway', setMonth('2026-12'))
    stateUpdates.mockClear()
    vi.advanceTimersByTime(60 * MINUTE)

    expect(vi.getTimerCount()).toBe(0)
    expect(stateUpdates).not.toHaveBeenCalled()
  })
})

describe('schedules', () => {
  it('knows the schedules each display has', () => {
    const { control } = setup()

    expect(control.hasSchedule('hallway', 'mornings')).toBe(true)
    expect(control.hasSchedule('hallway', 'evenings')).toBe(false)
    expect(control.hasSchedule('kitchen', 'mornings')).toBe(false)
    expect(control.hasSchedule('garage', 'mornings')).toBe(false)
  })

  it('turns a schedule off and on, storing and announcing each change', () => {
    const { control, stateUpdates, handle } = setup()

    expect(control.applyCommand('hallway', { type: 'set_schedule', schedule: 'mornings', on: false }).schedules_off).toEqual(['mornings'])
    expect(loadDisplayState(handle.db, 'hallway')?.schedules_off).toEqual(['mornings'])
    expect(control.applyCommand('hallway', { type: 'set_schedule', schedule: 'mornings', on: true }).schedules_off).toEqual([])
    expect(stateUpdates).toHaveBeenCalledTimes(2)
  })

  it('refuses set_schedule for a schedule the display does not have, changing nothing', () => {
    const { control, stateUpdates } = setup()

    expect(() => control.applyCommand('hallway', { type: 'set_schedule', schedule: 'evenings', on: false })).toThrow(UnknownScheduleError)
    expect(() => control.applyCommand('kitchen', { type: 'set_schedule', schedule: 'mornings', on: false })).toThrow('Display "kitchen" has no schedule "mornings"')
    expect(stateUpdates).not.toHaveBeenCalled()
  })

  it('applies the policy\'s schedule commands, and announces the view change', () => {
    const { control, stateUpdates } = setup()

    expect(control.applyCommand('hallway', { type: 'schedule_start', schedule: 'mornings', rule: 0, view: 'agenda' })).toMatchObject({ view: 'agenda', schedule: { return_view: 'month' } })
    expect(control.applyCommand('hallway', { type: 'schedule_end', schedule: 'mornings', rule: 0 })).toMatchObject({ view: 'month', schedule: null })
    expect(stateUpdates).toHaveBeenCalledTimes(2)
  })
})

describe('the store', () => {
  it('loads a document stored before last_calendar_view existed, with month for it', () => {
    const handle = migratedMemoryDb()
    const old = { view: 'photo', month: null, month_set_at: null, week: null, week_set_at: null, screen: 'on', photo_source: 'immich', brightness: 100, auto_presence: true, auto_brightness: true, overlay: null, preview: null }
    handle.db.insert(displayState).values({ displayId: 'hallway', state: old as never, updatedAt: new Date() }).run()

    expect(loadDisplayState(handle.db, 'hallway')).toEqual({ ...old, last_calendar_view: 'month', camera: null, layout: null, monitor_input: null, monitor_app: null, schedules_off: [], schedule: null })
  })

  it('saves and loads a state', () => {
    const handle = migratedMemoryDb()
    const state = { view: 'week', month: null, month_set_at: null, week: null, week_set_at: null, screen: 'off', photo_source: 'local', last_calendar_view: 'week', brightness: 20, auto_presence: false, auto_brightness: true, overlay: null, preview: null, camera: null, layout: null, monitor_input: null, monitor_app: null, schedules_off: ['mornings'], schedule: null } as const

    saveDisplayState(handle.db, 'hallway', state)

    expect(loadDisplayState(handle.db, 'hallway')).toEqual(state)
    expect(loadDisplayState(handle.db, 'kitchen')).toBeUndefined()
  })
})

describe('updateDisplay', () => {
  it('follows a change of week start: weekStartOf, and a pinned week moves to its new first day', () => {
    const { control, stateUpdates } = setup()
    control.applyCommand('hallway', { type: 'set_week', week: '2026-12-07' })
    stateUpdates.mockClear()

    expect(control.weekStartOf('hallway')).toBe('monday')
    control.updateDisplay('hallway', { month_return_minutes: RETURN_MINUTES, week_start: 'sunday' })

    expect(control.weekStartOf('hallway')).toBe('sunday')
    expect(control.weekStartOf('kitchen')).toBe('sunday')
    expect(stateUpdates).toHaveBeenCalledTimes(1)
    expect(control.getState('hallway').week).toBe('2026-12-06')
  })

  it('reverts a week pinned for longer than the new limit, and leaves a recent one', () => {
    const { control } = setup()
    control.applyCommand('hallway', { type: 'set_week', week: '2026-12-07' })
    vi.advanceTimersByTime(10 * MINUTE)

    control.updateDisplay('hallway', { month_return_minutes: 30, week_start: 'monday' })
    expect(control.getState('hallway').week).toBe('2026-12-07')
    control.updateDisplay('hallway', { month_return_minutes: 5, week_start: 'monday' })
    expect(control.getState('hallway')).toMatchObject({ week: null, week_set_at: null })
  })

  it('refuses an unknown display for weekStartOf', () => {
    expect(() => setup().control.weekStartOf('garage')).toThrow(UnknownDisplayError)
  })

  it('re-arms the timer for a longer limit', () => {
    const { control, stateUpdates } = setup()
    control.applyCommand('hallway', setMonth('2026-12'))
    stateUpdates.mockClear()

    control.updateDisplay('hallway', { month_return_minutes: 30, week_start: 'monday' })
    vi.advanceTimersByTime(RETURN_MINUTES * MINUTE)
    expect(stateUpdates).not.toHaveBeenCalled()
    expect(control.getState('hallway').month).toBe('2026-12')

    vi.advanceTimersByTime((30 - RETURN_MINUTES) * MINUTE)
    expect(stateUpdates).toHaveBeenCalledTimes(1)
    expect(control.getState('hallway').month).toBeNull()
  })

  it('re-arms the timer for a shorter limit, counted from when the month was pinned', () => {
    const { control, stateUpdates } = setup()
    control.applyCommand('hallway', setMonth('2026-12'))
    vi.advanceTimersByTime(4 * MINUTE)
    stateUpdates.mockClear()

    control.updateDisplay('hallway', { month_return_minutes: 10, week_start: 'monday' })
    expect(stateUpdates).not.toHaveBeenCalled()
    vi.advanceTimersByTime(6 * MINUTE - 1)
    expect(stateUpdates).not.toHaveBeenCalled()
    vi.advanceTimersByTime(1)

    expect(stateUpdates).toHaveBeenCalledTimes(1)
    expect(control.getState('hallway').month).toBeNull()
  })

  it('reverts at once a month pinned for longer than the new limit, storing and announcing it', () => {
    const { control, handle, stateUpdates } = setup()
    control.applyCommand('hallway', setMonth('2026-12'))
    vi.advanceTimersByTime(10 * MINUTE)
    stateUpdates.mockClear()

    control.updateDisplay('hallway', { month_return_minutes: 5, week_start: 'monday' })

    expect(stateUpdates).toHaveBeenCalledTimes(1)
    expect(stateUpdates).toHaveBeenCalledWith({ displayId: 'hallway', state: expect.objectContaining({ month: null, month_set_at: null }) })
    expect(loadDisplayState(handle.db, 'hallway')!.month).toBeNull()
  })

  it('uses the new limit for a month pinned afterwards, and leaves other displays alone', () => {
    const { control } = setup()
    control.updateDisplay('hallway', { month_return_minutes: 1, week_start: 'monday' })
    control.applyCommand('hallway', setMonth('2026-12'))
    control.applyCommand('kitchen', setMonth('2026-12'))

    vi.advanceTimersByTime(MINUTE)
    expect(control.getState('hallway').month).toBeNull()
    expect(control.getState('kitchen').month).toBe('2026-12')
    vi.advanceTimersByTime(4 * MINUTE)
    expect(control.getState('kitchen').month).toBeNull()
  })

  it('changes nothing visible when no month is pinned', () => {
    const { control, stateUpdates } = setup()
    stateUpdates.mockClear()

    control.updateDisplay('hallway', { month_return_minutes: 1, week_start: 'monday' })

    expect(stateUpdates).not.toHaveBeenCalled()
    expect(vi.getTimerCount()).toBe(0)
  })

  it('throws for an unknown display', () => {
    const { control } = setup()

    expect(() => control.updateDisplay('garage', { month_return_minutes: 5, week_start: 'sunday' })).toThrow(UnknownDisplayError)
  })
})

describe('custom layouts', () => {
  const kitchen: LayoutSummary = { id: 'kitchen', name: 'Kitchen', components: ['week', 'agenda'], photo_feed: null }
  const board: LayoutSummary = { id: 'board', name: 'Board', components: ['month', 'photo'], photo_feed: null }

  function withLayouts(layouts: LayoutSummary[]) {
    const { handle, bus, stateUpdates, log } = setup()
    const control = createDisplayControl({ db: handle.db, displays: DISPLAYS, timeZone: 'Europe/London', bus, layouts, refresh: () => Promise.resolve([]), log })
    controls.push(control)
    return { control, handle, stateUpdates }
  }

  it('shows a layout from set_layout and remembers it', () => {
    const { control, handle } = withLayouts([board, kitchen])

    expect(control.applyCommand('hallway', { type: 'set_layout', layout: 'kitchen' })).toMatchObject({ view: 'custom', layout: 'kitchen' })
    expect(loadDisplayState(handle.db, 'hallway')).toMatchObject({ view: 'custom', layout: 'kitchen' })
  })

  it('refuses a layout that is not in the library, and changes nothing', () => {
    const { control } = withLayouts([kitchen])
    const before = control.getState('hallway')

    expect(() => control.applyCommand('hallway', { type: 'set_layout', layout: 'garage' })).toThrow(UnknownLayoutError)
    expect(() => control.applyCommand('hallway', { type: 'set_layout', layout: 'garage' })).toThrow('Unknown layout "garage"')
    expect(control.getState('hallway')).toEqual(before)
  })

  it('refuses every layout when there are none', () => {
    const { control } = setup()

    expect(() => control.applyCommand('hallway', { type: 'set_layout', layout: 'kitchen' })).toThrow(UnknownLayoutError)
  })

  it('takes up a layout added later with setLayouts', () => {
    const { control } = setup()

    control.setLayouts([kitchen])

    expect(control.applyCommand('hallway', { type: 'set_layout', layout: 'kitchen' }).view).toBe('custom')
  })

  it('takes every display off a layout that is deleted, at once, and announces it', () => {
    const { control, stateUpdates } = withLayouts([board, kitchen])
    control.applyCommand('hallway', { type: 'set_layout', layout: 'kitchen' })
    control.applyCommand('kitchen', { type: 'set_layout', layout: 'board' })
    stateUpdates.mockClear()

    control.setLayouts([board])

    expect(control.getState('hallway')).toMatchObject({ view: 'month', layout: null })
    expect(control.getState('kitchen')).toMatchObject({ view: 'custom', layout: 'board' })
    expect(stateUpdates).toHaveBeenCalledTimes(1)
    expect(stateUpdates.mock.calls[0]![0]).toMatchObject({ displayId: 'hallway', state: { view: 'month' } })
  })

  it('moves the photo on when the layout on the wall is edited to another photo feed, and not otherwise', () => {
    const { handle, bus, stateUpdates } = setup()
    const moved = vi.fn()
    bus.on('photo.next', moved)
    const control = createDisplayControl({ db: handle.db, displays: DISPLAYS, timeZone: 'Europe/London', bus, layouts: [board], refresh: () => Promise.resolve([]) })
    controls.push(control)
    control.applyCommand('hallway', { type: 'set_layout', layout: 'board' })
    stateUpdates.mockClear()
    moved.mockClear()

    control.setLayouts([{ ...board, name: 'Renamed' }])
    expect(moved).not.toHaveBeenCalled()

    control.setLayouts([{ ...board, photo_feed: 'mountains' }])
    expect(moved).toHaveBeenCalledExactlyOnceWith({ displayId: 'hallway' })
  })

  it('moves the photo on when a schedule window with a feed starts on a photo view', () => {
    const { handle, bus } = setup()
    const moved = vi.fn()
    bus.on('photo.next', moved)
    const control = createDisplayControl({ db: handle.db, displays: DISPLAYS, timeZone: 'Europe/London', bus, refresh: () => Promise.resolve([]) })
    controls.push(control)
    control.applyCommand('hallway', { type: 'set_view', view: 'photo' })
    moved.mockClear()

    control.applyCommand('hallway', { type: 'schedule_start', schedule: 'daytime-photos', rule: 0, view: 'photo', photo_feed: 'mountains' })
    expect(moved).toHaveBeenCalledExactlyOnceWith({ displayId: 'hallway' })

    moved.mockClear()
    control.applyCommand('hallway', { type: 'schedule_end', schedule: 'daytime-photos', rule: 0 })
    expect(moved).toHaveBeenCalledExactlyOnceWith({ displayId: 'hallway' })
  })

  it('announces nothing when the layouts change but no display is affected', () => {
    const { control, stateUpdates } = withLayouts([board, kitchen])
    stateUpdates.mockClear()

    control.setLayouts([board, { ...kitchen, name: 'Renamed' }])

    expect(stateUpdates).not.toHaveBeenCalled()
  })

  it('falls back to the month view for a stored custom view whose layout has gone, when it starts', () => {
    const { handle, bus } = setup()
    saveDisplayState(handle.db, 'hallway', { ...defaultDisplayState(), view: 'custom', layout: 'deleted' })

    const control = createDisplayControl({ db: handle.db, displays: DISPLAYS, timeZone: 'Europe/London', bus, layouts: [kitchen], refresh: () => Promise.resolve([]) })
    controls.push(control)

    expect(control.getState('hallway')).toMatchObject({ view: 'month', layout: null })
  })

  it('applies a pinned month to a custom layout with a month, and keeps the view', () => {
    const { control } = withLayouts([board, kitchen])
    control.applyCommand('hallway', { type: 'set_layout', layout: 'board' })

    expect(control.applyCommand('hallway', setMonth('2026-12'))).toMatchObject({ view: 'custom', layout: 'board', month: '2026-12' })

    vi.advanceTimersByTime((RETURN_MINUTES + 1) * MINUTE)
    expect(control.getState('hallway')).toMatchObject({ view: 'custom', month: null })
  })

  it('lets a schedule start put a layout up', () => {
    const { control } = withLayouts([kitchen])

    expect(control.applyCommand('hallway', { type: 'schedule_start', schedule: 'mornings', rule: 0, view: 'custom', layout: 'kitchen' })).toMatchObject({ view: 'custom', layout: 'kitchen', schedule: { layout: 'kitchen' } })
  })
})

describe('cameras', () => {
  const frontDoor = { id: 'front-door', name: 'Front door', url: 'http://go2rtc.local:1984/stream.html?src=front_door', kind: 'page' } as const

  function withCameras() {
    const { handle, bus } = setup()
    const stateUpdates = vi.fn<(payload: { displayId: string, state: DisplayState }) => void>()
    bus.on('state.updated', stateUpdates)
    const control = createDisplayControl({ db: handle.db, displays: DISPLAYS, timeZone: 'Europe/London', bus, cameras: [frontDoor], refresh: () => Promise.resolve([]) })
    controls.push(control)
    return { control, stateUpdates, bus }
  }

  it('shows a camera from the config, and takes it down on time with the screen it woke', () => {
    const { control, stateUpdates } = withCameras()
    control.applyCommand('hallway', { type: 'set_screen', screen: 'off' })

    const shown = control.applyCommand('hallway', { type: 'set_camera', camera: 'front-door', seconds: 30, wake: true })
    expect(shown).toMatchObject({ screen: 'on', camera: { id: 'front-door', name: 'Front door' } })

    stateUpdates.mockClear()
    vi.advanceTimersByTime(30_000)

    expect(control.getState('hallway')).toMatchObject({ screen: 'off', camera: null })
    expect(stateUpdates).toHaveBeenCalledWith({ displayId: 'hallway', state: expect.objectContaining({ camera: null, screen: 'off' }) })
  })

  it('asks for the wall when a camera goes up, so it shows even if the monitor was on one of its own apps, and not when one comes down', () => {
    const { control, bus } = withCameras()
    const shown = vi.fn()
    bus.on('wall.show', shown)

    control.applyCommand('hallway', { type: 'set_camera', camera: 'front-door', seconds: 30, wake: true })
    expect(shown.mock.calls).toEqual([[{ displayId: 'hallway' }]])

    control.applyCommand('hallway', { type: 'set_camera', camera: null, seconds: 30, wake: true })
    expect(shown).toHaveBeenCalledTimes(1)
  })

  it('does not ask for the wall for a camera it refuses, or when a camera runs out', () => {
    const { control, bus } = withCameras()
    const shown = vi.fn()
    bus.on('wall.show', shown)

    expect(() => control.applyCommand('hallway', { type: 'set_camera', camera: 'attic', seconds: 60, wake: true })).toThrow(UnknownCameraError)
    expect(shown).not.toHaveBeenCalled()

    control.applyCommand('hallway', { type: 'set_camera', camera: 'front-door', seconds: 30, wake: true })
    shown.mockClear()
    vi.advanceTimersByTime(30_000)
    expect(shown).not.toHaveBeenCalled()
  })

  it('refuses a camera that is not in the config, and changes nothing', () => {
    const { control } = withCameras()
    const before = control.getState('hallway')

    expect(() => control.applyCommand('hallway', { type: 'set_camera', camera: 'attic', seconds: 60, wake: true })).toThrow(UnknownCameraError)
    expect(() => control.applyCommand('hallway', { type: 'set_camera', camera: 'attic', seconds: 60, wake: true })).toThrow('Unknown camera "attic"')
    expect(control.getState('hallway')).toEqual(before)
  })

  it('refuses every camera when there are none, but taking one down is always fine', () => {
    const { control } = setup()

    expect(() => control.applyCommand('hallway', { type: 'set_camera', camera: 'front-door', seconds: 60, wake: true })).toThrow(UnknownCameraError)
    expect(control.applyCommand('hallway', { type: 'set_camera', camera: null, seconds: 60, wake: true }).camera).toBeNull()
  })
})
