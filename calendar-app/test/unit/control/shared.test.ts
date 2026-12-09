import { describe, expect, it } from 'vitest'
import { commandSchema, displayStateSchema, sharedStateSchema } from '../../../shared/display'
import type { Command, CommandInput, DisplayState } from '../../../shared/display'
import { defaultDisplayState, expireState, nextExpiry, reduceCommand } from '../../../server/control/commands'
import type { ControlCommand, ControlContext } from '../../../server/control/commands'
import type { LayoutSummary } from '../../../shared/layouts'

// `show_shared` and `end_shared`, and the two internal commands that go with
// them: photos shared to the wall from a phone, held for a while, then the wall
// goes back to what it was doing (docs/share-to-wall-plan.md §2).

const NOW = new Date('2026-10-28T12:00:00Z')
const SECOND = 1000
const MINUTE = 60_000

const A = 'a'.repeat(64)
const B = 'b'.repeat(64)
const C = 'c'.repeat(64)
const D = 'd'.repeat(64)

const KITCHEN: LayoutSummary = { id: 'kitchen', name: 'Kitchen', components: ['week', 'agenda'], photo_feed: null }

function ctx(now: Date | number = NOW, extra: Partial<ControlContext> = {}): ControlContext {
  return { now: new Date(now), timeZone: 'Europe/London', monthReturnMinutes: 15, weekStart: 'monday', photosConfigured: true, layouts: [KITCHEN], ...extra }
}

function state(overrides: Partial<DisplayState> = {}): DisplayState {
  return { ...defaultDisplayState(), ...overrides }
}

const later = (ms: number) => new Date(NOW.getTime() + ms).toISOString()

/** The command with the schema's defaults filled in, as the API hands it over. */
const show = (input: Omit<Extract<CommandInput, { type: 'show_shared' }>, 'type'>): Command => commandSchema.parse({ type: 'show_shared', ...input })

const run = (start: DisplayState, command: ControlCommand, now: Date | number = NOW, extra: Partial<ControlContext> = {}) => reduceCommand(start, command, ctx(now, extra))

/** A state with a share already up. */
function sharing(overrides: Partial<NonNullable<DisplayState['shared']>> = {}, rest: Partial<DisplayState> = {}): DisplayState {
  return state({ view: 'photo', shared: { photos: [A, B, C], index: 0, until: later(5 * MINUTE), restore_view: 'month', restore_screen: false, ...overrides }, ...rest })
}

describe('the show_shared and end_shared commands', () => {
  it('fills in waking the screen and leaves the time to the config', () => {
    expect(show({ photos: [A] })).toEqual({ type: 'show_shared', photos: [A], wake: true })
    expect(show({ photos: [A], minutes: null })).toMatchObject({ minutes: null })
  })

  it('refuses ids that are not a SHA-256, no photos, more than 20 and a time out of range', () => {
    const parse = (command: object) => commandSchema.safeParse({ type: 'show_shared', ...command }).success
    expect(parse({ photos: [A] })).toBe(true)
    expect(parse({ photos: ['nope'] })).toBe(false)
    expect(parse({ photos: ['A'.repeat(64)] })).toBe(false)
    expect(parse({ photos: [] })).toBe(false)
    expect(parse({ photos: Array.from({ length: 20 }, () => A) })).toBe(true)
    expect(parse({ photos: Array.from({ length: 21 }, () => A) })).toBe(false)
    expect(parse({ photos: [A], minutes: 0 })).toBe(false)
    expect(parse({ photos: [A], minutes: 1441 })).toBe(false)
    expect(parse({ photos: [A], minutes: 1.5 })).toBe(false)
    expect(parse({ photos: [A], minutes: 1440 })).toBe(true)
    expect(parse({})).toBe(false)
    expect(parse({ photos: [A], extra: true })).toBe(false)
  })

  it('takes end_shared with nothing else, and the message lists both', () => {
    expect(commandSchema.safeParse({ type: 'end_shared' }).success).toBe(true)
    expect(commandSchema.safeParse({ type: 'end_shared', now: true }).success).toBe(false)
    const result = commandSchema.safeParse({ type: 'nope' })
    expect(result.success ? '' : result.error.issues[0]!.message).toContain('show_shared, end_shared')
  })

  it('cannot be sent the internal commands', () => {
    expect(commandSchema.safeParse({ type: 'shared_advance' }).success).toBe(false)
    expect(commandSchema.safeParse({ type: 'shared_forget', photo: A }).success).toBe(false)
  })

  it('has a shared state that parses, defaults to null, and is strict', () => {
    expect(displayStateSchema.parse({}).shared).toBeNull()
    const shared = { photos: [A], index: 0, until: null, restore_view: null, restore_screen: false }
    expect(sharedStateSchema.parse(shared)).toEqual(shared)
    expect(sharedStateSchema.safeParse({ ...shared, photos: [] }).success).toBe(false)
    expect(sharedStateSchema.safeParse({ ...shared, extra: 1 }).success).toBe(false)
    expect(sharedStateSchema.safeParse({ ...shared, restore_view: 'sideways' }).success).toBe(false)
  })
})

describe('showing shared photos', () => {
  it('puts the photos on the photo frame for the config hold, on the first one', () => {
    const next = run(state(), show({ photos: [A, B] }), NOW, { shareHoldMinutes: 5 })

    expect(next.view).toBe('photo')
    expect(next.shared).toEqual({ photos: [A, B], index: 0, until: later(5 * MINUTE), restore_view: 'month', restore_screen: false })
  })

  it('holds for 5 minutes when the context says nothing', () => {
    expect(run(state(), show({ photos: [A] })).shared!.until).toBe(later(5 * MINUTE))
  })

  it('uses the minutes it is given over the config, and null holds until someone changes the wall', () => {
    expect(run(state(), show({ photos: [A], minutes: 15 }), NOW, { shareHoldMinutes: 5 }).shared!.until).toBe(later(15 * MINUTE))
    expect(run(state(), show({ photos: [A], minutes: null })).shared!.until).toBeNull()
  })

  it('stretches the hold so every photo gets its interval', () => {
    const photos = [A, B, C, D]
    // 4 photos at 120 seconds each is 8 minutes, which is over the 1 minute asked for.
    expect(run(state(), show({ photos, minutes: 1 }), NOW, { photoIntervalSeconds: 120 }).shared!.until).toBe(later(8 * MINUTE))
    // A hold that is long enough is not shortened.
    expect(run(state(), show({ photos, minutes: 10 }), NOW, { photoIntervalSeconds: 120 }).shared!.until).toBe(later(10 * MINUTE))
    // The interval defaults to 60 seconds.
    expect(run(state(), show({ photos: Array.from({ length: 20 }, () => A), minutes: 1 })).shared!.until).toBe(later(20 * MINUTE))
  })

  it('does not stretch a hold until someone changes the wall', () => {
    expect(run(state(), show({ photos: [A, B], minutes: null }), NOW, { photoIntervalSeconds: 600 }).shared!.until).toBeNull()
  })

  it('stays on the photo frame without remembering a view', () => {
    const next = run(state({ view: 'photo' }), show({ photos: [A] }))

    expect(next.shared!.restore_view).toBeNull()
  })

  it.each(['month', 'agenda', 'week', 'week_parts', 'week_photo', 'custom', 'night'] as const)('moves the %s view to the photo frame and remembers it', (view) => {
    const next = run(state({ view, layout: view === 'custom' ? 'kitchen' : null }), show({ photos: [A] }))

    expect(next.view).toBe('photo')
    expect(next.shared!.restore_view).toBe(view)
  })

  it('turns a screen that is off on, and remembers to turn it off again', () => {
    const next = run(state({ screen: 'off' }), show({ photos: [A] }))

    expect(next).toMatchObject({ screen: 'on', shared: { restore_screen: true } })
  })

  it('leaves a screen that is off, off, without wake', () => {
    const next = run(state({ screen: 'off' }), show({ photos: [A], wake: false }))

    expect(next).toMatchObject({ screen: 'off', shared: { restore_screen: false } })
  })

  it('wakes the screen whatever the hour: it is a command, with no quiet hours to ask', () => {
    const night = new Date('2026-10-28T03:00:00Z')
    expect(run(state({ screen: 'off' }), show({ photos: [A] }), night)).toMatchObject({ screen: 'on' })
  })

  it('leaves a screen that was already on, on, when it ends', () => {
    const shown = run(state(), show({ photos: [A], minutes: 1 }))

    expect(expireState(shown, ctx(NOW.getTime() + MINUTE))).toMatchObject({ screen: 'on', shared: null })
  })

  it('replaces a share and keeps the first one to go back to', () => {
    const first = run(state({ view: 'agenda', screen: 'off' }), show({ photos: [A, B], minutes: 5 }))
    const second = run(first, show({ photos: [C], minutes: 10 }), NOW.getTime() + 30 * SECOND)

    expect(second.shared).toEqual({ photos: [C], index: 0, until: later(30 * SECOND + 10 * MINUTE), restore_view: 'agenda', restore_screen: true })
    const ended = expireState(second, ctx(NOW.getTime() + 30 * SECOND + 10 * MINUTE))
    expect(ended).toMatchObject({ view: 'agenda', screen: 'off', shared: null })
  })

  it('does not take over the screen of a share when someone had turned it off and on again', () => {
    const first = run(state({ screen: 'off' }), show({ photos: [A] }))
    const chosen = run(first, { type: 'set_screen', screen: 'on' })
    const second = run(chosen, show({ photos: [B] }))

    expect(second.shared!.restore_screen).toBe(false)
  })

  it('does not undo a view it did not move: a share over the photo frame stays there afterwards', () => {
    const first = run(state({ view: 'photo' }), show({ photos: [A], minutes: 1 }))

    expect(expireState(first, ctx(NOW.getTime() + MINUTE))).toMatchObject({ view: 'photo', shared: null })
  })

  it('keeps the view toggle_photo goes back to as the one before the share', () => {
    const next = run(state({ view: 'week' }), show({ photos: [A] }))

    expect(next.last_calendar_view).toBe('week')
  })
})

describe('the end of a share', () => {
  const photos = [A, B]

  it('puts the view back when its time is up, and not before', () => {
    const shown = run(state({ view: 'week_photo' }), show({ photos, minutes: 5 }))

    expect(expireState(shown, ctx(NOW.getTime() + 5 * MINUTE - 1))).toBe(shown)
    expect(expireState(shown, ctx(NOW.getTime() + 5 * MINUTE))).toMatchObject({ view: 'week_photo', shared: null })
  })

  it('puts a custom view back with the same layout, which stayed', () => {
    const shown = run(state({ view: 'custom', layout: 'kitchen' }), show({ photos, minutes: 5 }))
    expect(shown.layout).toBe('kitchen')

    expect(expireState(shown, ctx(NOW.getTime() + 5 * MINUTE))).toMatchObject({ view: 'custom', layout: 'kitchen', shared: null })
  })

  it('turns the screen off again if the share turned it on', () => {
    const shown = run(state({ screen: 'off' }), show({ photos, minutes: 5 }))

    expect(expireState(shown, ctx(NOW.getTime() + 5 * MINUTE))).toMatchObject({ screen: 'off', view: 'month', shared: null })
  })

  it('never ends a hold that is until someone changes the wall', () => {
    const shown = run(state(), show({ photos, minutes: null }))

    expect(expireState(shown, ctx(NOW.getTime() + 24 * 60 * MINUTE))).toBe(shown)
    expect(nextExpiry(shown, ctx())).toBeNull()
  })

  it('is one of the times the service wakes up for', () => {
    const shown = run(state(), show({ photos, minutes: 5 }))

    expect(nextExpiry(shown, ctx())).toEqual(new Date(NOW.getTime() + 5 * MINUTE))
  })

  it('ends at once with end_shared, with the same restore', () => {
    const shown = run(state({ view: 'agenda', screen: 'off' }), show({ photos }))

    expect(run(shown, { type: 'end_shared' })).toMatchObject({ view: 'agenda', screen: 'off', shared: null })
  })

  it('does nothing for end_shared when there is no share', () => {
    const before = state({ view: 'agenda', last_calendar_view: 'agenda' })

    expect(run(before, { type: 'end_shared' })).toEqual(before)
  })

  it('leaves a view someone chose where it is when the time is up', () => {
    // The wall moved off the photo frame, which already ended the share; this is the timer firing on a stale state.
    const stale = sharing({ restore_view: 'month' }, { view: 'agenda' })

    expect(expireState(stale, ctx(NOW.getTime() + 5 * MINUTE))).toMatchObject({ view: 'agenda', shared: null })
  })

  it.each([
    ['set_view', { type: 'set_view', view: 'week' }],
    ['set_view to the photo frame', { type: 'set_view', view: 'photo' }],
    ['next_view', { type: 'next_view' }],
    ['toggle_photo', { type: 'toggle_photo' }],
    ['set_layout', { type: 'set_layout', layout: 'kitchen' }],
    ['photo_next', { type: 'photo_next' }],
  ] as [string, Command][])('ends on %s, with no restore', (_name, command) => {
    const shown = run(state({ view: 'agenda', screen: 'off' }), show({ photos: [A, B] }))
    const next = run(shown, command)

    expect(next.shared).toBeNull()
    // The new choice stands, and the screen the share turned on stays on.
    expect(next.screen).toBe('on')
    if (command.type === 'set_view') expect(next.view).toBe(command.view)
    // The toggle goes back to the view before the photo frame, which is the wall's own choice and not the share's restore.
    if (command.type === 'toggle_photo') expect(next.view).toBe('agenda')
    if (command.type === 'next_view') expect(next.view).not.toBe('photo')
    if (command.type === 'photo_next') expect(next.view).toBe('photo')
  })

  it('ends when the screen is turned off, and is not turned on again', () => {
    const shown = run(state({ view: 'agenda', screen: 'off' }), show({ photos: [A] }))
    const off = run(shown, { type: 'set_screen', screen: 'off' })

    expect(off).toMatchObject({ screen: 'off', shared: null, view: 'photo' })
  })

  it('keeps the share when the screen is chosen on, and then leaves the screen as it is at the end', () => {
    const shown = run(state({ screen: 'off' }), show({ photos: [A], minutes: 5 }))
    const chosen = run(shown, { type: 'set_screen', screen: 'on' })

    expect(chosen.shared).toMatchObject({ restore_screen: false, photos: [A] })
    expect(expireState(chosen, ctx(NOW.getTime() + 5 * MINUTE))).toMatchObject({ screen: 'on', shared: null })
  })

  it('leaves the share alone for every other command', () => {
    const shown = run(state(), show({ photos: [A, B] }))
    const others: Command[] = [
      { type: 'set_brightness', brightness: 40 },
      { type: 'set_overlay', overlay: { text: 'hello' } },
      { type: 'set_photo_source', photo_source: 'local' },
      { type: 'set_auto_presence', auto_presence: false },
      { type: 'set_auto_brightness', auto_brightness: false },
      { type: 'set_camera', camera: null, seconds: 60, wake: true },
      { type: 'set_screen', screen: 'on' },
      { type: 'refresh' },
      { type: 'show_wall' },
    ]
    for (const command of others) expect(run(shown, command).shared).toEqual(shown.shared)
  })

  it('goes without a restore when the view is moved off the photo frame by a schedule window', () => {
    const shown = run(state({ view: 'agenda' }), show({ photos: [A, B] }))
    const moved = run(shown, { type: 'schedule_start', schedule: 'mornings', rule: 0, view: 'week' })

    expect(moved).toMatchObject({ view: 'week', shared: null })
  })

  it('goes without a restore when the night view comes up', () => {
    const shown = run(state({ view: 'agenda' }), show({ photos: [A] }))

    expect(run(shown, { type: 'set_view', view: 'night' })).toMatchObject({ view: 'night', shared: null })
  })

  it('survives a schedule window that shows the photo frame too', () => {
    const shown = run(state({ view: 'agenda' }), show({ photos: [A] }))

    expect(run(shown, { type: 'schedule_start', schedule: 'mornings', rule: 0, view: 'photo' }).shared).not.toBeNull()
  })
})

describe('moving through the photos', () => {
  it('advances one photo at a time and stops on the last', () => {
    let current = run(state(), show({ photos: [A, B, C] }))

    current = run(current, { type: 'shared_advance' })
    expect(current.shared!.index).toBe(1)
    current = run(current, { type: 'shared_advance' })
    expect(current.shared!.index).toBe(2)
    current = run(current, { type: 'shared_advance' })
    expect(current.shared!.index).toBe(2)
    expect(current.shared).not.toBeNull()
  })

  it('keeps one photo on one photo', () => {
    expect(run(run(state(), show({ photos: [A] })), { type: 'shared_advance' }).shared!.index).toBe(0)
  })

  it('does nothing without a share', () => {
    const before = state()

    expect(run(before, { type: 'shared_advance' })).toEqual(before)
  })

  it('does not change the hold: only the time ends it', () => {
    const shown = run(state(), show({ photos: [A, B], minutes: 5 }))

    expect(run(shown, { type: 'shared_advance' }).shared!.until).toBe(shown.shared!.until)
  })
})

describe('forgetting a deleted photo', () => {
  it('takes an earlier photo out and keeps the one on show', () => {
    const next = run(sharing({ photos: [A, B, C], index: 2 }), { type: 'shared_forget', photo: A })

    expect(next.shared).toMatchObject({ photos: [B, C], index: 1 })
  })

  it('takes a later photo out and leaves the index', () => {
    const next = run(sharing({ photos: [A, B, C], index: 0 }), { type: 'shared_forget', photo: C })

    expect(next.shared).toMatchObject({ photos: [A, B], index: 0 })
  })

  it('takes the middle one, on show, out and stays at the same position', () => {
    const next = run(sharing({ photos: [A, B, C], index: 1 }), { type: 'shared_forget', photo: B })

    expect(next.shared).toMatchObject({ photos: [A, C], index: 1 })
  })

  it('takes the last one, on show, out and moves back to the new last', () => {
    const next = run(sharing({ photos: [A, B, C], index: 2 }), { type: 'shared_forget', photo: C })

    expect(next.shared).toMatchObject({ photos: [A, B], index: 1 })
  })

  it('ends the share, with its restore, when the last photo goes', () => {
    const start = sharing({ photos: [A], restore_view: 'agenda', restore_screen: true }, { screen: 'on' })
    const next = run(start, { type: 'shared_forget', photo: A })

    expect(next).toMatchObject({ shared: null, view: 'agenda', screen: 'off' })
  })

  it('ignores a photo the share does not hold, and a display with no share', () => {
    const start = sharing()
    expect(run(start, { type: 'shared_forget', photo: D })).toEqual(start)
    const none = state()
    expect(run(none, { type: 'shared_forget', photo: A })).toEqual(none)
  })
})
