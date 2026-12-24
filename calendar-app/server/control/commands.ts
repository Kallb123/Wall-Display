import { addMonths, addMonthsToDate, addMonthsToWeek, addWeeks, currentMonth, currentWeek, dayDiff, DAYS_RANGE, DEFAULT_SHARE_MINUTES, displayStateSchema, firstDayOfWeek, MONTH_RANGE, monthDiff, NEXT_VIEW_ORDER, RETURN_VIEWS, showsPhotos, WEEK_RANGE, weekDiff, weekOfMonth } from '../../shared/display'
import type { CameraSummary, Command, DaysStep, DisplayState, MonitorInput, MonthKey, ScheduleRun, View, WeekKey } from '../../shared/display'
import { layoutShowsPhotos, viewShowsDays, viewShowsMonth, viewShowsWeek } from '../../shared/layouts'
import type { LayoutSummary } from '../../shared/layouts'
import { addDays, todayIn } from '../../shared/dates'
import { premadeId, shownByChoice } from '../../shared/premade-layouts'

import { applyScheduleTick } from '../../shared/schedule-tick'
import type { ScheduleTick } from '../../shared/schedule-tick'

export type { ScheduleTick }

/**
 * The commands only the server sends for schedules (PR P.3): the runner's
 * `schedule_tick` (the entry and step in force), `schedule_anchor` (the anchor
 * the control works out for a `next_step`), and the auto brightness policy's
 * `night_view` (its night action, which pauses a schedule until the room is
 * light). They are not in `commandSchema`, so neither the HTTP API nor MQTT can
 * send them.
 */
export type ScheduleCommand =
  | { type: 'schedule_tick', tick: ScheduleTick }
  | { type: 'schedule_anchor', anchor: { window_start: string, at: string } }
  | { type: 'night_view', on: boolean, layout?: string, return_view?: View, return_layout?: string }

/**
 * The command only the MQTT bridge sends: the Pi agent saying which input the
 * monitor is showing (`pi/screen/input`), or null when it no longer says. `app`
 * is the monitor's app when the route reports one. Not in `commandSchema`, so
 * neither the HTTP API nor MQTT commands nor a trigger can send it.
 */
export type MonitorCommand = { type: 'monitor_input', input: MonitorInput | null, app?: string | null }

/**
 * The commands only the server sends while photos are shared to the wall
 * (PR W.1): `shared_advance` is the photo rotation's tick moving a share on to
 * its next photo, and `shared_forget` says a shared photo was deleted. Not in
 * `commandSchema`, so neither the HTTP API nor MQTT nor a trigger can send them.
 */
export type SharedCommand =
  | { type: 'shared_advance' }
  | { type: 'shared_forget', photo: string }

/** Every command the control service applies: the public ones, the schedule policy's, the monitor's and the sharing ones. */
export type ControlCommand = Command | ScheduleCommand | MonitorCommand | SharedCommand

// What each command does to a display's state, and the rules that change it
// with the passing of time (architecture §7.1). Pure: no I/O and no timers.
// The clock comes in through the context, so a test sets it. The service
// (service.ts) stores the result, broadcasts it and runs the timer.

export interface ControlContext {
  now: Date
  /** The display time zone, which decides what the current month is. */
  timeZone: string
  /** The display's `month_return_minutes`. */
  monthReturnMinutes: number
  /** The display's `week_start`, which decides the first day of a week. */
  weekStart: 'monday' | 'sunday'
  /** The display's `resume_after_minutes`: how long a view chosen by hand pauses its schedule. Default: 30. */
  resumeAfterMinutes?: number
  /** Whether a photo source is set up. Without one `next_view` skips the week and photo view, whose photo pane would be empty. */
  photosConfigured: boolean
  /** The custom layouts (PR 5.17), by name. What `set_layout` may name, and what `next_view` steps through after the built-in views. */
  layouts: readonly LayoutSummary[]
  /** The cameras in the config: what `set_camera` may name. Default: none. */
  cameras?: readonly CameraSummary[]
  /** `photos.interval_seconds`: a share is held for at least this long for each of its photos. Default: 60. */
  photoIntervalSeconds?: number
  /** `share.hold_minutes`: how long a `show_shared` that names no time holds the wall. Default: 5. */
  shareHoldMinutes?: number
  /** The length in ms of a shared video, or null for a shared still (or one that isn't there): a video is played to its end in its turn. Default: null for every id. */
  sharedDurationMs?: (id: string) => number | null
}

const MINUTE_MS = 60_000
/** The photo interval when the context doesn't say (`photos.interval_seconds`'s default). */
const DEFAULT_PHOTO_INTERVAL_SECONDS = 60

export function defaultDisplayState(): DisplayState {
  return displayStateSchema.parse({})
}

/** What a display's config says it starts with (`initial_state`). Every key is optional. */
export interface InitialStateConfig {
  view?: Exclude<View, 'custom'> | undefined
  photo_source?: DisplayState['photo_source'] | undefined
  auto_presence?: boolean | undefined
  auto_brightness?: boolean | undefined
}

/**
 * The state of a display that has none stored: the default, with whatever the
 * config's `initial_state` sets laid over it. A starting view that the display
 * can return to is also the view `toggle_photo` goes back to. Used only for a
 * display with no stored state; a stored state always wins.
 */
export function initialDisplayState(initial?: InitialStateConfig): DisplayState {
  const base = defaultDisplayState()
  if (!initial) return base
  const view = initial.view ?? base.view
  return {
    ...base,
    view,
    last_calendar_view: (RETURN_VIEWS as readonly View[]).includes(view) ? view as DisplayState['last_calendar_view'] : base.last_calendar_view,
    photo_source: initial.photo_source ?? base.photo_source,
    auto_presence: initial.auto_presence ?? base.auto_presence,
    auto_brightness: initial.auto_brightness ?? base.auto_brightness,
  }
}

/** The layout the display's `layout` field names, if it is still in the library. */
function layoutOf(state: Pick<DisplayState, 'layout'>, ctx: Pick<ControlContext, 'layouts'>): LayoutSummary | undefined {
  return state.layout === null ? undefined : ctx.layouts.find(layout => layout.id === state.layout)
}

/** One stop of `next_view`: a built-in view, or a custom layout. */
type Stop = { view: View, layout: null } | { view: 'custom', layout: LayoutSummary }

/**
 * Where `next_view` goes from the current view: the built-in order, then the
 * custom layouts by name, then round again. The views that show photos, and the
 * layouts with a photo pane, are left out when no photo source is set up.
 */
function viewAfter(state: DisplayState, ctx: ControlContext): Pick<DisplayState, 'view' | 'layout'> {
  const stops: Stop[] = [
    ...NEXT_VIEW_ORDER.map((view): Stop => ({ view, layout: null })),
    ...ctx.layouts.map((layout): Stop => ({ view: 'custom', layout })),
  ]
  const available = (stop: Stop): boolean => ctx.photosConfigured || !(stop.layout ? layoutShowsPhotos(stop.layout) : showsPhotos(stop.view))
  const index = stops.findIndex(stop => stop.layout ? state.view === 'custom' && stop.layout.id === state.layout : stop.view === state.view)
  // From a view outside the order the first view is next; from one that was left out (week_photo without photos) the one after it in the full order is.
  for (let step = 1; step <= stops.length; step++) {
    const stop = stops[(index + step) % stops.length]!
    if (available(stop)) return { view: stop.view, layout: stop.layout ? stop.layout.id : state.layout }
  }
  return { view: stops[0]!.view, layout: state.layout }
}

/** `set_view`. The custom view shows the layout the display last had if it is still there, else the first layout, and with no layouts at all it changes nothing. */
function setView(state: DisplayState, view: View, ctx: ControlContext): DisplayState {
  if (view !== 'custom') return { ...state, view }
  const layout = layoutOf(state, ctx) ?? ctx.layouts[0]
  return layout ? { ...state, view, layout: layout.id } : state
}

/** What a view shows that a pin can move: `month`, `week` and `days`, each with a pin of its own in the state. */
type Span = DaysStep

/** A move of the dates on the wall: back to now, one step of `by` back or forward, or to the span that holds `date`. */
type Move = { by: Span, to: 'current' | 'prev' | 'next' } | { by: Span, to: 'date', date: string }

/**
 * Which pin a move by each span goes to, the best first. A view that shows the
 * span itself moves that; otherwise the nearest thing it does show moves, so
 * "next month" on a day grid is the same grid a month on. Exactly one pin moves,
 * so a layout with a month and a week keeps the two apart, as the remote does.
 */
const PIN_ORDER: Record<Span, readonly Span[]> = {
  month: ['month', 'week', 'day'],
  week: ['week', 'day', 'month'],
  day: ['day', 'week', 'month'],
}

function spanFor(by: Span, state: DisplayState, ctx: ControlContext): Span | undefined {
  const layout = layoutOf(state, ctx)
  const shows: Record<Span, boolean> = {
    month: viewShowsMonth(state.view, layout),
    week: viewShowsWeek(state.view, layout),
    day: viewShowsDays(state.view, layout),
  }
  return PIN_ORDER[by].find(span => shows[span])
}

const clamp = (value: number, range: number): number => Math.max(-range, Math.min(range, value))

/** Each of these pins one span, clamped to its range. The current one is stored as null. Every pick of another restarts the return clock, even the same one again: someone is browsing. */
function pinMonth(state: DisplayState, target: MonthKey, ctx: ControlContext): DisplayState {
  const current = currentMonth(ctx.now, ctx.timeZone)
  const month = addMonths(current, clamp(monthDiff(current, target), MONTH_RANGE))
  return month === current ? { ...state, month: null, month_set_at: null } : { ...state, month, month_set_at: ctx.now.toISOString() }
}

function pinWeek(state: DisplayState, target: WeekKey, ctx: ControlContext): DisplayState {
  const current = currentWeek(ctx.now, ctx.timeZone, ctx.weekStart)
  const week = addWeeks(current, clamp(weekDiff(current, target), WEEK_RANGE))
  return week === current ? { ...state, week: null, week_set_at: null } : { ...state, week, week_set_at: ctx.now.toISOString() }
}

function pinDay(state: DisplayState, target: string, ctx: ControlContext): DisplayState {
  const today = todayIn(ctx.now, ctx.timeZone)
  const days = addDays(today, clamp(dayDiff(today, target), DAYS_RANGE))
  return days === today ? { ...state, days: null, days_set_at: null } : { ...state, days, days_set_at: ctx.now.toISOString() }
}

/**
 * Moves the pin of the `span` on show. A step smaller than the span moves it by
 * one of its own (a month can't show "a week on", so "next week" is the next
 * month), so a press always changes the wall. A date in the current month or
 * week, asked for as that month or week, is the current one: a day grid then
 * goes to today and not to the 1st.
 */
function movePin(state: DisplayState, span: Span, move: Move, ctx: ControlContext): DisplayState {
  const today = todayIn(ctx.now, ctx.timeZone)
  const thisWeek = firstDayOfWeek(today, ctx.weekStart)
  const count = move.to === 'prev' ? -1 : 1

  switch (span) {
    case 'month': {
      const current = today.slice(0, 7)
      if (move.to === 'current') return pinMonth(state, current, ctx)
      if (move.to === 'date') return pinMonth(state, move.date.slice(0, 7), ctx)
      return pinMonth(state, addMonths(state.month ?? current, count), ctx)
    }
    case 'week': {
      if (move.to === 'current') return pinWeek(state, thisWeek, ctx)
      if (move.to === 'date') {
        if (move.by !== 'month') return pinWeek(state, firstDayOfWeek(move.date, ctx.weekStart), ctx)
        const month = move.date.slice(0, 7)
        return pinWeek(state, month === today.slice(0, 7) ? thisWeek : weekOfMonth(month, 1, ctx.weekStart), ctx)
      }
      const from = state.week ?? thisWeek
      return pinWeek(state, move.by === 'month' ? addMonthsToWeek(from, count, ctx.weekStart) : addWeeks(from, count), ctx)
    }
    case 'day': {
      if (move.to === 'current') return pinDay(state, today, ctx)
      if (move.to === 'date') {
        if (move.by === 'day') return pinDay(state, move.date, ctx)
        if (move.by === 'week') {
          const week = firstDayOfWeek(move.date, ctx.weekStart)
          return pinDay(state, week === thisWeek ? today : week, ctx)
        }
        const month = move.date.slice(0, 7)
        return pinDay(state, month === today.slice(0, 7) ? today : `${month}-01`, ctx)
      }
      return pinDay(state, stepDay(state.days ?? today, move.by, count), ctx)
    }
  }
}

const isStep = (value: string): value is 'current' | 'prev' | 'next' => value === 'current' || value === 'prev' || value === 'next'

/**
 * `set_month` and `set_week`. They move the dates of whatever view is up and
 * leave the view alone (`movePin`). Only a view with no dates to move (the photo
 * frame, night, a layout of photos or stars) gives way to the month or week view.
 */
function setMonth(state: DisplayState, month: Extract<Command, { type: 'set_month' }>['month'], ctx: ControlContext): DisplayState {
  const move: Move = isStep(month) ? { by: 'month', to: month } : { by: 'month', to: 'date', date: `${month}-01` }
  const span = spanFor('month', state, ctx)
  return span ? movePin(state, span, move, ctx) : movePin({ ...state, view: 'month' }, 'month', move, ctx)
}

function setWeek(state: DisplayState, week: Extract<Command, { type: 'set_week' }>['week'], ctx: ControlContext): DisplayState {
  const move: Move = isStep(week) ? { by: 'week', to: week } : { by: 'week', to: 'date', date: week }
  const span = spanFor('week', state, ctx)
  return span ? movePin(state, span, move, ctx) : movePin({ ...state, view: 'week' }, 'week', move, ctx)
}

/** `date` moved one step of `by` forward (`count` 1) or back (-1). */
function stepDay(date: string, by: DaysStep, count: number): string {
  switch (by) {
    case 'day': return addDays(date, count)
    case 'week': return addDays(date, count * 7)
    case 'month': return addMonthsToDate(date, count)
  }
}

/** `set_days`, which moves the dates on show like the two above. There is no view of days to switch to, so on a view with no dates it does nothing. */
function setDays(state: DisplayState, command: Extract<Command, { type: 'set_days' }>, ctx: ControlContext): DisplayState {
  // `by` is what a step moves by: a picked date is always that day.
  const move: Move = isStep(command.days) ? { by: command.by ?? 'day', to: command.days } : { by: 'day', to: 'date', date: command.days }
  const span = spanFor('day', state, ctx)
  return span ? movePin(state, span, move, ctx) : state
}

/**
 * The state after `command`. Always finishes with `expireState`, so the rules
 * below hold whatever the command did: leaving the month view, for instance,
 * drops the pinned month. `photo_next`, `refresh`, `reload`, `set_presence_camera`,
 * `set_kiosk` and `show_wall` change nothing here; the service carries them out (the
 * last three are the Pi's switches, not settings of the display).
 */
export function reduceCommand(state: DisplayState, command: ControlCommand, ctx: ControlContext): DisplayState {
  const next = apply(state, command, ctx)
  return expireState(pauseOnChange(rememberView(state, releaseShared(next, command)), command, ctx), ctx)
}

/** The commands that are someone changing the view by hand: they pause the schedule, so their choice stays up for a while. */
const PAUSES_THE_SCHEDULE: readonly ControlCommand['type'][] = ['set_view', 'next_view', 'toggle_photo', 'set_layout', 'set_month', 'set_week', 'set_days']

const DEFAULT_RESUME_AFTER_MINUTES = 30

/** The run paused by hand until `until`, or the end of the entry in force if that comes first. The step's feed no longer applies. */
function pausedRun(run: ScheduleRun, until: number | null): ScheduleRun {
  const entryEnds = run.entry_ends_at === null ? null : Date.parse(run.entry_ends_at)
  const end = until === null ? entryEnds : entryEnds === null ? until : Math.min(until, entryEnds)
  return { ...run, paused_until: end === null ? null : new Date(end).toISOString(), paused_by: 'manual', photo_feed: null, scene: null }
}

/**
 * Pauses the schedule when someone changes the view by hand (docs/schedules-plan.md
 * §2.3), for the display's `resume_after_minutes` or to the end of the entry in
 * force, whichever is first. Done for every command, like `rememberView`.
 */
function pauseOnChange(state: DisplayState, command: ControlCommand, ctx: ControlContext): DisplayState {
  if (state.schedule === null || !PAUSES_THE_SCHEDULE.includes(command.type)) return state
  const minutes = ctx.resumeAfterMinutes ?? DEFAULT_RESUME_AFTER_MINUTES
  return { ...state, schedule: pausedRun(state.schedule, ctx.now.getTime() + minutes * MINUTE_MS) }
}

/**
 * The runner's tick: records the entry and step in force, and acts on them
 * (docs/schedules-plan.md §2.3).
 * - A pause by hand ends when its time is up or a new window (or gap) begins; a
 *   pause by the night view lasts until the room is light. While paused nothing
 *   on the wall changes.
 * - A playlist step is level-triggered: the wall shows it whenever the
 *   schedule is not paused, except under a share, which sits on top (the share
 *   then goes back to the step when it ends).
 * - A screen-off entry is edge-triggered: the screen goes off when its window
 *   begins (or the first tick inside a window that began while the app was
 *   down), and back on when it ends if the schedule turned it off and it is
 *   still off. Turning the screen on by hand in between is left alone.
 * - A different schedule, or none, starts afresh, leaving the wall as it is.
 */
function tickSchedule(state: DisplayState, tick: ScheduleTick, ctx: ControlContext): DisplayState {
  return applyScheduleTick(state, tick, ctx.now)
}

/** `night_view`, the auto brightness policy's night action (§7.7): the night view, or the user's or pre-made layout that `layout` names, goes up and the schedule pauses until the room is light; then the pause ends and the step due shows, or without a schedule the view (and the user's layout) the policy remembered. */
function nightView(state: DisplayState, command: Extract<ScheduleCommand, { type: 'night_view' }>, ctx: ControlContext): DisplayState {
  if (command.on) {
    const shown = showOr(state, shownByChoice(command.layout ?? premadeId('night')), 'night', ctx)
    return shown.schedule === null ? shown : { ...shown, schedule: { ...shown.schedule, paused_until: null, paused_by: 'night', photo_feed: null, scene: null } }
  }
  if (state.schedule?.paused_by === 'night') return { ...state, schedule: { ...state.schedule, paused_until: null, paused_by: null } }
  return command.return_view === undefined ? state : showOr(state, { view: command.return_view, layout: command.return_layout ?? null }, 'month', ctx)
}

/** Shows `shown`, with the user's layout it names, if any, as the display's. A layout that is not in the library gives way to `fallback`. */
function showOr(state: DisplayState, shown: { view: View, layout: string | null }, fallback: View, ctx: ControlContext): DisplayState {
  if (shown.layout === null) return setView(state, shown.view, ctx)
  if (!ctx.layouts.some(layout => layout.id === shown.layout)) return setView(state, fallback, ctx)
  return { ...state, view: shown.view, layout: shown.layout }
}

/**
 * Keeps `last_calendar_view` as the view `toggle_photo` goes back to: whichever
 * view that isn't the photo frame the display was last on. Done for every
 * command, so it is right however the view changed (the remote, a button or
 * Home Assistant), and for a state stored before the field existed.
 */
function rememberView(before: DisplayState, after: DisplayState): DisplayState {
  const view = after.view !== 'photo' ? after.view : before.view !== 'photo' ? before.view : null
  return view === null || view === after.last_calendar_view ? after : { ...after, last_calendar_view: view }
}

function apply(state: DisplayState, command: ControlCommand, ctx: ControlContext): DisplayState {
  switch (command.type) {
    case 'set_view': return setView(state, command.view, ctx)
    case 'next_view': return { ...state, ...viewAfter(state, ctx) }
    case 'toggle_photo': return { ...state, view: state.view === 'photo' ? state.last_calendar_view : 'photo' }
    case 'set_month': return setMonth(state, command.month, ctx)
    case 'set_week': return setWeek(state, command.week, ctx)
    case 'set_days': return setDays(state, command, ctx)
    // Someone (or a policy) choosing the screen takes over from a camera that woke it: the camera going leaves the screen as it is.
    // The same goes for a share: turning the screen off ends it (it is not turned on again later), and choosing it on keeps the share but leaves the screen as it is when the share ends.
    case 'set_screen': return {
      ...state,
      screen: command.screen,
      // Someone (or a policy) choosing the screen during a screen-off window takes it over: the window's end leaves it as it is.
      schedule: state.schedule?.screen_off ? { ...state.schedule, screen_off: false } : state.schedule,
      camera: state.camera?.restore_screen ? { ...state.camera, restore_screen: false } : state.camera,
      shared: state.shared === null || command.screen === 'off' ? null : state.shared.restore_screen ? { ...state.shared, restore_screen: false } : state.shared,
    }
    case 'set_brightness': return { ...state, brightness: command.brightness }
    case 'set_photo_source': return { ...state, photo_source: command.photo_source }
    case 'set_auto_presence': return { ...state, auto_presence: command.auto_presence }
    case 'set_auto_brightness': return { ...state, auto_brightness: command.auto_brightness }
    // The control saves the choice as the display's preference, and the runner's next tick starts it; nothing changes here.
    // With `until` it runs that schedule until then (the service has checked the instant); without, it also ends an earlier "until".
    case 'set_schedule': return { ...state, schedule_until: command.until === undefined || command.schedule === null ? null : { schedule: command.schedule, until: new Date(command.until).toISOString() } }
    case 'pause_schedule': return state.schedule === null ? state : { ...state, schedule: pausedRun(state.schedule, command.minutes === null ? null : ctx.now.getTime() + command.minutes * MINUTE_MS) }
    case 'resume_schedule': return state.schedule === null ? state : { ...state, schedule: { ...state.schedule, paused_until: null, paused_by: null } }
    // The control turns it into `schedule_anchor`, which it can work out and this can't.
    case 'next_step': return state
    case 'schedule_anchor': return state.schedule === null ? state : { ...state, schedule: { ...state.schedule, anchor: command.anchor, paused_until: null, paused_by: null } }
    // The service refuses an id that is not in the library before it gets here; if one does arrive, nothing changes.
    case 'set_layout': return ctx.layouts.some(layout => layout.id === command.layout) ? { ...state, view: 'custom', layout: command.layout } : state
    case 'schedule_tick': return tickSchedule(state, command.tick, ctx)
    case 'night_view': return nightView(state, command, ctx)
    case 'set_overlay': {
      const { overlay } = command
      if (overlay === null) return { ...state, overlay: null }
      const until = overlay.ttl === undefined ? null : new Date(ctx.now.getTime() + overlay.ttl * 1000).toISOString()
      return { ...state, overlay: { text: overlay.text, icon: overlay.icon ?? null, until } }
    }
    case 'set_camera': return setCamera(state, command, ctx)
    case 'preview_special_day': {
      const until = new Date(ctx.now.getTime() + command.seconds * 1000).toISOString()
      // The schema makes sure exactly one of the two is there. A new preview replaces the one running.
      return { ...state, preview: command.id !== undefined ? { special_day: command.id, until } : { scene: command.scene!, until } }
    }
    // The app is only kept with `other`: a monitor on the wall has no app to name.
    case 'monitor_input': return { ...state, monitor_input: command.input, monitor_app: command.input === 'other' ? (command.app ?? null) : null }
    case 'show_shared': return showShared(state, command, ctx)
    case 'end_shared': return closeShared(state)
    case 'shared_advance': return state.shared === null ? state : { ...state, shared: { ...state.shared, index: Math.min(state.shared.index + 1, state.shared.photos.length - 1) } }
    case 'shared_forget': return forgetShared(state, command.photo)
    case 'photo_next':
    case 'refresh':
    case 'reload':
    case 'set_presence_camera':
    case 'set_kiosk':
    case 'show_wall':
      return state
  }
}

/**
 * `set_camera`. Showing a camera puts it up for `seconds` (a camera already up
 * is replaced, and its time starts again); with `wake` a screen that is off comes
 * on, and is remembered as the camera's to turn off again. Taking it down (null)
 * does what running out would. The service refuses an id that isn't in the
 * config; if one does arrive, nothing changes.
 */
function setCamera(state: DisplayState, command: Extract<Command, { type: 'set_camera' }>, ctx: ControlContext): DisplayState {
  if (command.camera === null) return closeCamera(state)
  const camera = ctx.cameras?.find(known => known.id === command.camera)
  if (!camera) return state
  const wakes = command.wake && state.screen === 'off'
  // A camera that replaces one which woke the screen inherits the job of turning it off again.
  const restore = wakes || (state.camera?.restore_screen === true && state.screen === 'on')
  return {
    ...state,
    screen: wakes ? 'on' : state.screen,
    camera: {
      id: camera.id,
      name: camera.name,
      url: camera.url,
      kind: camera.kind,
      until: new Date(ctx.now.getTime() + command.seconds * 1000).toISOString(),
      restore_screen: restore,
    },
  }
}

/** Takes the camera down, and turns the screen off again if the camera turned it on. A screen someone turned off meanwhile stays off. */
function closeCamera(state: DisplayState): DisplayState {
  if (state.camera === null) return state
  return { ...state, camera: null, screen: state.camera.restore_screen ? 'off' : state.screen }
}

/**
 * `show_shared`. The photos go up on the photo frame for the given minutes (the
 * config's hold when the command names none; null holds until someone changes
 * the wall), stretched so every item gets its turn (the photo interval, or a video's length when that is longer). A view other than
 * the photo frame (the week and photo view, a custom layout, night, any calendar
 * view) is remembered and put back at the end. With `wake` a screen that is off
 * comes on, even in quiet hours, and goes off again at the end. A share that
 * replaces a share keeps the first one's view and screen to go back to.
 */
function showShared(state: DisplayState, command: Extract<Command, { type: 'show_shared' }>, ctx: ControlContext): DisplayState {
  const minutes = command.minutes === undefined ? (ctx.shareHoldMinutes ?? DEFAULT_SHARE_MINUTES) : command.minutes
  // Each item has its turn: the photo interval, or for a video its length (and a second to spare) when that is longer.
  const interval = ctx.photoIntervalSeconds ?? DEFAULT_PHOTO_INTERVAL_SECONDS
  const turns = command.photos.reduce((sum, id) => {
    const duration = ctx.sharedDurationMs?.(id) ?? null
    return sum + (duration === null ? interval : Math.max(interval, Math.ceil(duration / 1000) + 1))
  }, 0)
  const seconds = Math.max((minutes ?? 0) * 60, turns)
  const wakes = command.wake && state.screen === 'off'
  const previous = state.shared
  return {
    ...state,
    view: 'photo',
    screen: wakes ? 'on' : state.screen,
    shared: {
      photos: [...command.photos],
      index: 0,
      until: minutes === null ? null : new Date(ctx.now.getTime() + seconds * 1000).toISOString(),
      restore_view: previous ? previous.restore_view : state.view === 'photo' ? null : state.view,
      // A share that replaces one which woke the screen inherits the job of turning it off again.
      restore_screen: wakes || (previous?.restore_screen === true && state.screen === 'on'),
    },
  }
}

/**
 * Ends a share as if its time were up: the view goes back if the share moved it
 * and the wall is still on the photo frame, and the screen goes off again if the
 * share turned it on and it is still on. A view or screen someone changed
 * meanwhile stays as they left it.
 */
function closeShared(state: DisplayState): DisplayState {
  const shared = state.shared
  if (shared === null) return state
  return {
    ...state,
    shared: null,
    view: shared.restore_view !== null && state.view === 'photo' ? shared.restore_view : state.view,
    screen: shared.restore_screen && state.screen === 'on' ? 'off' : state.screen,
  }
}

/** `shared_forget`: takes a deleted photo out of the share. The share ends (with its restore) when none are left; otherwise the index follows the photos that moved. */
function forgetShared(state: DisplayState, photo: string): DisplayState {
  const shared = state.shared
  if (shared === null || !shared.photos.includes(photo)) return state
  const photos = shared.photos.filter(id => id !== photo)
  if (photos.length === 0) return closeShared(state)
  const earlier = shared.photos.slice(0, shared.index).filter(id => id === photo).length
  return { ...state, shared: { ...shared, photos, index: Math.min(shared.index - earlier, photos.length - 1) } }
}

/** The commands that are someone changing the wall: a share they find in the way ends with no restore, and their choice stands. */
const CHANGES_THE_WALL: readonly ControlCommand['type'][] = ['set_view', 'next_view', 'toggle_photo', 'set_layout', 'photo_next']

/**
 * Drops the share, with no restore, when someone changes the wall (a change
 * command, even to the view that is up) or when the view is no longer the photo
 * frame whatever moved it (the brightness policy's night view). Done for every
 * command, like `rememberView`. A command that
 * puts a share up is never undone by its own step.
 */
function releaseShared(after: DisplayState, command: ControlCommand): DisplayState {
  if (after.shared === null || command.type === 'show_shared') return after
  return CHANGES_THE_WALL.includes(command.type) || after.view !== 'photo' ? { ...after, shared: null } : after
}

/**
 * Forgets a `layout` that is not in the library any more, and puts the month view
 * in place of a custom view that has no layout to show. A schedule that was paused
 * for the night while the layout was up goes on, as nothing else would end the pause.
 */
function dropDeadLayout(state: DisplayState, ctx: ControlContext): DisplayState {
  if (layoutOf(state, ctx) !== undefined) return state
  if (state.view !== 'custom' && state.layout === null) return state
  if (state.view !== 'custom') return { ...state, layout: null }
  const schedule = state.schedule?.paused_by === 'night' ? { ...state.schedule, paused_until: null, paused_by: null } : state.schedule
  return { ...state, view: 'month', layout: null, schedule }
}

/** When the pinned month goes back to following the current one, or null if nothing is pinned. */
function monthReturnsAt(state: DisplayState, ctx: ControlContext): Date | null {
  if (state.month === null || state.month_set_at === null) return null
  return new Date(Date.parse(state.month_set_at) + ctx.monthReturnMinutes * MINUTE_MS)
}

/** When the pinned week goes back to following the current one, or null if nothing is pinned. One setting times both: how long a browsed month or week stays. */
function weekReturnsAt(state: DisplayState, ctx: ControlContext): Date | null {
  if (state.week === null || state.week_set_at === null) return null
  return new Date(Date.parse(state.week_set_at) + ctx.monthReturnMinutes * MINUTE_MS)
}

/** When the pinned day goes back to today, or null if nothing is pinned. The same setting as the month and the week. */
function daysReturnsAt(state: DisplayState, ctx: ControlContext): Date | null {
  if (state.days === null || state.days_set_at === null) return null
  return new Date(Date.parse(state.days_set_at) + ctx.monthReturnMinutes * MINUTE_MS)
}

/**
 * Applies the rules that depend on time and on the view:
 * - a layout that is no longer in the library is forgotten, and a custom view
 *   showing it (or no layout at all) becomes the month view, so a deleted layout
 *   never leaves the wall blank, however the view came to be custom again;
 * - a pinned month goes when the view does not show a month (`month`, or a custom
 *   layout with a month in it), after `month_return_minutes`,
 *   when it has become the current month (the calendar rolled over) and when it
 *   has fallen out of the 12-month range;
 * - a pinned week goes when the view does not show a week, after
 *   `month_return_minutes` (one setting for months and weeks), when it has
 *   become the current week and when it is more than 52 weeks out; if the
 *   display's week start changed, it is moved to the first day of its week;
 * - a pinned day goes when the view has no day grid and no agenda, after `month_return_minutes`,
 *   when it has become today and when it is more than a year out;
 * - an overlay goes at its `until`;
 * - a special day preview goes at its `until`;
 * - the remote's "run this schedule until" goes at its `until`, and the display goes back to its own schedule;
 * - a camera goes at its `until`, turning the screen off again if it turned it on;
 * - a share goes at its `until`, putting the view back and turning the screen off again if it turned it on.
 *
 * Returns the same object when nothing changed, so a caller can skip a write.
 */
export function expireState(state: DisplayState, ctx: ControlContext): DisplayState {
  let next = dropDeadLayout(state, ctx)
  const layout = layoutOf(next, ctx)

  if (state.month === null) {
    if (state.month_set_at !== null) next = { ...next, month_set_at: null }
  } else {
    const returnsAt = monthReturnsAt(state, ctx)
    const current = currentMonth(ctx.now, ctx.timeZone)
    const stale = !viewShowsMonth(next.view, layout)
      // Without a time to count from, nothing would ever send it back.
      || returnsAt === null
      || ctx.now.getTime() >= returnsAt.getTime()
      || state.month === current
      || Math.abs(monthDiff(current, state.month)) > MONTH_RANGE
    if (stale) next = { ...next, month: null, month_set_at: null }
  }

  if (state.week === null) {
    if (state.week_set_at !== null) next = { ...next, week_set_at: null }
  } else {
    const returnsAt = weekReturnsAt(state, ctx)
    const current = currentWeek(ctx.now, ctx.timeZone, ctx.weekStart)
    // The week start is a setting that can change: keep the pin on a first day.
    const week = firstDayOfWeek(state.week, ctx.weekStart)
    const stale = !viewShowsWeek(next.view, layout)
      || returnsAt === null
      || ctx.now.getTime() >= returnsAt.getTime()
      || week === current
      || Math.abs(weekDiff(current, week)) > WEEK_RANGE
    if (stale) next = { ...next, week: null, week_set_at: null }
    else if (week !== state.week) next = { ...next, week }
  }

  if (state.days === null) {
    if (state.days_set_at !== null) next = { ...next, days_set_at: null }
  } else {
    const returnsAt = daysReturnsAt(state, ctx)
    const today = todayIn(ctx.now, ctx.timeZone)
    const stale = !viewShowsDays(next.view, layout)
      || returnsAt === null
      || ctx.now.getTime() >= returnsAt.getTime()
      || state.days === today
      || Math.abs(dayDiff(today, state.days)) > DAYS_RANGE
    if (stale) next = { ...next, days: null, days_set_at: null }
  }

  if (state.overlay?.until != null && ctx.now.getTime() >= Date.parse(state.overlay.until)) {
    next = { ...next, overlay: null }
  }

  if (state.preview !== null && ctx.now.getTime() >= Date.parse(state.preview.until)) {
    next = { ...next, preview: null }
  }

  if (state.schedule_until !== null && ctx.now.getTime() >= Date.parse(state.schedule_until.until)) {
    next = { ...next, schedule_until: null }
  }

  if (state.camera !== null && ctx.now.getTime() >= Date.parse(state.camera.until)) {
    next = closeCamera(next)
  }

  if (state.shared?.until != null && ctx.now.getTime() >= Date.parse(state.shared.until)) {
    next = closeShared(next)
  }

  return next
}

/**
 * When `expireState` will next change something, or null if it won't without
 * a command. The midnight rollover is left out: a pinned month or week goes back
 * within `month_return_minutes` anyway, and every read runs `expireState`.
 */
export function nextExpiry(state: DisplayState, ctx: ControlContext): Date | null {
  const times: number[] = []
  const returnsAt = monthReturnsAt(state, ctx)
  if (returnsAt !== null) times.push(returnsAt.getTime())
  const weekReturns = weekReturnsAt(state, ctx)
  if (weekReturns !== null) times.push(weekReturns.getTime())
  const daysReturns = daysReturnsAt(state, ctx)
  if (daysReturns !== null) times.push(daysReturns.getTime())
  if (state.overlay?.until != null) times.push(Date.parse(state.overlay.until))
  if (state.preview !== null) times.push(Date.parse(state.preview.until))
  if (state.schedule_until !== null) times.push(Date.parse(state.schedule_until.until))
  if (state.camera !== null) times.push(Date.parse(state.camera.until))
  if (state.shared?.until != null) times.push(Date.parse(state.shared.until))
  return times.length === 0 ? null : new Date(Math.min(...times))
}
