import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Command, DisplayState } from '../../../shared/display'
import { defaultDisplayState } from '../../../server/control/commands'
import { createDisplayControl, UnknownCameraError, UnknownDisplayError, UnknownLayoutError, UnknownScheduleError, UnknownSharedPhotoError } from '../../../server/control/service'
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
  { id: 'hallway', month_return_minutes: RETURN_MINUTES, week_start: 'monday' },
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
      view: 'month', month: null, month_set_at: null, week: null, week_set_at: null, days: null, days_set_at: null, screen: 'on', photo_source: 'immich', last_calendar_view: 'month', brightness: 100, auto_presence: true, auto_brightness: true, overlay: null, preview: null, camera: null, shared: null, layout: null, monitor_input: null, monitor_app: null, schedule: null, schedule_until: null,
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

  it('announces reload to the bus, without a state change', () => {
    const { control, bus, stateUpdates } = setup()
    const reloaded = vi.fn()
    bus.on('display.reload', reloaded)

    control.applyCommand('kitchen', { type: 'reload' })

    expect(reloaded).toHaveBeenCalledWith({ displayId: 'kitchen' })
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

  it('announces set_kiosk to the bus, without a state change', () => {
    const { control, bus, stateUpdates } = setup()
    const asked = vi.fn()
    bus.on('kiosk.set', asked)

    control.applyCommand('kitchen', { type: 'set_kiosk', mode: 'console' })
    control.applyCommand('hallway', { type: 'set_kiosk', mode: 'kiosk' })

    expect(asked.mock.calls).toEqual([[{ displayId: 'kitchen', mode: 'console' }], [{ displayId: 'hallway', mode: 'kiosk' }]])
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
    control.applyCommand('hallway', { type: 'set_view', view: 'week' })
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

    for (const id of ['hallway', 'kitchen']) control.applyCommand(id, { type: 'set_view', view: 'week' })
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

/** A runner's tick for a playlist step showing `view`. */
function tick(view: Extract<Command, { type: 'set_view' }>['view'], over: Record<string, unknown> = {}) {
  return {
    type: 'schedule_tick',
    tick: { schedule: 'mornings', entry: 0, window_start: '2026-10-28T10:00:00.000Z', entry_ends_at: '2026-10-28T18:00:00.000Z', kind: 'playlist', step: 0, wake_on_presence: false, show: { view, layout: null, photo_feed: null }, ...over },
  } as never
}

describe('schedules', () => {
  function withSchedules(library: string[] = ['mornings', 'evenings']) {
    const handle = migratedMemoryDb()
    const bus = createEventBus()
    const stateUpdates = vi.fn()
    bus.on('state.updated', stateUpdates)
    const chosen: [string, string | null][] = []
    const anchor = { value: null as { window_start: string, at: string } | null }
    const control = createDisplayControl({
      db: handle.db,
      displays: DISPLAYS,
      timeZone: 'Europe/London',
      bus,
      refresh: () => Promise.resolve([]),
      scheduleExists: id => library.includes(id),
      chooseSchedule: (displayId, id) => { chosen.push([displayId, id]) },
      nextStepAnchor: () => anchor.value,
    })
    controls.push(control)
    return { control, stateUpdates, chosen, anchor, handle }
  }

  it('knows the schedules in the library', () => {
    const { control } = withSchedules()

    expect(control.hasSchedule('mornings')).toBe(true)
    expect(control.hasSchedule('nope')).toBe(false)
  })

  it('knows no schedule when the library is not wired', () => {
    expect(setup().control.hasSchedule('mornings')).toBe(false)
  })

  it('saves set_schedule as the display\'s choice, changing no state', () => {
    const { control, chosen, stateUpdates } = withSchedules()
    const before = control.getState('hallway')

    expect(control.applyCommand('hallway', { type: 'set_schedule', schedule: 'mornings' })).toEqual(before)
    expect(control.applyCommand('hallway', { type: 'set_schedule', schedule: null })).toEqual(before)

    expect(chosen).toEqual([['hallway', 'mornings'], ['hallway', null]])
    expect(stateUpdates).not.toHaveBeenCalled()
  })

  it('refuses set_schedule for a schedule that is not in the library, saving nothing', () => {
    const { control, chosen, stateUpdates } = withSchedules()

    expect(() => control.applyCommand('hallway', { type: 'set_schedule', schedule: 'nope' })).toThrow(UnknownScheduleError)
    expect(() => control.applyCommand('hallway', { type: 'set_schedule', schedule: 'nope' })).toThrow('Unknown schedule "nope"')
    expect(chosen).toEqual([])
    expect(stateUpdates).not.toHaveBeenCalled()
  })

  it('applies the runner\'s ticks, announcing and storing the view change', () => {
    const { control, stateUpdates, handle } = withSchedules()

    expect(control.applyCommand('hallway', tick('agenda'))).toMatchObject({ view: 'agenda', schedule: { id: 'mornings', step: 0 } })
    expect(loadDisplayState(handle.db, 'hallway')).toMatchObject({ view: 'agenda', schedule: { id: 'mornings' } })
    expect(stateUpdates).toHaveBeenCalledTimes(1)
  })

  it('turns next_step into the anchor the runner works out, which also ends a pause', () => {
    const { control, anchor } = withSchedules()
    control.applyCommand('hallway', tick('agenda'))
    control.applyCommand('hallway', { type: 'pause_schedule', minutes: null })
    anchor.value = { window_start: '2026-10-28T10:00:00.000Z', at: '2026-10-28T11:30:00.000Z' }

    expect(control.applyCommand('hallway', { type: 'next_step' }).schedule).toMatchObject({ anchor: anchor.value, paused_by: null, paused_until: null })
  })

  it('does nothing for next_step when there is no anchor', () => {
    const { control, stateUpdates } = withSchedules()
    control.applyCommand('hallway', tick('agenda'))
    stateUpdates.mockClear()

    control.applyCommand('hallway', { type: 'next_step' })

    expect(control.getState('hallway').schedule?.anchor).toBeNull()
    expect(stateUpdates).not.toHaveBeenCalled()
  })

  it('pauses a schedule for the display\'s resume_after_minutes after a view chosen by hand, and updateDisplay changes it', () => {
    const handle = migratedMemoryDb()
    const control = createDisplayControl({ db: handle.db, displays: [{ ...DISPLAYS[0], resume_after_minutes: 10 }, DISPLAYS[1]], timeZone: 'Europe/London', bus: createEventBus(), refresh: () => Promise.resolve([]) })
    controls.push(control)
    control.applyCommand('hallway', tick('agenda'))

    control.applyCommand('hallway', { type: 'set_view', view: 'week' })
    expect(control.getState('hallway').schedule?.paused_until).toBe(new Date(START.getTime() + 10 * MINUTE).toISOString())

    control.updateDisplay('hallway', { month_return_minutes: RETURN_MINUTES, week_start: 'monday', resume_after_minutes: 45 })
    control.applyCommand('hallway', { type: 'set_view', view: 'photo' })
    expect(control.getState('hallway').schedule?.paused_until).toBe(new Date(START.getTime() + 45 * MINUTE).toISOString())
  })
})

describe('the store', () => {
  it('loads a document stored before last_calendar_view existed, with month for it', () => {
    const handle = migratedMemoryDb()
    const old = { view: 'photo', month: null, month_set_at: null, week: null, week_set_at: null, screen: 'on', photo_source: 'immich', brightness: 100, auto_presence: true, auto_brightness: true, overlay: null, preview: null }
    handle.db.insert(displayState).values({ displayId: 'hallway', state: old as never, updatedAt: new Date() }).run()

    expect(loadDisplayState(handle.db, 'hallway')).toEqual({ ...old, last_calendar_view: 'month', days: null, days_set_at: null, camera: null, shared: null, layout: null, monitor_input: null, monitor_app: null, schedule: null, schedule_until: null })
  })

  it('loads a document stored with the old YAML schedule window and schedules_off, with no schedule', () => {
    const handle = migratedMemoryDb()
    const old = { ...defaultDisplayState(), schedules_off: ['mornings'], schedule: { schedule: 'mornings', rule: 0, view: 'agenda', return_view: 'month', layout: null, return_layout: null, photo_feed: null } }
    handle.db.insert(displayState).values({ displayId: 'hallway', state: old as never, updatedAt: new Date() }).run()

    expect(loadDisplayState(handle.db, 'hallway')).toEqual(defaultDisplayState())
  })

  it('saves and loads a state', () => {
    const handle = migratedMemoryDb()
    const state = { view: 'week', month: null, month_set_at: null, week: null, week_set_at: null, days: null, days_set_at: null, screen: 'off', photo_source: 'local', last_calendar_view: 'week', brightness: 20, auto_presence: false, auto_brightness: true, overlay: null, preview: null, camera: null, shared: null, layout: null, monitor_input: null, monitor_app: null, schedule: null, schedule_until: null } as const

    saveDisplayState(handle.db, 'hallway', state)

    expect(loadDisplayState(handle.db, 'hallway')).toEqual(state)
    expect(loadDisplayState(handle.db, 'kitchen')).toBeUndefined()
  })
})

describe('updateDisplay', () => {
  it('follows a change of week start: weekStartOf, and a pinned week moves to its new first day', () => {
    const { control, stateUpdates } = setup()
    control.applyCommand('hallway', { type: 'set_view', view: 'week' })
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
    control.applyCommand('hallway', { type: 'set_view', view: 'week' })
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

  it('moves the photo on when a step with a feed starts on a photo view, and when it ends', () => {
    const { handle, bus } = setup()
    const moved = vi.fn()
    bus.on('photo.next', moved)
    const control = createDisplayControl({ db: handle.db, displays: DISPLAYS, timeZone: 'Europe/London', bus, refresh: () => Promise.resolve([]) })
    controls.push(control)
    control.applyCommand('hallway', { type: 'set_view', view: 'photo' })
    moved.mockClear()

    control.applyCommand('hallway', tick('photo', { show: { view: 'photo', layout: null, photo_feed: 'mountains' } }))
    expect(moved).toHaveBeenCalledExactlyOnceWith({ displayId: 'hallway' })

    moved.mockClear()
    control.applyCommand('hallway', tick('photo', { step: 1 }))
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

  it('lets a schedule tick put a layout up', () => {
    const { control } = withLayouts([kitchen])

    expect(control.applyCommand('hallway', tick('custom', { show: { view: 'custom', layout: 'kitchen', photo_feed: null } }))).toMatchObject({ view: 'custom', layout: 'kitchen', schedule: { id: 'mornings' } })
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

describe('shared photos', () => {
  const A = 'a'.repeat(64)
  const B = 'b'.repeat(64)
  const C = 'c'.repeat(64)

  function withSharing(options: { exists?: (id: string) => boolean, durations?: (id: string) => number | null, interval?: number, hold?: number, handle?: ReturnType<typeof migratedMemoryDb> } = {}) {
    const { handle, bus, stateUpdates, photoNext } = setup(options.handle)
    const wallShow = vi.fn()
    bus.on('wall.show', wallShow)
    const control = createDisplayControl({
      db: handle.db,
      displays: DISPLAYS,
      timeZone: 'Europe/London',
      bus,
      refresh: () => Promise.resolve([]),
      photoIntervalSeconds: () => options.interval ?? 60,
      shareHoldMinutes: () => options.hold ?? 5,
      ...(options.exists ? { sharedPhotoExists: options.exists } : {}),
      ...(options.durations ? { sharedDurationMs: options.durations } : {}),
    })
    controls.push(control)
    return { control, handle, bus, stateUpdates, photoNext, wallShow }
  }

  it('shows the photos for the config hold, and puts the wall back on time', () => {
    const { control, stateUpdates } = withSharing()
    control.applyCommand('hallway', { type: 'set_view', view: 'agenda' })
    control.applyCommand('hallway', { type: 'set_screen', screen: 'off' })

    const shown = control.applyCommand('hallway', { type: 'show_shared', photos: [A, B], wake: true })
    expect(shown).toMatchObject({ view: 'photo', screen: 'on', shared: { photos: [A, B], index: 0, restore_view: 'agenda', restore_screen: true, until: new Date(START.getTime() + 5 * MINUTE).toISOString() } })

    stateUpdates.mockClear()
    vi.advanceTimersByTime(5 * MINUTE - 1)
    expect(control.getState('hallway').shared).not.toBeNull()
    vi.advanceTimersByTime(1)

    expect(control.getState('hallway')).toMatchObject({ view: 'agenda', screen: 'off', shared: null })
    expect(stateUpdates).toHaveBeenCalledWith({ displayId: 'hallway', state: expect.objectContaining({ shared: null, view: 'agenda' }) })
  })

  it('uses the config hold and photo interval as they are when the command arrives', () => {
    const { control } = withSharing({ hold: 15, interval: 600 })

    // Four photos at ten minutes each is longer than the 15 minute hold, so it is stretched.
    const shown = control.applyCommand('hallway', { type: 'show_shared', photos: [A, B, C, A], wake: true })

    expect(shown.shared!.until).toBe(new Date(START.getTime() + 40 * MINUTE).toISOString())
  })

  it('asks for the length of a shared video when the command arrives, and stretches the hold by it', () => {
    const asked: string[] = []
    const { control } = withSharing({ hold: 1, interval: 60, durations: (id) => { asked.push(id); return id === B ? 3 * MINUTE : null } })

    const shown = control.applyCommand('hallway', { type: 'show_shared', photos: [A, B], wake: true })

    expect(asked).toEqual([A, B])
    // A still has the one minute interval, the video its three minutes and a second (rounded up to the second).
    expect(shown.shared!.until).toBe(new Date(START.getTime() + (60 + 181) * 1000).toISOString())
  })

  it('holds until someone changes the wall with minutes null, with no timer', () => {
    const { control } = withSharing()
    control.applyCommand('hallway', { type: 'show_shared', photos: [A], minutes: null, wake: true })

    vi.advanceTimersByTime(48 * 60 * MINUTE)

    expect(control.getState('hallway').shared).toMatchObject({ photos: [A], until: null })
  })

  it('refuses a photo that is not stored, naming it, and changes nothing', () => {
    const { control, wallShow, photoNext } = withSharing({ exists: id => id === A })
    const before = control.getState('hallway')

    expect(() => control.applyCommand('hallway', { type: 'show_shared', photos: [A, B], wake: true })).toThrow(UnknownSharedPhotoError)
    expect(() => control.applyCommand('hallway', { type: 'show_shared', photos: [A, B], wake: true })).toThrow(`Unknown shared photo "${B}"`)
    expect(control.getState('hallway')).toEqual(before)
    expect(wallShow).not.toHaveBeenCalled()
    expect(photoNext).not.toHaveBeenCalled()
  })

  it('accepts every id when nothing says which are stored', () => {
    const { control } = withSharing()

    expect(control.applyCommand('hallway', { type: 'show_shared', photos: [A], wake: true }).shared).not.toBeNull()
  })

  it('emits photo.next and wall.show when a share goes up, and neither when it ends or moves on', () => {
    const { control, wallShow, photoNext } = withSharing()

    control.applyCommand('hallway', { type: 'show_shared', photos: [A, B], wake: true })
    expect(photoNext.mock.calls).toEqual([[{ displayId: 'hallway' }]])
    expect(wallShow.mock.calls).toEqual([[{ displayId: 'hallway' }]])

    control.advanceShared('hallway')
    control.applyCommand('hallway', { type: 'end_shared' })
    vi.advanceTimersByTime(10 * MINUTE)
    expect(photoNext).toHaveBeenCalledTimes(1)
    expect(wallShow).toHaveBeenCalledTimes(1)
  })

  it('emits photo.next again when a share replaces a share', () => {
    const { control, photoNext } = withSharing()
    control.applyCommand('hallway', { type: 'show_shared', photos: [A], wake: true })

    control.applyCommand('hallway', { type: 'show_shared', photos: [B], wake: true })

    expect(photoNext).toHaveBeenCalledTimes(2)
  })

  it('moves on with advanceShared, stops on the last photo, and emits nothing itself', () => {
    const { control, photoNext, stateUpdates } = withSharing()
    control.applyCommand('hallway', { type: 'show_shared', photos: [A, B], wake: true })
    photoNext.mockClear()

    control.advanceShared('hallway')
    expect(control.getState('hallway').shared!.index).toBe(1)
    control.advanceShared('hallway')
    expect(control.getState('hallway').shared!.index).toBe(1)

    expect(photoNext).not.toHaveBeenCalled()
    expect(stateUpdates).toHaveBeenLastCalledWith({ displayId: 'hallway', state: expect.objectContaining({ shared: expect.objectContaining({ index: 1 }) }) })
  })

  it('does nothing in advanceShared without a share, or for an unknown display, and never throws', () => {
    const { control, stateUpdates } = withSharing()
    const before = control.getState('hallway')
    stateUpdates.mockClear()

    expect(() => control.advanceShared('hallway')).not.toThrow()
    expect(() => control.advanceShared('attic')).not.toThrow()

    expect(control.getState('hallway')).toEqual(before)
    expect(stateUpdates).not.toHaveBeenCalled()
  })

  it('moves the share on when the photo on show is forgotten, and ends it with its restore when none are left', () => {
    const { control, photoNext } = withSharing()
    control.applyCommand('hallway', { type: 'set_view', view: 'agenda' })
    control.applyCommand('hallway', { type: 'show_shared', photos: [A, B], wake: true })
    photoNext.mockClear()

    // The one on show goes: the share carries on with the next one, in the same place, and the wall is told to move on.
    control.applyCommand('hallway', { type: 'shared_forget', photo: A })
    expect(control.getState('hallway').shared).toMatchObject({ photos: [B], index: 0 })
    expect(photoNext).toHaveBeenCalledTimes(1)

    // The last one goes: the wall goes back.
    control.applyCommand('hallway', { type: 'shared_forget', photo: B })
    expect(control.getState('hallway')).toMatchObject({ shared: null, view: 'agenda' })
    expect(photoNext).toHaveBeenCalledTimes(1)
  })

  it('does not emit photo.next when a photo that is not on show is forgotten', () => {
    const { control, photoNext } = withSharing()
    control.applyCommand('hallway', { type: 'show_shared', photos: [A, B, C], wake: true })
    photoNext.mockClear()

    control.applyCommand('hallway', { type: 'shared_forget', photo: C })
    control.applyCommand('hallway', { type: 'shared_forget', photo: 'd'.repeat(64) })

    expect(control.getState('hallway').shared).toMatchObject({ photos: [A, B], index: 0 })
    expect(photoNext).not.toHaveBeenCalled()
  })

  it('stores the share, so a restart keeps it', () => {
    const first = withSharing()
    first.control.applyCommand('hallway', { type: 'show_shared', photos: [A, B], wake: true })
    first.control.stop()

    const again = withSharing({ handle: first.handle })

    expect(again.control.getState('hallway').shared).toMatchObject({ photos: [A, B] })
  })

  it('ends a share whose time passed while the server was down, as it starts', () => {
    const handle = migratedMemoryDb()
    const first = withSharing({ handle })
    first.control.applyCommand('hallway', { type: 'set_view', view: 'week' })
    first.control.applyCommand('hallway', { type: 'set_screen', screen: 'off' })
    first.control.applyCommand('hallway', { type: 'show_shared', photos: [A], minutes: 5, wake: true })
    first.control.stop()

    vi.setSystemTime(new Date(START.getTime() + 10 * MINUTE))
    const again = withSharing({ handle })

    expect(again.control.getState('hallway')).toMatchObject({ shared: null, view: 'week', screen: 'off' })
    expect(loadDisplayState(handle.db, 'hallway')).toMatchObject({ shared: null, view: 'week' })
  })

  it('re-arms its timer for a share that is still running after a restart', () => {
    const handle = migratedMemoryDb()
    const first = withSharing({ handle })
    first.control.applyCommand('hallway', { type: 'show_shared', photos: [A], minutes: 5, wake: true })
    first.control.stop()

    vi.setSystemTime(new Date(START.getTime() + 2 * MINUTE))
    const again = withSharing({ handle })
    vi.advanceTimersByTime(3 * MINUTE)

    expect(again.control.getState('hallway').shared).toBeNull()
  })

  it('ends on a change of view, which is stored', () => {
    const { control, handle } = withSharing()
    control.applyCommand('hallway', { type: 'show_shared', photos: [A], wake: true })

    control.applyCommand('hallway', { type: 'set_view', view: 'week' })

    expect(loadDisplayState(handle.db, 'hallway')).toMatchObject({ view: 'week', shared: null })
  })
})

describe('setDisplays', () => {
  it('adds a display with its initial_state, and arms its timer', () => {
    const { control, stateUpdates } = setup()

    const added = control.setDisplays([...DISPLAYS, { id: 'den', month_return_minutes: 10, week_start: 'monday', initial_state: { view: 'agenda' } }])

    expect(added).toEqual(['den'])
    expect(control.hasDisplay('den')).toBe(true)
    expect(control.getState('den')).toMatchObject({ view: 'agenda' })
    // The new display's month return works: a pinned month reverts after its 10 minutes.
    control.applyCommand('den', setMonth('2026-12'))
    stateUpdates.mockClear()
    vi.advanceTimersByTime(10 * MINUTE)
    expect(control.getState('den').month).toBeNull()
  })

  it('drops a removed display, with its timer', () => {
    const { control, stateUpdates } = setup()
    control.applyCommand('kitchen', setMonth('2026-12'))

    control.setDisplays([DISPLAYS[0]])

    expect(control.hasDisplay('kitchen')).toBe(false)
    expect(() => control.getState('kitchen')).toThrow(UnknownDisplayError)
    expect(() => control.applyCommand('kitchen', setMonth('2026-11'))).toThrow(UnknownDisplayError)
    stateUpdates.mockClear()
    vi.advanceTimersByTime(60 * MINUTE)
    expect(stateUpdates).not.toHaveBeenCalled()
    expect(control.hasDisplay('hallway')).toBe(true)
  })

  it('gives the others their new month return and week start', () => {
    const { control } = setup()
    control.applyCommand('hallway', setMonth('2026-12'))

    control.setDisplays([{ ...DISPLAYS[0], month_return_minutes: 60, week_start: 'sunday' }, DISPLAYS[1]])

    expect(control.weekStartOf('hallway')).toBe('sunday')
    vi.advanceTimersByTime(30 * MINUTE)
    expect(control.getState('hallway').month).toBe('2026-12')
    vi.advanceTimersByTime(31 * MINUTE)
    expect(control.getState('hallway').month).toBeNull()
  })

  it('starts a display that is added again afresh from its initial_state', () => {
    const { control } = setup()
    control.setDisplays([DISPLAYS[0]])
    control.setDisplays([...DISPLAYS])

    expect(control.getState('kitchen')).toMatchObject({ view: 'month' })
  })

  it('applies layout changes to the displays there are now', () => {
    const { control } = setup()
    control.setDisplays([DISPLAYS[0]])

    expect(() => control.setLayouts([])).not.toThrow()
  })
})
