import { describe, expect, it } from 'vitest'
import { commandSchema, displayStateSchema } from '../../../shared/display'
import type { DisplayState, ScheduleRun } from '../../../shared/display'
import { defaultDisplayState, reduceCommand } from '../../../server/control/commands'
import type { ControlCommand, ControlContext, ScheduleTick } from '../../../server/control/commands'
import type { LayoutSummary } from '../../../shared/layouts'

// What the reducer does for a display's schedule (docs/schedules-plan.md §2.3):
// the runner's `schedule_tick`, the pause by hand or by the night view,
// `pause_schedule`, `resume_schedule`, `schedule_anchor`, and the screen-off
// edge. The clock is set by the test.

const MINUTE = 60_000
const HOUR = 60 * MINUTE
/** Wed 28 Oct 2026, 12:00 in London (GMT). */
const NOW = new Date('2026-10-28T12:00:00Z')
const iso = (ms: number) => new Date(ms).toISOString()
const later = (ms: number) => iso(NOW.getTime() + ms)

const WINDOW = '2026-10-28T11:00:00.000Z'
const NEXT_WINDOW = '2026-10-28T14:00:00.000Z'
const ENDS = '2026-10-28T13:00:00.000Z'

const KITCHEN: LayoutSummary = { id: 'kitchen', name: 'Kitchen', components: ['week', 'agenda'], photo_feed: null }
const BOARD: LayoutSummary = { id: 'board', name: 'Board', components: ['month'], photo_feed: null }

function ctx(now: Date | string = NOW, extra: Partial<ControlContext> = {}): ControlContext {
  return { now: new Date(now), timeZone: 'Europe/London', monthReturnMinutes: 15, weekStart: 'monday', photosConfigured: true, layouts: [KITCHEN, BOARD], ...extra }
}

function state(overrides: Partial<DisplayState> = {}): DisplayState {
  return { ...defaultDisplayState(), ...overrides }
}

/** A playlist step in force in the window that began at 11:00 and ends at 13:00. */
function playlistTick(over: Partial<ScheduleTick> = {}): ScheduleTick {
  return { schedule: 'day', override: null, entry: 0, window_start: WINDOW, entry_ends_at: ENDS, kind: 'playlist', step: 0, wake_on_presence: false, show: { view: 'agenda', layout: null, photo_feed: null, scene: null }, ...over }
}

/** A screen-off entry in force in the window that began at 11:00 and ends at 13:00. */
function offTick(over: Partial<ScheduleTick> = {}): ScheduleTick {
  return playlistTick({ kind: 'screen_off', step: null, show: null, ...over })
}

/** A gap between entries, until 14:00. */
function gapTick(over: Partial<ScheduleTick> = {}): ScheduleTick {
  return { schedule: 'day', override: null, entry: null, window_start: null, entry_ends_at: NEXT_WINDOW, kind: null, step: null, wake_on_presence: false, show: null, ...over }
}

const tick = (value: ScheduleTick): ControlCommand => ({ type: 'schedule_tick', tick: value })

function runOf(over: Partial<ScheduleRun> = {}): ScheduleRun {
  return { id: 'day', override: null, entry: 0, window_start: WINDOW, entry_ends_at: ENDS, kind: 'playlist', step: 0, photo_feed: null, scene: null, wake_on_presence: false, anchor: null, paused_until: null, paused_by: null, screen_off: false, ...over }
}

/** Applies the commands one after another, each at `now`. */
const run = (from: DisplayState, ...commands: ControlCommand[]) => commands.reduce((current, command) => reduceCommand(current, command, ctx()), from)
/** One command at another time. */
const runAt = (from: DisplayState, now: Date | string, command: ControlCommand, extra: Partial<ControlContext> = {}) => reduceCommand(from, command, ctx(now, extra))

/** The wall after a first tick of a playlist, on `view` before it. */
const playing = (view: DisplayState['view'] = 'month') => run(state({ view }), tick(playlistTick()))

describe('schedule_tick: a playlist step', () => {
  it('records the entry and step in force, and shows the step', () => {
    const next = run(state({ view: 'month' }), tick(playlistTick({ step: 1, show: { view: 'week', layout: null, photo_feed: null, scene: null } })))

    expect(next).toMatchObject({ view: 'week' })
    expect(next.schedule).toEqual(runOf({ step: 1 }))
  })

  it('is level-triggered: it sets the view again whenever the schedule is not paused', () => {
    const shown = playing()
    const elsewhere = { ...shown, view: 'photo' as const }

    expect(run(elsewhere, tick(playlistTick())).view).toBe('agenda')
  })

  it('moves to the next step in the same window', () => {
    const next = run(playing(), tick(playlistTick({ step: 1, show: { view: 'photo', layout: null, photo_feed: null, scene: null } })))

    expect(next).toMatchObject({ view: 'photo', schedule: { step: 1, window_start: WINDOW } })
  })

  it('puts a layout up for a custom step, and leaves the layout alone for a built-in one', () => {
    const custom = run(state({ view: 'month' }), tick(playlistTick({ show: { view: 'custom', layout: 'kitchen', photo_feed: null, scene: null } })))
    expect(custom).toMatchObject({ view: 'custom', layout: 'kitchen' })

    const builtin = run(state({ view: 'month', layout: 'board' }), tick(playlistTick()))
    expect(builtin).toMatchObject({ view: 'agenda', layout: 'board' })
  })

  it('carries the step\'s photo feed, and null when it names none', () => {
    const feed = run(state(), tick(playlistTick({ show: { view: 'photo', layout: null, photo_feed: 'mountains' } })))
    expect(feed.schedule?.photo_feed).toBe('mountains')

    expect(run(feed, tick(playlistTick({ step: 1 }))).schedule?.photo_feed).toBeNull()
  })

  it('leaves the wall alone when the step shows nothing (a layout that is not in the library)', () => {
    const next = run(state({ view: 'week' }), tick(playlistTick({ show: null })))

    expect(next.view).toBe('week')
    expect(next.schedule).toMatchObject({ kind: 'playlist', step: 0, photo_feed: null })
  })

  it('leaves the wall alone in a gap, and records that no entry is in force', () => {
    const next = run(playing(), tick(gapTick()))

    expect(next.view).toBe('agenda')
    expect(next.schedule).toEqual(runOf({ override: null, entry: null, window_start: null, entry_ends_at: NEXT_WINDOW, kind: null, step: null }))
  })

  it('does not touch the screen for a playlist', () => {
    expect(run(state({ screen: 'off' }), tick(playlistTick())).screen).toBe('off')
  })

  it('keeps wake_on_presence from the tick', () => {
    expect(run(state(), tick(offTick({ wake_on_presence: true }))).schedule?.wake_on_presence).toBe(true)
  })
})

describe('schedule_tick: a schedule that is none, or another', () => {
  it('with no schedule sets the run to null and leaves the wall alone', () => {
    const none: ScheduleTick = { schedule: null, entry: null, window_start: null, entry_ends_at: null, kind: null, step: null, wake_on_presence: false, show: null }
    const before = { ...playing(), screen: 'off' as const, schedule: runOf({ screen_off: true }) }

    const next = run(before, tick(none))

    expect(next).toEqual({ ...before, schedule: null })
  })

  it('with no schedule returns the same object when there was none', () => {
    const none: ScheduleTick = { schedule: null, entry: null, window_start: null, entry_ends_at: null, kind: null, step: null, wake_on_presence: false, show: null }
    const before = state()

    expect(run(before, tick(none))).toBe(before)
  })

  it('for a different schedule starts afresh: no pause, no anchor, no screen-off', () => {
    const before = state({ view: 'week', schedule: runOf({ id: 'other', paused_by: 'manual', paused_until: later(10 * MINUTE), anchor: { window_start: WINDOW, at: WINDOW }, screen_off: true }), screen: 'off' })

    const next = run(before, tick(playlistTick()))

    expect(next.view).toBe('agenda')
    expect(next.schedule).toEqual(runOf())
    // Its screen-off is not the new schedule's to undo, and not the old one's either: nothing turns the screen on.
    expect(next.screen).toBe('off')
  })
})

describe('a pause by hand', () => {
  const pausingCommands: [string, ControlCommand][] = [
    ['set_view', { type: 'set_view', view: 'photo' }],
    ['next_view', { type: 'next_view' }],
    ['toggle_photo', { type: 'toggle_photo' }],
    ['set_layout', { type: 'set_layout', layout: 'board' }],
    ['set_month', { type: 'set_month', month: 'next' }],
    ['set_week', { type: 'set_week', week: 'next' }],
    ['set_days', { type: 'set_days', days: 'next', by: 'week' }],
  ]

  it.each(pausingCommands)('%s pauses the schedule for resume_after_minutes (30 by default), and drops the step\'s feed', (_name, command) => {
    const feeding = run(state(), tick(playlistTick({ show: { view: 'photo', layout: null, photo_feed: 'mountains' } })))

    const next = run(feeding, command)

    expect(next.schedule).toMatchObject({ paused_by: 'manual', paused_until: later(30 * MINUTE), photo_feed: null, step: 0, window_start: WINDOW })
  })

  it('uses the display\'s resume_after_minutes', () => {
    const next = runAt(playing(), NOW, { type: 'set_view', view: 'week' }, { resumeAfterMinutes: 5 })

    expect(next.schedule).toMatchObject({ paused_by: 'manual', paused_until: later(5 * MINUTE) })
  })

  it('is capped at the end of the entry', () => {
    const near = run(state(), tick(playlistTick({ entry_ends_at: later(10 * MINUTE) })))

    expect(run(near, { type: 'set_view', view: 'week' }).schedule?.paused_until).toBe(later(10 * MINUTE))
  })

  it('lasts the minutes alone when no entry end is known', () => {
    const open = run(state(), tick(playlistTick({ entry_ends_at: null })))

    expect(run(open, { type: 'set_view', view: 'week' }).schedule?.paused_until).toBe(later(30 * MINUTE))
  })

  it('is not made by commands that are not a change of view', () => {
    for (const command of [{ type: 'set_screen', screen: 'off' }, { type: 'set_brightness', brightness: 50 }, { type: 'photo_next' }, { type: 'set_overlay', overlay: { text: 'Hi' } }, { type: 'set_auto_presence', auto_presence: false }] as ControlCommand[]) {
      expect(run(playing(), command).schedule).toMatchObject({ paused_by: null, paused_until: null })
    }
  })

  it('does nothing with no schedule', () => {
    expect(run(state(), { type: 'set_view', view: 'week' }).schedule).toBeNull()
  })

  it('keeps the wall as chosen while it lasts: a tick for a later step changes nothing but the step', () => {
    const paused = run(playing(), { type: 'set_view', view: 'week' })

    const next = runAt(paused, later(10 * MINUTE), tick(playlistTick({ step: 1, show: { view: 'photo', layout: null, photo_feed: 'mountains' } })))

    expect(next.view).toBe('week')
    expect(next.schedule).toMatchObject({ step: 1, paused_by: 'manual', paused_until: later(30 * MINUTE), photo_feed: null })
  })

  it('survives a step change in the same window, and the step is recorded', () => {
    const paused = run(playing(), { type: 'set_view', view: 'week' })

    const next = runAt(paused, later(1 * MINUTE), tick(playlistTick({ step: 2, show: { view: 'month', layout: null, photo_feed: null, scene: null } })))

    expect(next.schedule).toMatchObject({ step: 2, paused_by: 'manual' })
    expect(next.view).toBe('week')
  })

  it('ends when its time is up: the tick shows the step due', () => {
    const paused = run(playing(), { type: 'set_view', view: 'week' })

    const before = runAt(paused, later(30 * MINUTE - 1), tick(playlistTick()))
    expect(before).toMatchObject({ view: 'week', schedule: { paused_by: 'manual' } })

    const after = runAt(paused, later(30 * MINUTE), tick(playlistTick({ step: 1, show: { view: 'photo', layout: null, photo_feed: 'mountains' } })))
    expect(after).toMatchObject({ view: 'photo', schedule: { paused_by: null, paused_until: null, step: 1, photo_feed: 'mountains' } })
  })

  it('ends at the start of a new window, even with time left', () => {
    const paused = run(playing(), { type: 'set_view', view: 'week' })

    const next = runAt(paused, later(20 * MINUTE), tick(playlistTick({ window_start: later(20 * MINUTE), entry_ends_at: later(HOUR), show: { view: 'photo', layout: null, photo_feed: null, scene: null } })))

    expect(next).toMatchObject({ view: 'photo', schedule: { paused_by: null, paused_until: null } })
  })

  it('ends when a gap begins, and a gap is not acted on', () => {
    const paused = run(playing(), { type: 'set_view', view: 'week' })

    const next = runAt(paused, later(20 * MINUTE), tick(gapTick()))

    expect(next).toMatchObject({ view: 'week', schedule: { paused_by: null, paused_until: null, entry: null } })
  })

  it('is made again by a second change, from that moment', () => {
    const paused = run(playing(), { type: 'set_view', view: 'week' })

    const next = runAt(paused, later(10 * MINUTE), { type: 'set_view', view: 'photo' })

    expect(next.schedule?.paused_until).toBe(later(40 * MINUTE))
  })
})

describe('pause_schedule', () => {
  it('pauses for the minutes asked for', () => {
    const next = run(playing(), { type: 'pause_schedule', minutes: 45 })

    expect(next.schedule).toMatchObject({ paused_by: 'manual', paused_until: later(45 * MINUTE) })
  })

  it('is capped at the end of the entry', () => {
    const next = run(playing(), { type: 'pause_schedule', minutes: 600 })

    expect(next.schedule?.paused_until).toBe(ENDS)
  })

  it('with null pauses until the end of the entry', () => {
    const next = run(playing(), { type: 'pause_schedule', minutes: null })

    expect(next.schedule).toMatchObject({ paused_by: 'manual', paused_until: ENDS })
  })

  it('with null and no entry end known pauses with no end, until the next window', () => {
    const open = run(state(), tick(playlistTick({ entry_ends_at: null })))

    const paused = run(open, { type: 'pause_schedule', minutes: null })
    expect(paused.schedule).toMatchObject({ paused_by: 'manual', paused_until: null })

    const next = runAt(paused, later(5 * HOUR), tick(playlistTick({ window_start: later(4 * HOUR) })))
    expect(next.schedule?.paused_by).toBeNull()
  })

  it('leaves the wall as it is, and drops the step\'s feed', () => {
    const feeding = run(state(), tick(playlistTick({ show: { view: 'photo', layout: null, photo_feed: 'mountains' } })))

    const next = run(feeding, { type: 'pause_schedule', minutes: 10 })

    expect(next.view).toBe('photo')
    expect(next.schedule?.photo_feed).toBeNull()
  })

  it('does nothing with no schedule', () => {
    const before = state()

    expect(run(before, { type: 'pause_schedule', minutes: 10 })).toEqual(before)
  })

  it('holds through ticks until it ends', () => {
    const paused = run(playing(), { type: 'pause_schedule', minutes: 45 })

    expect(runAt(paused, later(44 * MINUTE), tick(playlistTick({ step: 1, show: { view: 'photo', layout: null, photo_feed: null, scene: null } }))).view).toBe('agenda')
    expect(runAt(paused, later(45 * MINUTE), tick(playlistTick({ step: 1, show: { view: 'photo', layout: null, photo_feed: null, scene: null } }))).view).toBe('photo')
  })
})

describe('resume_schedule', () => {
  it('ends a pause by hand, leaving the wall for the next tick', () => {
    const paused = run(playing(), { type: 'set_view', view: 'week' })

    const next = run(paused, { type: 'resume_schedule' })

    expect(next.view).toBe('week')
    expect(next.schedule).toMatchObject({ paused_by: null, paused_until: null })
    expect(run(next, tick(playlistTick())).view).toBe('agenda')
  })

  it('ends a pause for the night', () => {
    const night = run(playing(), { type: 'night_view', on: true })

    expect(run(night, { type: 'resume_schedule' }).schedule).toMatchObject({ paused_by: null, paused_until: null })
  })

  it('does nothing with no schedule, and changes nothing when not paused', () => {
    const none = state()
    expect(run(none, { type: 'resume_schedule' })).toEqual(none)

    const going = playing()
    expect(run(going, { type: 'resume_schedule' })).toEqual(going)
  })
})

describe('schedule_anchor', () => {
  const anchor = { window_start: WINDOW, at: later(-20 * MINUTE) }

  it('records the anchor, and ends a pause', () => {
    const paused = run(playing(), { type: 'set_view', view: 'week' })

    const next = run(paused, { type: 'schedule_anchor', anchor })

    expect(next.schedule).toMatchObject({ anchor, paused_by: null, paused_until: null })
  })

  it('leaves the wall for the tick that follows', () => {
    const next = run(playing(), { type: 'schedule_anchor', anchor })

    expect(next.view).toBe('agenda')
  })

  it('does nothing with no schedule', () => {
    const before = state()

    expect(run(before, { type: 'schedule_anchor', anchor })).toEqual(before)
  })

  it('is kept by a tick in the same window, and dropped by one in the next', () => {
    const anchored = run(playing(), { type: 'schedule_anchor', anchor })

    expect(run(anchored, tick(playlistTick({ step: 1 }))).schedule?.anchor).toEqual(anchor)
    expect(run(anchored, tick(playlistTick({ window_start: NEXT_WINDOW, entry_ends_at: later(5 * HOUR) }))).schedule?.anchor).toBeNull()
    expect(run(anchored, tick(gapTick())).schedule?.anchor).toBeNull()
  })
})

describe('night_view', () => {
  it('on shows the night view and pauses a schedule until the room is light', () => {
    const next = run(playing(), { type: 'night_view', on: true })

    expect(next.view).toBe('night')
    expect(next.schedule).toMatchObject({ paused_by: 'night', paused_until: null, photo_feed: null })
  })

  it('on with no schedule only shows the night view', () => {
    expect(run(state({ view: 'week' }), { type: 'night_view', on: true })).toMatchObject({ view: 'night', schedule: null })
  })

  it('on shows the layout it names, the user\'s or a pre-made one, and pauses the schedule', () => {
    expect(run(playing(), { type: 'night_view', on: true, layout: 'board' })).toMatchObject({ view: 'custom', layout: 'board', schedule: { paused_by: 'night' } })
    expect(run(playing(), { type: 'night_view', on: true, layout: 'premade:month' })).toMatchObject({ view: 'month', schedule: { paused_by: 'night' } })
  })

  it('on shows the night view for a layout that is not in the library', () => {
    expect(run(playing(), { type: 'night_view', on: true, layout: 'gone' })).toMatchObject({ view: 'night', layout: null })
  })

  it('off goes back to the layout the wall had, or the month for one that has gone', () => {
    const night = run(state({ view: 'custom', layout: 'kitchen' }), { type: 'night_view', on: true, layout: 'board' })

    expect(run(night, { type: 'night_view', on: false, return_view: 'custom', return_layout: 'kitchen' })).toMatchObject({ view: 'custom', layout: 'kitchen' })
    expect(run(night, { type: 'night_view', on: false, return_view: 'custom', return_layout: 'gone' }).view).toBe('month')
  })

  it('ends the pause when the layout it put up is deleted', () => {
    const night = run(playing(), { type: 'night_view', on: true, layout: 'board' })

    expect(runAt(night, NOW, { type: 'refresh' }, { layouts: [KITCHEN] })).toMatchObject({ view: 'month', layout: null, schedule: { paused_by: null } })
  })

  it('on replaces a pause by hand with the night\'s', () => {
    const paused = run(playing(), { type: 'set_view', view: 'week' })

    expect(run(paused, { type: 'night_view', on: true }).schedule).toMatchObject({ paused_by: 'night', paused_until: null })
  })

  it('holds the night view through every tick, whatever the clock says', () => {
    const night = run(playing(), { type: 'night_view', on: true })

    for (const hours of [0, 1, 5, 20]) {
      const next = runAt(night, later(hours * HOUR), tick(playlistTick({ step: 1, window_start: later(hours * HOUR), show: { view: 'photo', layout: null, photo_feed: 'mountains' } })))
      expect(next).toMatchObject({ view: 'night', schedule: { paused_by: 'night', photo_feed: null } })
    }
  })

  it('off ends the night pause, and the next tick shows the step', () => {
    const night = run(playing(), { type: 'night_view', on: true })

    const light = run(night, { type: 'night_view', on: false, return_view: 'month' })
    expect(light.schedule).toMatchObject({ paused_by: null, paused_until: null })
    // The step shows from the tick, not from the policy's return view.
    expect(light.view).toBe('night')
    expect(run(light, tick(playlistTick())).view).toBe('agenda')
  })

  it('off with no schedule goes back to the view the policy remembered', () => {
    const night = run(state({ view: 'week' }), { type: 'night_view', on: true })

    expect(run(night, { type: 'night_view', on: false, return_view: 'week' })).toMatchObject({ view: 'week', schedule: null })
  })

  it('off with a schedule that is not paused for the night goes back to the remembered view', () => {
    const going = playing()

    expect(run(going, { type: 'night_view', on: false, return_view: 'photo' }).view).toBe('photo')
  })

  it('off without a view changes nothing when the night did not pause the schedule', () => {
    const going = playing()

    expect(run(going, { type: 'night_view', on: false })).toEqual(going)
  })

  it('is not itself a pause by hand', () => {
    expect(run(playing(), { type: 'night_view', on: true }).schedule?.paused_by).toBe('night')
  })
})

describe('the screen-off edge', () => {
  it('turns the screen off when a new window begins, and remembers that it did', () => {
    const next = run(state({ screen: 'on' }), tick(offTick()))

    expect(next.screen).toBe('off')
    expect(next.schedule).toMatchObject({ kind: 'screen_off', screen_off: true })
  })

  it('does not turn it off again in the same window: a screen turned on by hand stays on', () => {
    const off = run(state({ screen: 'on' }), tick(offTick()))
    const woken = run(off, { type: 'set_screen', screen: 'on' })

    const next = runAt(woken, later(10 * MINUTE), tick(offTick()))

    expect(next.screen).toBe('on')
  })

  it('does not toggle the screen on a tick in the same window again (a restart in mid-window)', () => {
    const off = run(state({ screen: 'on' }), tick(offTick()))

    expect(runAt(off, later(5 * MINUTE), tick(offTick()))).toEqual(off)
  })

  it('turns the first tick inside a window that began while the app was down off, as a new window', () => {
    const next = run(state({ screen: 'on', schedule: runOf({ window_start: '2026-10-27T11:00:00.000Z' }) }), tick(offTick()))

    expect(next).toMatchObject({ screen: 'off', schedule: { screen_off: true } })
  })

  it('turns the screen on at the end of the window when the schedule turned it off and it is still off', () => {
    const off = run(state({ screen: 'on' }), tick(offTick()))

    expect(run(off, tick(gapTick()))).toMatchObject({ screen: 'on', schedule: { screen_off: false, kind: null } })
  })

  it('turns it on at the start of the next window of another entry, too', () => {
    const off = run(state({ screen: 'on' }), tick(offTick()))

    const next = run(off, tick(playlistTick({ window_start: NEXT_WINDOW, entry: 1, show: { view: 'week', layout: null, photo_feed: null, scene: null } })))

    expect(next).toMatchObject({ screen: 'on', view: 'week', schedule: { screen_off: false } })
  })

  it('goes off again for a next window that is a screen-off one too, back to back', () => {
    const off = run(state({ screen: 'on' }), tick(offTick()))

    const next = run(off, tick(offTick({ window_start: NEXT_WINDOW })))

    expect(next).toMatchObject({ screen: 'off', schedule: { screen_off: true, window_start: NEXT_WINDOW } })
  })

  it('does not turn it on at the end when the screen was already off before the window', () => {
    const dark = run(state({ screen: 'off' }), tick(offTick()))
    expect(dark.schedule?.screen_off).toBe(false)

    expect(run(dark, tick(gapTick())).screen).toBe('off')
  })

  it('does not turn it on at the end when it is on already (turned on by hand)', () => {
    const off = run(state({ screen: 'on' }), tick(offTick()))
    const woken = { ...off, screen: 'on' as const }

    expect(run(woken, tick(gapTick())).screen).toBe('on')
  })

  it('set_screen by hand clears it: the end leaves the screen alone', () => {
    const off = run(state({ screen: 'on' }), tick(offTick()))

    const woken = run(off, { type: 'set_screen', screen: 'on' })
    expect(woken.schedule?.screen_off).toBe(false)
    const darkAgain = run(woken, { type: 'set_screen', screen: 'off' })

    expect(run(darkAgain, tick(gapTick())).screen).toBe('off')
  })

  it('does nothing while the schedule is paused for the night, but still turns the screen on at the end of a window it began', () => {
    const night = run(state({ screen: 'on' }), { type: 'night_view', on: true })
    const withRun = { ...night, schedule: runOf({ paused_by: 'night' }) }
    expect(run(withRun, tick(offTick({ window_start: NEXT_WINDOW }))).screen).toBe('on')

    const off = { ...withRun, screen: 'off' as const, schedule: runOf({ kind: 'screen_off', screen_off: true, paused_by: 'night' }) }
    expect(run(off, tick(gapTick())).screen).toBe('on')
  })

  it('a pause by hand ending at the new window lets the new window turn the screen off', () => {
    const paused = state({ screen: 'on', schedule: runOf({ paused_by: 'manual', paused_until: later(HOUR) }) })

    expect(run(paused, tick(offTick({ window_start: NEXT_WINDOW }))).screen).toBe('off')
  })

  it('a pause by hand in a screen-off window keeps the window\'s one edge: it does not turn the screen on or off again', () => {
    const off = run(state({ screen: 'on' }), tick(offTick()))
    const paused = run(off, { type: 'pause_schedule', minutes: 10 })

    expect(runAt(paused, later(11 * MINUTE), tick(offTick()))).toMatchObject({ screen: 'off', schedule: { screen_off: true, paused_by: null } })
  })

  it('does not turn the screen off with a playlist, or in a gap', () => {
    expect(run(state({ screen: 'on' }), tick(gapTick())).screen).toBe('on')
    expect(run(state({ screen: 'on' }), tick(playlistTick())).screen).toBe('on')
  })
})

describe('a playlist under a share', () => {
  const A = 'a'.repeat(64)
  const share = (from: DisplayState) => reduceCommand(from, commandSchema.parse({ type: 'show_shared', photos: [A] }), ctx())

  it('leaves the view alone, and records the step', () => {
    const sharing = share(state({ view: 'agenda' }))
    expect(sharing.shared).not.toBeNull()

    const next = run(sharing, tick(playlistTick({ step: 1, show: { view: 'week', layout: null, photo_feed: null, scene: null } })))

    expect(next.view).toBe(sharing.view)
    expect(next.shared).toEqual(sharing.shared)
    expect(next.schedule).toMatchObject({ step: 1, paused_by: null })
  })

  it('sets the step on the next tick after the share has ended', () => {
    const sharing = run(share(state({ view: 'month' })), tick(playlistTick({ step: 1, show: { view: 'week', layout: null, photo_feed: null, scene: null } })))

    const ended = run(sharing, { type: 'end_shared' })
    expect(ended.shared).toBeNull()
    expect(ended.view).toBe('month')

    expect(run(ended, tick(playlistTick({ step: 1, show: { view: 'week', layout: null, photo_feed: null, scene: null } }))).view).toBe('week')
  })

  it('still carries the feed and screen edge: a screen-off window turns the screen off under a share', () => {
    const next = run(share(state({ screen: 'on' })), tick(offTick()))

    expect(next.screen).toBe('off')
  })
})

describe('the stored run', () => {
  it('reads a run as stored', () => {
    expect(displayStateSchema.parse({ schedule: runOf() }).schedule).toEqual(runOf())
  })

  it('reads the older YAML window, and schedules_off beside it, as no schedule', () => {
    const old = { schedule: 'mornings', rule: 0, view: 'agenda', return_view: 'month', layout: null, return_layout: null, photo_feed: null }

    const parsed = displayStateSchema.parse({ ...defaultDisplayState(), schedules_off: ['mornings'], schedule: old })

    expect(parsed.schedule).toBeNull()
    expect(parsed).not.toHaveProperty('schedules_off')
  })

  it('reads a state with no schedule as none', () => {
    expect(displayStateSchema.parse({}).schedule).toBeNull()
  })
})
