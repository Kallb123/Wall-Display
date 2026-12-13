import { describe, expect, it } from 'vitest'
import { displayStateSchema } from '../../../shared/display'
import type { Command, DisplayState, View } from '../../../shared/display'
import { defaultDisplayState, expireState, initialDisplayState, nextExpiry, reduceCommand } from '../../../server/control/commands'
import type { ControlCommand, ControlContext } from '../../../server/control/commands'
import type { LayoutSummary } from '../../../shared/layouts'

// The rules for what each command does and what time takes away, with a clock
// set by the test. Europe/London, while the process itself runs in Auckland.

const MINUTE = 60_000
const RETURN_MINUTES = 15

/** Wed 28 Oct 2026, 12:00 in London (GMT). */
const NOW = new Date('2026-10-28T12:00:00Z')

function ctx(now: Date | string = NOW, monthReturnMinutes = RETURN_MINUTES, weekStart: ControlContext['weekStart'] = 'monday', photosConfigured = true, layouts: LayoutSummary[] = []): ControlContext {
  return { now: new Date(now), timeZone: 'Europe/London', monthReturnMinutes, weekStart, photosConfigured, layouts }
}

function state(overrides: Partial<DisplayState> = {}): DisplayState {
  return { ...defaultDisplayState(), ...overrides }
}

/** A month pinned at `at`, which is the default now. */
function pinned(month: string, at: Date | string = NOW, overrides: Partial<DisplayState> = {}): DisplayState {
  return state({ view: 'month', month, month_set_at: new Date(at).toISOString(), ...overrides })
}

const setMonth = (month: string): Command => ({ type: 'set_month', month })

/** The pinned month after the commands, run one after the other from `start`. */
function monthAfter(start: DisplayState, now: string, ...commands: Command[]): string | null {
  return commands.reduce((current, command) => reduceCommand(current, command, ctx(now)), start).month
}

describe('the default state', () => {
  it('follows the current month in the month view, with the screen on', () => {
    expect(defaultDisplayState()).toMatchObject({ view: 'month', month: null, screen: 'on', overlay: null })
  })
})

describe('initialDisplayState', () => {
  it('is the default state with no config, or an empty block', () => {
    expect(initialDisplayState()).toEqual(defaultDisplayState())
    expect(initialDisplayState({})).toEqual(defaultDisplayState())
  })

  it('takes the view, the photo source and the two policy switches', () => {
    expect(initialDisplayState({ view: 'agenda', photo_source: 'local', auto_presence: false, auto_brightness: false })).toEqual({
      ...defaultDisplayState(),
      view: 'agenda',
      last_calendar_view: 'agenda',
      photo_source: 'local',
      auto_presence: false,
      auto_brightness: false,
    })
  })

  it('changes only what it is given', () => {
    expect(initialDisplayState({ auto_presence: false })).toEqual({ ...defaultDisplayState(), auto_presence: false })
  })

  it('makes a view that can be returned to the last calendar view as well', () => {
    for (const view of ['month', 'week', 'week_parts', 'week_photo', 'agenda', 'night'] as const) {
      expect(initialDisplayState({ view })).toMatchObject({ view, last_calendar_view: view })
    }
  })

  it('keeps month as the last calendar view when it starts on the photo frame', () => {
    expect(initialDisplayState({ view: 'photo' })).toMatchObject({ view: 'photo', last_calendar_view: 'month' })
  })
})

describe('set_month', () => {
  it('pins a month and starts the return clock', () => {
    const next = reduceCommand(state(), setMonth('2026-12'), ctx())

    expect(next).toMatchObject({ view: 'month', month: '2026-12', month_set_at: NOW.toISOString() })
  })

  it('shows the month view, whatever view it was on', () => {
    expect(reduceCommand(state({ view: 'agenda' }), setMonth('2026-12'), ctx()).view).toBe('month')
    expect(reduceCommand(state({ view: 'photo' }), setMonth('next'), ctx()).view).toBe('month')
  })

  it('stores the current month as null, however it is asked for', () => {
    const away = pinned('2026-12')

    for (const month of ['current', '2026-10']) {
      expect(reduceCommand(away, setMonth(month), ctx())).toMatchObject({ month: null, month_set_at: null })
    }
  })

  it('steps with prev and next from the pinned month, or from the current one', () => {
    expect(monthAfter(state(), '2026-10-28T12:00:00Z', setMonth('next'))).toBe('2026-11')
    expect(monthAfter(state(), '2026-10-28T12:00:00Z', setMonth('prev'))).toBe('2026-09')
    expect(monthAfter(pinned('2026-12'), '2026-10-28T12:00:00Z', setMonth('next'))).toBe('2027-01')
    expect(monthAfter(pinned('2026-12'), '2026-10-28T12:00:00Z', setMonth('prev'))).toBe('2026-11')
  })

  it('goes back to null when prev or next lands on the current month', () => {
    expect(monthAfter(pinned('2026-11'), '2026-10-28T12:00:00Z', setMonth('prev'))).toBeNull()
    expect(monthAfter(pinned('2026-09'), '2026-10-28T12:00:00Z', setMonth('next'))).toBeNull()
  })

  it('clamps to 12 months either side of the current month', () => {
    expect(monthAfter(state(), '2026-10-28T12:00:00Z', setMonth('2028-01'))).toBe('2027-10')
    expect(monthAfter(state(), '2026-10-28T12:00:00Z', setMonth('2024-01'))).toBe('2025-10')
    expect(monthAfter(state(), '2026-10-28T12:00:00Z', setMonth('2027-10'))).toBe('2027-10')
    expect(monthAfter(state(), '2026-10-28T12:00:00Z', setMonth('2025-10'))).toBe('2025-10')
  })

  it('stays at the edge of the range when stepping past it', () => {
    expect(monthAfter(pinned('2027-10'), '2026-10-28T12:00:00Z', setMonth('next'))).toBe('2027-10')
    expect(monthAfter(pinned('2025-10'), '2026-10-28T12:00:00Z', setMonth('prev'))).toBe('2025-10')
  })

  it('works across the year boundary when it is December', () => {
    const december = '2026-12-10T12:00:00Z'

    expect(monthAfter(state(), december, setMonth('next'))).toBe('2027-01')
    // From January, prev is December, which is the current month.
    expect(monthAfter(pinned('2027-01', december), december, setMonth('prev'))).toBeNull()
    expect(monthAfter(state(), december, setMonth('2028-01'))).toBe('2027-12')
    expect(monthAfter(state(), december, setMonth('2025-11'))).toBe('2025-12')
  })

  it('works across the year boundary when it is January', () => {
    const january = '2027-01-10T12:00:00Z'

    expect(monthAfter(state(), january, setMonth('prev'))).toBe('2026-12')
    expect(monthAfter(pinned('2026-12', january), january, setMonth('next'))).toBeNull()
    expect(monthAfter(state(), january, setMonth('2025-12'))).toBe('2026-01')
    expect(monthAfter(state(), january, setMonth('2028-02'))).toBe('2028-01')
  })

  it('reads the current month in the display zone, not UTC', () => {
    // 23:30 UTC on 30 September is already 1 October in London.
    const lateSeptember = '2026-09-30T23:30:00Z'

    expect(monthAfter(state(), lateSeptember, setMonth('2026-10'))).toBeNull()
    expect(monthAfter(state(), lateSeptember, setMonth('next'))).toBe('2026-11')
  })

  it('restarts the return clock on every pick, even of the same month', () => {
    const first = reduceCommand(state(), setMonth('2026-12'), ctx(NOW))
    const later = new Date(NOW.getTime() + 10 * MINUTE)
    const again = reduceCommand(first, setMonth('2026-12'), ctx(later))

    expect(again.month_set_at).toBe(later.toISOString())
  })
})

describe('when the pinned month goes back to following the current month', () => {
  it('drops it when the view changes away from month', () => {
    const next = reduceCommand(pinned('2026-12'), { type: 'set_view', view: 'agenda' }, ctx())

    expect(next).toMatchObject({ view: 'agenda', month: null, month_set_at: null })
  })

  it('keeps it when the view is set to month again', () => {
    expect(reduceCommand(pinned('2026-12'), { type: 'set_view', view: 'month' }, ctx()).month).toBe('2026-12')
  })

  it('drops it for every other view', () => {
    for (const view of ['week', 'week_parts', 'week_photo', 'agenda', 'photo', 'night'] as const) {
      expect(reduceCommand(pinned('2026-12'), { type: 'set_view', view }, ctx()).month).toBeNull()
    }
  })

  it('goes back exactly at month_return_minutes, not before', () => {
    const start = pinned('2026-12')
    const edge = NOW.getTime() + RETURN_MINUTES * MINUTE

    expect(expireState(start, ctx(new Date(edge - 1))).month).toBe('2026-12')
    expect(expireState(start, ctx(new Date(edge))).month).toBeNull()
    expect(expireState(start, ctx(new Date(edge + 1))).month_set_at).toBeNull()
  })

  it('counts month_return_minutes from the display config', () => {
    const start = pinned('2026-12')

    expect(expireState(start, ctx(new Date(NOW.getTime() + 5 * MINUTE), 5)).month).toBeNull()
    expect(expireState(start, ctx(new Date(NOW.getTime() + 5 * MINUTE), 6)).month).toBe('2026-12')
  })

  it('restarts the clock when the month is changed again', () => {
    const later = new Date(NOW.getTime() + 10 * MINUTE)
    const moved = reduceCommand(pinned('2026-12'), setMonth('next'), ctx(later))
    const edge = later.getTime() + RETURN_MINUTES * MINUTE

    // The first pin would have gone back at 15 minutes; the second has until 25.
    expect(expireState(moved, ctx(new Date(NOW.getTime() + RETURN_MINUTES * MINUTE))).month).toBe('2027-01')
    expect(expireState(moved, ctx(new Date(edge - 1))).month).toBe('2027-01')
    expect(expireState(moved, ctx(new Date(edge))).month).toBeNull()
  })

  it('drops a month that has become the current month when the calendar rolls over', () => {
    const start = pinned('2026-11', '2026-10-31T23:55:00Z')

    expect(expireState(start, ctx('2026-10-31T23:58:00Z')).month).toBe('2026-11')
    // Midnight on 1 November in London (GMT again by then), well inside the 15 minutes.
    expect(expireState(start, ctx('2026-11-01T00:00:00Z'))).toMatchObject({ month: null, month_set_at: null })
  })

  it('drops a month that has fallen out of the 12-month range', () => {
    // Pinned long ago at the edge (a state stored before a restart, say) and the range has moved on.
    const stale = pinned('2027-10', '2026-10-28T12:00:00Z')

    expect(expireState(stale, ctx('2026-10-28T12:05:00Z')).month).toBe('2027-10')
    expect(expireState({ ...stale, month: '2028-01' }, ctx('2026-10-28T12:05:00Z')).month).toBeNull()
    expect(expireState({ ...stale, month: '2024-06' }, ctx('2026-10-28T12:05:00Z')).month).toBeNull()
  })

  it('drops a month that has nothing to count from', () => {
    expect(expireState(state({ month: '2026-12', month_set_at: null }), ctx()).month).toBeNull()
  })

  it('drops a month that is set while the view is not month', () => {
    expect(expireState(pinned('2026-12', NOW, { view: 'week' }), ctx())).toMatchObject({ month: null, month_set_at: null })
  })

  it('clears a set_at left without a month', () => {
    expect(expireState(state({ month: null, month_set_at: NOW.toISOString() }), ctx()).month_set_at).toBeNull()
  })
})

/** A week pinned at `at`, which is the default now. */
function pinnedWeek(week: string, at: Date | string = NOW, overrides: Partial<DisplayState> = {}): DisplayState {
  return state({ view: 'week', week, week_set_at: new Date(at).toISOString(), ...overrides })
}

const setWeek = (week: string): Command => ({ type: 'set_week', week })

// NOW is Wednesday 28 October 2026, so the current week starts on Monday 26 October (Sunday 25 October if weeks start on Sunday).
describe('set_week', () => {
  it('pins the week that holds a date, as its first day, and starts the return clock', () => {
    const next = reduceCommand(state(), setWeek('2026-12-09'), ctx())

    expect(next).toMatchObject({ view: 'week', week: '2026-12-07', week_set_at: NOW.toISOString() })
  })

  it('leaves the month alone', () => {
    expect(reduceCommand(state(), setWeek('2026-12-09'), ctx())).toMatchObject({ month: null, month_set_at: null })
  })

  it('starts weeks on Sunday when the display does', () => {
    expect(reduceCommand(state(), setWeek('2026-12-09'), ctx(NOW, RETURN_MINUTES, 'sunday')).week).toBe('2026-12-06')
  })

  it('shows the week view, whatever view it was on', () => {
    expect(reduceCommand(state({ view: 'agenda' }), setWeek('2026-12-09'), ctx()).view).toBe('week')
    expect(reduceCommand(state({ view: 'photo' }), setWeek('next'), ctx()).view).toBe('week')
  })

  it('stores the current week as null, however it is asked for', () => {
    const away = pinnedWeek('2026-12-07')

    for (const week of ['current', '2026-10-26', '2026-10-28', '2026-11-01']) {
      expect(reduceCommand(away, setWeek(week), ctx())).toMatchObject({ view: 'week', week: null, week_set_at: null })
    }
  })

  it('steps from the current week when none is pinned', () => {
    expect(reduceCommand(state(), setWeek('next'), ctx()).week).toBe('2026-11-02')
    expect(reduceCommand(state(), setWeek('prev'), ctx()).week).toBe('2026-10-19')
  })

  it('steps from the week shown', () => {
    expect(reduceCommand(pinnedWeek('2026-12-07'), setWeek('next'), ctx()).week).toBe('2026-12-14')
    expect(reduceCommand(pinnedWeek('2026-12-07'), setWeek('prev'), ctx()).week).toBe('2026-11-30')
  })

  it('goes back to following the calendar when a step reaches the current week', () => {
    expect(reduceCommand(pinnedWeek('2026-11-02'), setWeek('prev'), ctx()).week).toBeNull()
  })

  it('clamps to 52 weeks either side of the current week', () => {
    expect(reduceCommand(state(), setWeek('2030-01-01'), ctx()).week).toBe('2027-10-25')
    expect(reduceCommand(state(), setWeek('2020-01-01'), ctx()).week).toBe('2025-10-27')
    expect(reduceCommand(pinnedWeek('2027-10-25'), setWeek('next'), ctx()).week).toBe('2027-10-25')
    expect(reduceCommand(pinnedWeek('2025-10-27'), setWeek('prev'), ctx()).week).toBe('2025-10-27')
  })

  it('uses the display time zone for the current week', () => {
    // 23:30 UTC on Sunday 1 November is already Monday 2 November in Auckland, but still Sunday in London.
    const sunday = '2026-11-01T23:30:00Z'
    const auckland = { ...ctx(sunday), timeZone: 'Pacific/Auckland' }

    expect(reduceCommand(state(), setWeek('next'), ctx(sunday)).week).toBe('2026-11-02')
    expect(reduceCommand(state(), setWeek('next'), auckland).week).toBe('2026-11-09')
  })

  it('restarts the return clock on every pick', () => {
    const first = reduceCommand(state(), setWeek('2026-12-07'), ctx(NOW))
    const later = new Date(NOW.getTime() + 10 * MINUTE)

    expect(reduceCommand(first, setWeek('2026-12-07'), ctx(later)).week_set_at).toBe(later.toISOString())
  })
})

describe('the week by part of day view', () => {
  it('is set by set_view, and keeps a pinned week like the week view', () => {
    expect(reduceCommand(state(), { type: 'set_view', view: 'week_parts' }, ctx()).view).toBe('week_parts')
    expect(reduceCommand(pinnedWeek('2026-12-07'), { type: 'set_view', view: 'week_parts' }, ctx())).toMatchObject({ view: 'week_parts', week: '2026-12-07' })
  })

  it('stays on it when the week is changed, and pages from the week shown', () => {
    const start = pinnedWeek('2026-12-07', NOW, { view: 'week_parts' })

    expect(reduceCommand(start, setWeek('next'), ctx())).toMatchObject({ view: 'week_parts', week: '2026-12-14' })
    expect(reduceCommand(state({ view: 'week_parts' }), setWeek('next'), ctx())).toMatchObject({ view: 'week_parts', week: '2026-11-02' })
  })

  it('goes to the week view only when the week is set from another view', () => {
    expect(reduceCommand(state({ view: 'agenda' }), setWeek('next'), ctx()).view).toBe('week')
  })

  it('keeps the pinned week while it is shown, and drops it when another view is set', () => {
    const start = pinnedWeek('2026-12-07', NOW, { view: 'week_parts' })

    expect(expireState(start, ctx()).week).toBe('2026-12-07')
    expect(reduceCommand(start, { type: 'set_view', view: 'month' }, ctx())).toMatchObject({ week: null, week_set_at: null })
  })

  it('goes from week and photo to the photo frame with toggle_photo, and back', () => {
    const photo = reduceCommand(state({ view: 'week_photo' }), { type: 'toggle_photo' }, ctx())

    expect(photo).toMatchObject({ view: 'photo', last_calendar_view: 'week_photo' })
    expect(reduceCommand(photo, { type: 'toggle_photo' }, ctx()).view).toBe('week_photo')
  })

  it('keeps the week and photo view when the week is set, and pins the week', () => {
    expect(reduceCommand(state({ view: 'week_photo' }), setWeek('next'), ctx())).toMatchObject({ view: 'week_photo', week: '2026-11-02' })
  })

  it('is what toggle_photo goes back to', () => {
    const photo = reduceCommand(state({ view: 'week_parts' }), { type: 'toggle_photo' }, ctx())

    expect(photo).toMatchObject({ view: 'photo', last_calendar_view: 'week_parts' })
    expect(reduceCommand(photo, { type: 'toggle_photo' }, ctx()).view).toBe('week_parts')
  })
})

describe('when the pinned week goes back to following the current week', () => {
  it('drops it when the view changes away from week, and keeps it for week', () => {
    expect(reduceCommand(pinnedWeek('2026-12-07'), { type: 'set_view', view: 'month' }, ctx())).toMatchObject({ week: null, week_set_at: null })
    expect(reduceCommand(pinnedWeek('2026-12-07'), { type: 'set_view', view: 'week' }, ctx()).week).toBe('2026-12-07')
  })

  it('drops the month when the week view is asked for, and the week when the month is', () => {
    expect(reduceCommand(pinned('2026-12'), setWeek('next'), ctx())).toMatchObject({ view: 'week', month: null, week: '2026-11-02' })
    expect(reduceCommand(pinnedWeek('2026-12-07'), setMonth('next'), ctx())).toMatchObject({ view: 'month', month: '2026-11', week: null })
  })

  it('goes back exactly at month_return_minutes, not before', () => {
    const start = pinnedWeek('2026-12-07')
    const edge = NOW.getTime() + RETURN_MINUTES * MINUTE

    expect(expireState(start, ctx(new Date(edge - 1))).week).toBe('2026-12-07')
    expect(expireState(start, ctx(new Date(edge)))).toMatchObject({ week: null, week_set_at: null })
  })

  it('drops a week that has become the current week when the calendar rolls over', () => {
    const start = pinnedWeek('2026-11-02', '2026-11-01T23:50:00Z')

    expect(expireState(start, ctx('2026-11-01T23:58:00Z')).week).toBe('2026-11-02')
    expect(expireState(start, ctx('2026-11-02T00:00:00Z')).week).toBeNull()
  })

  it('drops a week that has fallen out of the 52-week range', () => {
    const stale = pinnedWeek('2027-10-25')

    expect(expireState(stale, ctx('2026-10-28T12:05:00Z')).week).toBe('2027-10-25')
    expect(expireState({ ...stale, week: '2027-11-01' }, ctx('2026-10-28T12:05:00Z')).week).toBeNull()
    expect(expireState({ ...stale, week: '2025-10-20' }, ctx('2026-10-28T12:05:00Z')).week).toBeNull()
  })

  it('drops a week with nothing to count from, one set outside the week view, and a stray set_at', () => {
    expect(expireState(state({ view: 'week', week: '2026-12-07', week_set_at: null }), ctx()).week).toBeNull()
    expect(expireState(pinnedWeek('2026-12-07', NOW, { view: 'month' }), ctx()).week).toBeNull()
    expect(expireState(state({ week: null, week_set_at: NOW.toISOString() }), ctx()).week_set_at).toBeNull()
  })

  it('moves a pinned week to the first day of its week when the display\'s week start changes', () => {
    const monday = pinnedWeek('2026-12-07')

    expect(expireState(monday, ctx(NOW, RETURN_MINUTES, 'sunday')).week).toBe('2026-12-06')
    expect(expireState(pinnedWeek('2026-12-06'), ctx(NOW, RETURN_MINUTES, 'monday')).week).toBe('2026-11-30')
    // Re-aligned onto the current week, it is no longer a pin.
    expect(expireState(pinnedWeek('2026-10-26'), ctx(NOW, RETURN_MINUTES, 'sunday'))).toMatchObject({ week: null, week_set_at: null })
  })

  it('counts down to the earlier of the month and the week in nextExpiry', () => {
    const later = new Date(NOW.getTime() + 5 * MINUTE)
    const both = state({ view: 'week', week: '2026-12-07', week_set_at: later.toISOString() })

    expect(nextExpiry(both, ctx())?.getTime()).toBe(later.getTime() + RETURN_MINUTES * MINUTE)
  })
})

describe('next_view', () => {
  const viewsFrom = (view: DisplayState['view'], photosConfigured = true) => reduceCommand(state({ view }), { type: 'next_view' }, ctx(NOW, RETURN_MINUTES, 'monday', photosConfigured)).view

  it('cycles month, agenda, week, week by part of day, week and photo and back', () => {
    expect(viewsFrom('month')).toBe('agenda')
    expect(viewsFrom('agenda')).toBe('week')
    expect(viewsFrom('week')).toBe('week_parts')
    expect(viewsFrom('week_parts')).toBe('week_photo')
    expect(viewsFrom('week_photo')).toBe('month')
  })

  it('skips the week and photo view when no photo source is set up', () => {
    expect(viewsFrom('week_parts', false)).toBe('month')
    expect(viewsFrom('month', false)).toBe('agenda')
    // A display left on it (set_view still allows it) moves on to the first view.
    expect(viewsFrom('week_photo', false)).toBe('month')
  })

  it('goes to the first calendar view from photo and night', () => {
    expect(viewsFrom('photo')).toBe('month')
    expect(viewsFrom('night')).toBe('month')
  })

  it('drops the pinned month when it leaves the month view', () => {
    expect(reduceCommand(pinned('2026-12'), { type: 'next_view' }, ctx())).toMatchObject({ view: 'agenda', month: null, month_set_at: null })
  })
})

describe('the other commands', () => {
  it('set the screen, brightness and photo source', () => {
    expect(reduceCommand(state(), { type: 'set_screen', screen: 'off' }, ctx()).screen).toBe('off')
    expect(reduceCommand(state(), { type: 'set_brightness', brightness: 30 }, ctx()).brightness).toBe(30)
    expect(reduceCommand(state(), { type: 'set_photo_source', photo_source: 'google' }, ctx()).photo_source).toBe('google')
  })

  it('switch the automatic policies on and off', () => {
    expect(defaultDisplayState()).toMatchObject({ auto_presence: true, auto_brightness: true })

    const off = reduceCommand(state(), { type: 'set_auto_presence', auto_presence: false }, ctx())
    expect(off).toMatchObject({ auto_presence: false, auto_brightness: true })
    expect(reduceCommand(off, { type: 'set_auto_presence', auto_presence: true }, ctx()).auto_presence).toBe(true)

    const dim = reduceCommand(state(), { type: 'set_auto_brightness', auto_brightness: false }, ctx())
    expect(dim).toMatchObject({ auto_presence: true, auto_brightness: false })
    expect(reduceCommand(dim, { type: 'set_auto_brightness', auto_brightness: true }, ctx()).auto_brightness).toBe(true)
  })

  it('leave everything else as it was', () => {
    const start = pinned('2026-12', NOW, { brightness: 55 })

    expect(reduceCommand(start, { type: 'set_screen', screen: 'off' }, ctx())).toEqual({ ...start, screen: 'off' })
  })

  it('set_kiosk changes nothing: the Pi\'s screen is the Pi agent\'s', () => {
    const start = state()
    expect(reduceCommand(start, { type: 'set_kiosk', mode: 'console' }, ctx())).toEqual(start)
    expect(reduceCommand(start, { type: 'set_kiosk', mode: 'kiosk' }, ctx())).toEqual(start)
  })

  it('set_presence_camera changes nothing: the switch is the Pi agent\'s', () => {
    const start = defaultDisplayState()
    expect(reduceCommand(start, { type: 'set_presence_camera', on: false }, ctx())).toEqual(start)
  })

  it('show_wall changes nothing: the monitor is the Pi agent\'s', () => {
    const start = defaultDisplayState()
    expect(reduceCommand(start, { type: 'show_wall' }, ctx())).toEqual(start)
  })

  it('monitor_input records what the monitor shows, and its app only when it is something else', () => {
    const start = defaultDisplayState()

    const wall = reduceCommand(start, { type: 'monitor_input', input: 'wall' }, ctx())
    expect(wall).toMatchObject({ monitor_input: 'wall', monitor_app: null })

    const other = reduceCommand(wall, { type: 'monitor_input', input: 'other', app: 'Netflix' }, ctx())
    expect(other).toMatchObject({ monitor_input: 'other', monitor_app: 'Netflix' })
    expect(reduceCommand(other, { type: 'monitor_input', input: 'other', app: null }, ctx())).toMatchObject({ monitor_input: 'other', monitor_app: null })
    expect(reduceCommand(other, { type: 'monitor_input', input: 'other' }, ctx())).toMatchObject({ monitor_input: 'other', monitor_app: null })

    // An app means nothing on the wall, or when nothing is known.
    expect(reduceCommand(other, { type: 'monitor_input', input: 'wall', app: 'Netflix' }, ctx())).toMatchObject({ monitor_input: 'wall', monitor_app: null })
    expect(reduceCommand(other, { type: 'monitor_input', input: null }, ctx())).toMatchObject({ monitor_input: null, monitor_app: null })
  })

  it('monitor_input leaves everything else as it was', () => {
    const start = pinned('2026-12', NOW, { brightness: 55 })
    expect(reduceCommand(start, { type: 'monitor_input', input: 'other' }, ctx())).toEqual({ ...start, monitor_input: 'other' })
  })

  it('photo_next and refresh change nothing', () => {
    const start = pinned('2026-12')

    expect(reduceCommand(start, { type: 'photo_next' }, ctx())).toBe(start)
    expect(reduceCommand(start, { type: 'refresh' }, ctx())).toBe(start)
  })

  it('does not change the input state', () => {
    const start = pinned('2026-12')
    const copy = structuredClone(start)

    reduceCommand(start, { type: 'set_view', view: 'agenda' }, ctx())

    expect(start).toEqual(copy)
  })
})

describe('toggle_photo', () => {
  const toggle: Command = { type: 'toggle_photo' }
  const view = (start: DisplayState, ...commands: Command[]) => commands.reduce((current, command) => reduceCommand(current, command, ctx()), start)

  it('defaults last_calendar_view to month', () => {
    expect(defaultDisplayState().last_calendar_view).toBe('month')
  })

  it('goes to the photo frame, remembering the view it replaced', () => {
    const next = reduceCommand(state({ view: 'week' }), toggle, ctx())

    expect(next).toMatchObject({ view: 'photo', last_calendar_view: 'week' })
  })

  it('goes back to that view from the photo frame, and round again', () => {
    const photo = view(state({ view: 'agenda' }), toggle)
    const back = view(photo, toggle)

    expect(back).toMatchObject({ view: 'agenda', last_calendar_view: 'agenda' })
    expect(view(back, toggle)).toMatchObject({ view: 'photo', last_calendar_view: 'agenda' })
  })

  it('remembers a view picked by any command, such as next_view and set_view', () => {
    const start = state({ view: 'month' })

    expect(view(start, { type: 'next_view' }).last_calendar_view).toBe('agenda')
    expect(view(start, { type: 'set_view', view: 'night' }).last_calendar_view).toBe('night')
    expect(view(start, { type: 'set_view', view: 'night' }, toggle, toggle).view).toBe('night')
  })

  it('remembers the view when set_view photo replaces it, so the toggle goes back to it', () => {
    const photo = view(state({ view: 'week' }), { type: 'set_view', view: 'photo' })

    expect(photo).toMatchObject({ view: 'photo', last_calendar_view: 'week' })
    expect(view(photo, toggle).view).toBe('week')
  })

  it('keeps the last view while the photo frame is on, whatever else changes', () => {
    const photo = view(state({ view: 'week' }), toggle)

    expect(view(photo, { type: 'set_brightness', brightness: 30 }, { type: 'set_photo_source', photo_source: 'local' }, { type: 'photo_next' }).last_calendar_view).toBe('week')
  })

  it('goes to month from the photo frame when nothing else was ever shown', () => {
    expect(reduceCommand(state({ view: 'photo' }), toggle, ctx()).view).toBe('month')
  })

  it('takes a month pinned for the month view away with it, as any change of view does', () => {
    const next = reduceCommand(pinned('2026-12'), toggle, ctx())

    expect(next).toMatchObject({ view: 'photo', month: null, month_set_at: null, last_calendar_view: 'month' })
  })

  it('works for a state stored before last_calendar_view existed', () => {
    // The schema fills the default in, as when a stored document is read; the view it was on is learned from the commands.
    const stored = displayStateSchema.parse({ view: 'week', screen: 'on' })

    expect(reduceCommand(stored, toggle, ctx())).toMatchObject({ view: 'photo', last_calendar_view: 'week' })
  })

  it('does not change the other fields', () => {
    const start = state({ view: 'month', brightness: 40, photo_source: 'local' })

    expect(reduceCommand(start, toggle, ctx())).toEqual({ ...start, view: 'photo' })
  })
})

describe('the overlay', () => {
  const overlay = (text: string, extra: { icon?: string, ttl?: number } = {}): Command => ({ type: 'set_overlay', overlay: { text, ...extra } })

  it('with a ttl lasts that many seconds', () => {
    const next = reduceCommand(state(), overlay('Bins out tonight', { icon: 'trash', ttl: 3600 }), ctx())

    expect(next.overlay).toEqual({ text: 'Bins out tonight', icon: 'trash', until: '2026-10-28T13:00:00.000Z' })
  })

  it('without a ttl stays until cleared, and without an icon has none', () => {
    const next = reduceCommand(state(), overlay('Hello'), ctx())

    expect(next.overlay).toEqual({ text: 'Hello', icon: null, until: null })
    expect(expireState(next, ctx('2030-01-01T00:00:00Z')).overlay).not.toBeNull()
  })

  it('goes at its until, not before', () => {
    const next = reduceCommand(state(), overlay('Hello', { ttl: 60 }), ctx())

    expect(expireState(next, ctx('2026-10-28T12:00:59.999Z')).overlay).not.toBeNull()
    expect(expireState(next, ctx('2026-10-28T12:01:00Z')).overlay).toBeNull()
  })

  it('is cleared by null', () => {
    const shown = reduceCommand(state(), overlay('Hello'), ctx())

    expect(reduceCommand(shown, { type: 'set_overlay', overlay: null }, ctx()).overlay).toBeNull()
  })

  it('is replaced by a new one', () => {
    const shown = reduceCommand(state(), overlay('One', { ttl: 60 }), ctx())

    expect(reduceCommand(shown, overlay('Two'), ctx()).overlay).toEqual({ text: 'Two', icon: null, until: null })
  })
})

describe('preview_special_day', () => {
  const previewDay = (id: string, seconds = 60): Command => ({ type: 'preview_special_day', id, seconds })
  const previewScene = (scene: string, seconds = 60): Command => ({ type: 'preview_special_day', scene, seconds })

  it('previews a special day for the seconds asked', () => {
    expect(reduceCommand(state(), previewDay('christmas', 90), ctx()).preview).toEqual({ special_day: 'christmas', until: '2026-10-28T12:01:30.000Z' })
  })

  it('previews a scene for the seconds asked', () => {
    expect(reduceCommand(state(), previewScene('birthday', 5), ctx()).preview).toEqual({ scene: 'birthday', until: '2026-10-28T12:00:05.000Z' })
  })

  it('has nothing running to begin with', () => {
    expect(defaultDisplayState().preview).toBeNull()
  })

  it('replaces a preview that is running, whichever kind it was', () => {
    const first = reduceCommand(state(), previewDay('christmas', 600), ctx())
    const second = reduceCommand(first, previewScene('birthday', 30), ctx())

    expect(second.preview).toEqual({ scene: 'birthday', until: '2026-10-28T12:00:30.000Z' })
    expect(reduceCommand(second, previewDay('easter'), ctx()).preview).toEqual({ special_day: 'easter', until: '2026-10-28T12:01:00.000Z' })
  })

  it('changes nothing else about the state', () => {
    const start = pinned('2026-12', NOW, { view: 'month', brightness: 40, overlay: { text: 'Hi', icon: null, until: null } })

    expect(reduceCommand(start, previewDay('christmas'), ctx())).toEqual({ ...start, preview: { special_day: 'christmas', until: '2026-10-28T12:01:00.000Z' } })
  })

  it('goes at its until, not before', () => {
    const next = reduceCommand(state(), previewDay('christmas'), ctx())

    expect(expireState(next, ctx('2026-10-28T12:00:59.999Z')).preview).not.toBeNull()
    expect(expireState(next, ctx('2026-10-28T12:01:00Z')).preview).toBeNull()
  })

  it('goes with an expired one on any other command, and the command still applies', () => {
    const next = reduceCommand(state(), previewScene('birthday', 5), ctx())

    expect(reduceCommand(next, { type: 'set_view', view: 'agenda' }, ctx('2026-10-28T12:00:10Z'))).toMatchObject({ view: 'agenda', preview: null })
  })

  it('is not stopped by other commands while it runs', () => {
    const next = reduceCommand(state(), previewDay('christmas'), ctx())

    expect(reduceCommand(next, { type: 'set_view', view: 'week' }, ctx('2026-10-28T12:00:30Z')).preview).toEqual(next.preview)
  })
})

describe('expireState', () => {
  it('returns the same object when nothing has changed', () => {
    const start = pinned('2026-12')

    const plain = state()

    expect(expireState(start, ctx())).toBe(start)
    expect(expireState(plain, ctx())).toBe(plain)
  })

  it('returns a new object, leaving the old one alone, when something expired', () => {
    const start = pinned('2026-12')

    const next = expireState(start, ctx('2026-10-28T13:00:00Z'))

    expect(next).not.toBe(start)
    expect(start.month).toBe('2026-12')
  })

  it('clears an ended preview and leaves a running one', () => {
    const start = state({ preview: { special_day: 'christmas', until: '2026-10-28T12:05:00.000Z' } })

    expect(expireState(start, ctx('2026-10-28T12:04:59Z'))).toBe(start)
    expect(expireState(start, ctx('2026-10-28T12:05:00Z')).preview).toBeNull()
  })

  it('expires the month and the overlay together', () => {
    const start = pinned('2026-12', NOW, { overlay: { text: 'Hi', icon: null, until: '2026-10-28T12:05:00Z' } })

    expect(expireState(start, ctx('2026-10-28T12:30:00Z'))).toMatchObject({ month: null, overlay: null })
  })
})

describe('nextExpiry', () => {
  it('is null with nothing to expire', () => {
    expect(nextExpiry(state(), ctx())).toBeNull()
    expect(nextExpiry(state({ overlay: { text: 'Hi', icon: null, until: null } }), ctx())).toBeNull()
  })

  it('is when the pinned month returns', () => {
    expect(nextExpiry(pinned('2026-12'), ctx())).toEqual(new Date(NOW.getTime() + RETURN_MINUTES * MINUTE))
  })

  it('is when the overlay ends', () => {
    expect(nextExpiry(state({ overlay: { text: 'Hi', icon: null, until: '2026-10-28T12:10:00.000Z' } }), ctx())).toEqual(new Date('2026-10-28T12:10:00Z'))
  })

  it('is when the preview ends', () => {
    expect(nextExpiry(state({ preview: { scene: 'birthday', until: '2026-10-28T12:01:00.000Z' } }), ctx())).toEqual(new Date('2026-10-28T12:01:00Z'))
  })

  it('is the earliest of the month, the overlay and the preview', () => {
    const preview = { special_day: 'christmas', until: '2026-10-28T12:01:00.000Z' }
    const overlay = { text: 'Hi', icon: null, until: '2026-10-28T12:05:00.000Z' }

    expect(nextExpiry(pinned('2026-12', NOW, { overlay, preview }), ctx())).toEqual(new Date('2026-10-28T12:01:00Z'))
    expect(nextExpiry(pinned('2026-12', NOW, { overlay, preview: { ...preview, until: '2026-10-28T12:09:00.000Z' } }), ctx())).toEqual(new Date('2026-10-28T12:05:00Z'))
  })

  it('is the earliest of the two', () => {
    const early = pinned('2026-12', NOW, { overlay: { text: 'Hi', icon: null, until: '2026-10-28T12:05:00.000Z' } })
    const late = pinned('2026-12', NOW, { overlay: { text: 'Hi', icon: null, until: '2026-10-28T14:00:00.000Z' } })

    expect(nextExpiry(early, ctx())).toEqual(new Date('2026-10-28T12:05:00Z'))
    expect(nextExpiry(late, ctx())).toEqual(new Date(NOW.getTime() + RETURN_MINUTES * MINUTE))
  })
})

describe('schedule windows', () => {
  const start = (schedule: string, rule: number, view: View): ControlCommand => ({ type: 'schedule_start', schedule, rule, view })
  const end = (schedule: string, rule: number): ControlCommand => ({ type: 'schedule_end', schedule, rule })
  const run = (from: DisplayState, ...commands: ControlCommand[]) =>
    commands.reduce((current, command) => reduceCommand(current, command, ctx()), from)

  it('starts by showing the rule\'s view and remembering the one it replaced', () => {
    expect(run(state({ view: 'month' }), start('mornings', 0, 'agenda'))).toMatchObject({
      view: 'agenda',
      schedule: { schedule: 'mornings', rule: 0, view: 'agenda', return_view: 'month' },
    })
  })

  it('goes back to the remembered view when it ends', () => {
    const next = run(state({ view: 'week' }), start('mornings', 0, 'agenda'), end('mornings', 0))

    expect(next).toMatchObject({ view: 'week', schedule: null })
  })

  it('leaves a wall already on the rule\'s view alone, and so remembers nothing and does not move it at the end', () => {
    const started = run(state({ view: 'agenda' }), start('mornings', 0, 'agenda'))

    expect(started).toMatchObject({ view: 'agenda', schedule: null })
    expect(run(started, end('mornings', 0)).view).toBe('agenda')
  })

  it('ignores a start for a schedule that is turned off', () => {
    const off = state({ view: 'month', schedules_off: ['mornings'] })

    expect(run(off, start('mornings', 0, 'agenda'))).toEqual(off)
  })

  it('lets a manual change end the window: its end then does nothing', () => {
    const next = run(state({ view: 'month' }), start('mornings', 0, 'agenda'), { type: 'set_view', view: 'week' }, end('mornings', 0))

    expect(next).toMatchObject({ view: 'week', schedule: null })
  })

  it('keeps the window when the view is set to the one it already shows', () => {
    const next = run(state({ view: 'month' }), start('mornings', 0, 'agenda'), { type: 'set_view', view: 'agenda' })

    expect(next.schedule).not.toBeNull()
  })

  it('ignores an end for another schedule or rule', () => {
    const started = run(state({ view: 'month' }), start('mornings', 0, 'agenda'))

    expect(run(started, end('daytime', 0))).toEqual(started)
    expect(run(started, end('mornings', 1))).toEqual(started)
  })

  it('chains back-to-back windows, so the last end goes back to the view before the first', () => {
    const second = run(state({ view: 'month' }), start('mornings', 0, 'agenda'), start('daytime', 0, 'photo'))

    expect(second).toMatchObject({ view: 'photo', schedule: { schedule: 'daytime', view: 'photo', return_view: 'month' } })
    // The first window's end now belongs to nobody.
    expect(run(second, end('mornings', 0))).toEqual(second)
    expect(run(second, end('daytime', 0))).toMatchObject({ view: 'month', schedule: null })
  })

  it('chains overlapping windows, whichever ends first', () => {
    const both = run(state({ view: 'week' }), start('a', 0, 'agenda'), start('b', 0, 'photo'))

    expect(run(both, end('a', 0))).toEqual(both)
    expect(run(both, end('b', 0))).toMatchObject({ view: 'week', schedule: null })
  })

  it('does not chain onto a window a manual change already released', () => {
    const next = run(state({ view: 'month' }), start('a', 0, 'agenda'), { type: 'set_view', view: 'week' }, start('b', 0, 'photo'))

    expect(next.schedule).toMatchObject({ schedule: 'b', return_view: 'week' })
  })

  it('forgets the window when its schedule is turned off, leaving the wall as it is', () => {
    const next = run(state({ view: 'month' }), start('mornings', 0, 'agenda'), { type: 'set_schedule', schedule: 'mornings', on: false })

    expect(next).toMatchObject({ view: 'agenda', schedule: null, schedules_off: ['mornings'] })
    expect(run(next, end('mornings', 0)).view).toBe('agenda')
  })

  it('keeps the window when another schedule is turned off', () => {
    const next = run(state({ view: 'month' }), start('mornings', 0, 'agenda'), { type: 'set_schedule', schedule: 'other', on: false })

    expect(next.schedule).not.toBeNull()
  })

  it('treats a policy changing the view, such as night_view, like a manual change', () => {
    const next = run(state({ view: 'month' }), start('mornings', 0, 'agenda'), { type: 'set_view', view: 'photo' }, end('mornings', 0))

    expect(next).toMatchObject({ view: 'photo', schedule: null })
  })
})

describe('set_schedule', () => {
  const set = (from: DisplayState, schedule: string, on: boolean) => reduceCommand(from, { type: 'set_schedule', schedule, on }, ctx())

  it('turns a schedule off, keeping the list sorted without repeats', () => {
    const next = set(set(set(state(), 'zebra', false), 'alpha', false), 'zebra', false)

    expect(next.schedules_off).toEqual(['alpha', 'zebra'])
  })

  it('turns a schedule back on', () => {
    expect(set(state({ schedules_off: ['alpha', 'zebra'] }), 'alpha', true).schedules_off).toEqual(['zebra'])
  })

  it('does nothing for a schedule that is already on', () => {
    const before = state()

    expect(set(before, 'alpha', true)).toEqual(before)
  })
})

// PR 5.17: the custom view and the layouts it shows.
describe('custom layouts', () => {
  const kitchen: LayoutSummary = { id: 'kitchen', name: 'Kitchen', components: ['week', 'agenda'], photo_feed: null }
  const board: LayoutSummary = { id: 'board', name: 'Board', components: ['month', 'photo'], photo_feed: null }
  const slides: LayoutSummary = { id: 'slides', name: 'Slides', components: ['photo'], photo_feed: null }
  // By name, as the layouts service lists them: Board, Kitchen, Slides.
  const layouts = [board, kitchen, slides]
  const withLayouts = (list: LayoutSummary[] = layouts, photos = true) => ctx(NOW, RETURN_MINUTES, 'monday', photos, list)
  const run = (from: DisplayState, command: ControlCommand, context = withLayouts()) => reduceCommand(from, command, context)

  describe('set_layout', () => {
    it('shows the layout in the custom view', () => {
      expect(run(state(), { type: 'set_layout', layout: 'kitchen' })).toMatchObject({ view: 'custom', layout: 'kitchen' })
    })

    it('changes nothing for a layout that is not in the library', () => {
      const before = state({ view: 'agenda' })

      expect(run(before, { type: 'set_layout', layout: 'garage' })).toMatchObject({ view: 'agenda', layout: null })
    })

    it('keeps a pinned month when the layout shows a month, and drops it when it does not', () => {
      const pin = pinned('2026-12')

      expect(run(pin, { type: 'set_layout', layout: 'board' })).toMatchObject({ view: 'custom', month: '2026-12' })
      expect(run(pin, { type: 'set_layout', layout: 'kitchen' })).toMatchObject({ view: 'custom', month: null, month_set_at: null })
    })
  })

  describe('set_view custom', () => {
    it('shows the layout the display last had', () => {
      const before = state({ view: 'agenda', layout: 'kitchen' })

      expect(run(before, { type: 'set_view', view: 'custom' })).toMatchObject({ view: 'custom', layout: 'kitchen' })
    })

    it('shows the first layout by name when there is no last one, or it has gone', () => {
      expect(run(state(), { type: 'set_view', view: 'custom' })).toMatchObject({ view: 'custom', layout: 'board' })
      expect(run(state({ layout: 'deleted' }), { type: 'set_view', view: 'custom' })).toMatchObject({ view: 'custom', layout: 'board' })
    })

    it('changes nothing when there are no layouts', () => {
      const before = state({ view: 'agenda' })

      expect(run(before, { type: 'set_view', view: 'custom' }, withLayouts([]))).toMatchObject({ view: 'agenda', layout: null })
    })

    it('leaves the layout in place when the view changes away, so the custom view comes back to it', () => {
      const away = run(state({ view: 'custom', layout: 'kitchen' }), { type: 'set_view', view: 'agenda' })

      expect(away).toMatchObject({ view: 'agenda', layout: 'kitchen' })
      expect(run(away, { type: 'set_view', view: 'custom' })).toMatchObject({ view: 'custom', layout: 'kitchen' })
    })

    it('comes back to the layout from toggle_photo', () => {
      const photo = run(state({ view: 'custom', layout: 'kitchen' }), { type: 'toggle_photo' })

      expect(photo).toMatchObject({ view: 'photo', last_calendar_view: 'custom', layout: 'kitchen' })
      expect(run(photo, { type: 'toggle_photo' })).toMatchObject({ view: 'custom', layout: 'kitchen' })
    })
  })

  describe('next_view', () => {
    const next = (from: DisplayState, context = withLayouts()) => run(from, { type: 'next_view' }, context)

    it('steps from the last built-in view to the first layout by name', () => {
      expect(next(state({ view: 'week_photo' }))).toMatchObject({ view: 'custom', layout: 'board' })
    })

    it('steps through the layouts by name, then wraps to the month', () => {
      let current = state({ view: 'custom', layout: 'board' })
      const seen: string[] = []
      for (let i = 0; i < 4; i++) {
        current = next(current)
        seen.push(current.view === 'custom' ? `custom:${current.layout}` : current.view)
      }

      expect(seen).toEqual(['custom:kitchen', 'custom:slides', 'month', 'agenda'])
    })

    it('skips the layouts with a photo pane when no photo source is set up', () => {
      const noPhotos = withLayouts(layouts, false)

      expect(next(state({ view: 'week_parts' }), noPhotos)).toMatchObject({ view: 'custom', layout: 'kitchen' })
      expect(next(state({ view: 'custom', layout: 'kitchen' }), noPhotos)).toMatchObject({ view: 'month' })
    })

    it('goes round the built-in views as before when there are no layouts', () => {
      const none = withLayouts([])

      expect(next(state({ view: 'week_photo' }), none).view).toBe('month')
      expect(next(state({ view: 'month' }), none).view).toBe('agenda')
    })

    it('starts from the first view when the layout on show is no longer there', () => {
      expect(next(state({ view: 'custom', layout: 'deleted' })).view).toBe('month')
    })

    it('keeps the last layout while on a built-in view', () => {
      expect(next(state({ view: 'month', layout: 'kitchen' }))).toMatchObject({ view: 'agenda', layout: 'kitchen' })
    })
  })

  describe('set_month and set_week', () => {
    it('keep a custom view that shows a month, and switch to the month view when it does not', () => {
      const month = { type: 'set_month', month: '2026-12' } as const

      expect(run(state({ view: 'custom', layout: 'board' }), month)).toMatchObject({ view: 'custom', layout: 'board', month: '2026-12' })
      expect(run(state({ view: 'custom', layout: 'kitchen' }), month)).toMatchObject({ view: 'month', month: '2026-12' })
    })

    it('keep a custom view that shows a week, and switch to the week view when it does not', () => {
      const week = { type: 'set_week', week: '2026-12-07' } as const

      expect(run(state({ view: 'custom', layout: 'kitchen' }), week)).toMatchObject({ view: 'custom', layout: 'kitchen', week: '2026-12-07' })
      expect(run(state({ view: 'custom', layout: 'board' }), week)).toMatchObject({ view: 'week', week: '2026-12-07' })
    })

    it('treat a layout with the week by part of day as showing a week', () => {
      const parts: LayoutSummary = { id: 'parts', name: 'Parts', components: ['week_parts'] }

      expect(run(state({ view: 'custom', layout: 'parts' }), { type: 'set_week', week: '2026-12-07' }, withLayouts([parts]))).toMatchObject({ view: 'custom' })
    })
  })

  describe('expireState', () => {
    it('keeps a pinned month while a custom layout with a month is up, and drops it for one without', () => {
      expect(expireState(pinned('2026-12', NOW, { view: 'custom', layout: 'board' }), withLayouts())).toMatchObject({ month: '2026-12' })
      expect(expireState(pinned('2026-12', NOW, { view: 'custom', layout: 'kitchen' }), withLayouts())).toMatchObject({ month: null })
    })

    it('keeps a pinned week while a custom layout with a week is up, and drops it for one without', () => {
      const week = (layout: string) => state({ view: 'custom', layout, week: '2026-12-07', week_set_at: NOW.toISOString() })

      expect(expireState(week('kitchen'), withLayouts())).toMatchObject({ week: '2026-12-07' })
      expect(expireState(week('board'), withLayouts())).toMatchObject({ week: null })
    })

    it('still returns a pinned month after the usual time on a custom layout', () => {
      const later = ctx(new Date(NOW.getTime() + (RETURN_MINUTES + 1) * MINUTE), RETURN_MINUTES, 'monday', true, layouts)

      expect(expireState(pinned('2026-12', NOW, { view: 'custom', layout: 'board' }), later)).toMatchObject({ month: null })
    })

    it('falls back to the month view when the layout on show is deleted', () => {
      const shown = state({ view: 'custom', layout: 'kitchen' })

      expect(expireState(shown, withLayouts([board]))).toMatchObject({ view: 'month', layout: null })
    })

    it('forgets a deleted layout that is not on show, and leaves the view alone', () => {
      expect(expireState(state({ view: 'agenda', layout: 'kitchen' }), withLayouts([board]))).toMatchObject({ view: 'agenda', layout: null })
    })

    it('treats the custom view with no layout like one whose layout has gone', () => {
      expect(expireState(state({ view: 'custom' }), withLayouts())).toMatchObject({ view: 'month', layout: null })
    })

    it('catches a return to a dead custom view on the same command', () => {
      const photo = state({ view: 'photo', last_calendar_view: 'custom', layout: 'deleted' })

      expect(run(photo, { type: 'toggle_photo' })).toMatchObject({ view: 'month', layout: null })
    })

    it('returns the same object when nothing changed', () => {
      const fine = state({ view: 'custom', layout: 'kitchen' })

      expect(expireState(fine, withLayouts())).toBe(fine)
    })

    it('drops the schedule window along with a deleted layout', () => {
      const shown = state({ view: 'custom', layout: 'kitchen', schedule: { schedule: 'evenings', rule: 0, view: 'custom', return_view: 'agenda', layout: 'kitchen', return_layout: null } })

      expect(expireState(shown, withLayouts([board]))).toMatchObject({ view: 'month', schedule: null })
    })
  })

  describe('schedule windows', () => {
    const start = (view: View, layout?: string): ControlCommand => ({ type: 'schedule_start', schedule: 'evenings', rule: 0, view, ...(layout !== undefined && { layout }) })
    const end: ControlCommand = { type: 'schedule_end', schedule: 'evenings', rule: 0 }
    const play = (from: DisplayState, ...commands: ControlCommand[]) => commands.reduce((current, command) => run(current, command), from)

    it('puts the layout up and remembers the view and layout from before', () => {
      expect(play(state({ view: 'agenda', layout: 'slides' }), start('custom', 'kitchen'))).toMatchObject({
        view: 'custom',
        layout: 'kitchen',
        schedule: { schedule: 'evenings', rule: 0, view: 'custom', return_view: 'agenda', layout: 'kitchen', return_layout: 'slides' },
      })
    })

    it('goes back to the view and the layout from before when it ends', () => {
      expect(play(state({ view: 'custom', layout: 'board' }), start('custom', 'kitchen'), end)).toMatchObject({ view: 'custom', layout: 'board', schedule: null })
      expect(play(state({ view: 'agenda' }), start('custom', 'kitchen'), end)).toMatchObject({ view: 'agenda', layout: null, schedule: null })
    })

    it('leaves a wall already on that view and layout alone, but not one on another layout', () => {
      const same = state({ view: 'custom', layout: 'kitchen' })

      expect(play(same, start('custom', 'kitchen'))).toMatchObject({ view: 'custom', layout: 'kitchen', schedule: null })
      expect(play(same, start('custom', 'board'))).toMatchObject({ layout: 'board', schedule: { return_view: 'custom', return_layout: 'kitchen' } })
    })

    it('starts nothing for a layout that is not in the library, or a custom rule with none', () => {
      const before = state({ view: 'agenda' })

      expect(play(before, start('custom', 'deleted'))).toMatchObject({ view: 'agenda', layout: null, schedule: null })
      expect(play(before, start('custom'))).toMatchObject({ view: 'agenda', layout: null, schedule: null })
    })

    it('keeps the first return view and layout when one window follows another', () => {
      const later: ControlCommand = { type: 'schedule_start', schedule: 'later', rule: 1, view: 'custom', layout: 'board' }
      const chained = play(state({ view: 'agenda' }), start('custom', 'kitchen'), later)

      expect(chained).toMatchObject({ view: 'custom', layout: 'board', schedule: { schedule: 'later', return_view: 'agenda', return_layout: null } })
    })

    it('lets another layout chosen by hand release the window, so its end does nothing', () => {
      const manual = play(state({ view: 'agenda' }), start('custom', 'kitchen'), { type: 'set_layout', layout: 'board' })

      expect(manual.schedule).toBeNull()
      expect(play(manual, end)).toMatchObject({ view: 'custom', layout: 'board' })
    })

    it('keeps the window when the same layout is chosen again', () => {
      expect(play(state({ view: 'agenda' }), start('custom', 'kitchen'), { type: 'set_layout', layout: 'kitchen' }).schedule).not.toBeNull()
    })

    it('carries the rule\'s photo feed on the window, and null when it names none', () => {
      const withFeed: ControlCommand = { type: 'schedule_start', schedule: 'evenings', rule: 0, view: 'photo', photo_feed: 'mountains' }

      expect(play(state({ view: 'month' }), withFeed).schedule).toMatchObject({ photo_feed: 'mountains' })
      expect(play(state({ view: 'month' }), start('photo')).schedule).toMatchObject({ photo_feed: null })
      expect(play(state({ view: 'month' }), withFeed, end).schedule).toBeNull()
    })

    it('opens a window for a feed even when the wall is already on that view, so the feed applies', () => {
      const withFeed: ControlCommand = { type: 'schedule_start', schedule: 'evenings', rule: 0, view: 'photo', photo_feed: 'mountains' }

      expect(play(state({ view: 'photo' }), withFeed)).toMatchObject({ view: 'photo', schedule: { photo_feed: 'mountains', return_view: 'photo' } })
      expect(play(state({ view: 'photo' }), start('photo')).schedule).toBeNull()
    })

    it('records no layout for a window on a built-in view', () => {
      expect(play(state({ view: 'month', layout: 'slides' }), start('agenda'))).toMatchObject({ layout: 'slides', schedule: { layout: null, return_layout: 'slides' } })
    })
  })
})

describe('show_shared', () => {
  const A = 'a'.repeat(64)
  const B = 'b'.repeat(64)
  const C = 'c'.repeat(64)
  const show = (photos: string[], minutes: number | null | undefined, extra: Partial<ControlContext>): DisplayState => reduceCommand(state(), { type: 'show_shared', photos, ...(minutes === undefined ? {} : { minutes }), wake: true }, { ...ctx(), ...extra })
  const untilSeconds = (shown: DisplayState) => (new Date(shown.shared!.until!).getTime() - NOW.getTime()) / 1000

  it('holds a still for the photo interval and stretches the hold to the sum of the turns', () => {
    const shown = show([A, B, C], 1, { photoIntervalSeconds: 30 })

    // Three stills at 30 seconds is longer than the minute asked for.
    expect(untilSeconds(shown)).toBe(90)
  })

  it('gives a video a turn as long as it plays, rounded up to the second, with a second to spare', () => {
    const lengths: Record<string, number> = { [B]: 100_200 }
    const shown = show([A, B], 0, { photoIntervalSeconds: 30, sharedDurationMs: id => lengths[id] ?? null })

    // 30 for the still, and 101 + 1 for the video.
    expect(untilSeconds(shown)).toBe(30 + 102)
  })

  it('gives a video that is shorter than the interval a whole interval', () => {
    const shown = show([A, B], 0, { photoIntervalSeconds: 30, sharedDurationMs: id => id === B ? 5000 : null })

    expect(untilSeconds(shown)).toBe(60)
  })

  it('keeps the asked-for time when it is longer than the turns, and holds with no end for null minutes', () => {
    const durations = { sharedDurationMs: () => 10_000 }
    expect(untilSeconds(show([A], 10, { photoIntervalSeconds: 30, ...durations }))).toBe(600)
    expect(show([A], null, { photoIntervalSeconds: 30, ...durations }).shared!.until).toBeNull()
  })

  it('treats every photo as a still when the context knows no lengths', () => {
    expect(untilSeconds(show([A, B], 0, { photoIntervalSeconds: 30 }))).toBe(60)
  })
})
