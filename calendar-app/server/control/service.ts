import type { CameraSummary, DisplayState } from '../../shared/display'
import type { LayoutSummary } from '../../shared/layouts'
import type { DisplayConfig } from '../config/schema'
import type { Db } from '../db/client'
import type { EventBus } from '../events/bus'
import { expireState, initialDisplayState, nextExpiry, reduceCommand } from './commands'
import type { ControlCommand, ControlContext, InitialStateConfig } from './commands'
import { photoFeedChanged } from './photoFeed'
import { loadDisplayState, saveDisplayState } from './store'

// Holds each display's state: applies commands, stores the result, tells the
// rest of the app, and runs the timer that reverts a pinned month or week or clears
// an overlay. The rules themselves are in commands.ts. The month return timeout
// and the week start can be changed while it runs (`updateDisplay`, from the settings page): a month
// pinned for longer than the new limit reverts at once, and any other timer is
// re-armed for the new limit, with no restart. Everything the service
// touches comes in through the options, so a test uses fake timers and an
// in-memory database.

/** What the control needs to know of a display in the config. */
export type ControlDisplay = Pick<DisplayConfig, 'id' | 'month_return_minutes' | 'week_start'> & { resume_after_minutes?: number, initial_state?: InitialStateConfig | undefined }

export interface DisplayControlOptions {
  db: Db
  /** The displays in the config: the only ids that have state. `resume_after_minutes` is how long a view chosen by hand pauses the schedule (default 30). */
  displays: readonly ControlDisplay[]
  /** The display time zone, which decides what the current month is. A function is asked at every command, so a time zone saved on the settings page applies at once. */
  timeZone: string | (() => string)
  bus: EventBus
  /** The custom layouts at start, by name (PR 5.17). They change while it runs through `setLayouts`. Default: none. */
  layouts?: readonly LayoutSummary[]
  /** The cameras in the config: the only ids `set_camera` accepts. Default: none. */
  cameras?: readonly CameraSummary[]
  /** Whether a photo source is set up, asked when a command arrives because the photo service starts after this one. Default: yes. */
  photosConfigured?: () => boolean
  /** `photos.interval_seconds`, asked when a command arrives (a share is held for at least this long for each photo). Default: 60. */
  photoIntervalSeconds?: () => number
  /** `share.hold_minutes`, asked when a command arrives: how long a `show_shared` that names no time holds the wall. Default: 5. */
  shareHoldMinutes?: () => number
  /** Whether a shared photo is stored, asked for each id of a `show_shared`. Default: yes. The sharing store starts after this service, so it is looked up when the command arrives. */
  sharedPhotoExists?: (id: string) => boolean
  /** The length in ms of a shared video, asked for each id of a `show_shared` so its turn in the share is long enough; null for a still. Default: always null. */
  sharedDurationMs?: (id: string) => number | null
  /** Whether the library has a schedule with this id: what `set_schedule` may name. Default: none. */
  scheduleExists?: (scheduleId: string) => boolean
  /** Saves the display's choice of schedule (its `schedule` preference), for `set_schedule`. Default: nothing. */
  chooseSchedule?: (displayId: string, scheduleId: string | null) => void
  /** The anchor that moves the display's playlist on a step now, for `next_step`, or null when there is none to move. Default: always null. */
  nextStepAnchor?: (displayId: string) => { window_start: string, at: string } | null
  /** Forces a sync of every calendar. Called, not awaited, for `refresh`; a rejection is logged. */
  refresh: () => Promise<unknown>
  /** For tests. Default: the real time. */
  now?: () => Date
  /** For tests. Default: the console. */
  log?: Pick<Console, 'info' | 'warn' | 'error'>
}

export interface DisplayControl {
  hasDisplay: (displayId: string) => boolean
  /** The current state. Throws `UnknownDisplayError` for an id that isn't in the config. */
  getState: (displayId: string) => DisplayState
  /** Whether the library has a schedule with this id, which `set_schedule` may name. */
  hasSchedule: (scheduleId: string) => boolean
  /** Applies `command`, stores the new state, broadcasts it, and returns it. Throws `UnknownDisplayError`, `UnknownScheduleError` for a `set_schedule` that names a schedule that isn't in the library (a `set_schedule` without `until` is saved through `chooseSchedule` and clears `schedule_until`, one with `until` (future, at most 30 days ahead, else `InvalidScheduleUntilError`) sets `schedule_until` and leaves the preference; a `next_step` is applied as the anchor `nextStepAnchor` gives), `UnknownLayoutError` for a `set_layout` that names a layout that isn't in the library, and `UnknownCameraError` for a `set_camera` that names a camera that isn't in the config, and `UnknownSharedPhotoError` for a `show_shared` that names a photo that isn't stored. A `show_shared` also emits `photo.next` and `wall.show`. A `set_presence_camera` changes no state: it is announced on the bus as `presence_camera.set`, as `photo_next` is as `photo.next`, and a `show_wall` the same as `wall.show` (also for a `set_camera` that puts a camera up). */
  applyCommand: (displayId: string, command: ControlCommand) => DisplayState
  /** Moves the display's share on to its next photo, the photo rotation's tick (`shared_advance`). Does nothing when the display has no share, and logs rather than throws. */
  advanceShared: (displayId: string) => void
  /** The display's current `week_start`, as the settings page last set it. Throws `UnknownDisplayError`. */
  weekStartOf: (displayId: string) => 'monday' | 'sunday'
  /**
   * Changes the display's month return timeout and week start, which takes effect at once: the state is settled (a month or week pinned longer ago than the new limit reverts now, a pinned week moves to the first day of its week, and the change is stored and broadcast like any other) and the timer is re-armed for the new limit. Throws `UnknownDisplayError`.
   */
  updateDisplay: (displayId: string, update: { month_return_minutes: number, week_start: 'monday' | 'sunday', resume_after_minutes?: number }) => void
  /**
   * Follows the displays in the config, which takes effect at once (a display added, removed or edited on the settings page). A new id is loaded and settled with its `initial_state` and gets its timer. A removed one loses its timer and everything held for it, so `hasDisplay` is false and `getState` throws `UnknownDisplayError` (its stored state is the settings page's to delete). The rest take the new month return, week start, resume minutes and initial state, and are settled and re-armed as `updateDisplay` does. Returns the ids that were added.
   */
  setDisplays: (displays: readonly ControlDisplay[]) => string[]
  /**
   * Replaces the custom layouts (by name), which takes effect at once: every display is settled, so one showing a layout that was deleted falls back to the month view, and the change is stored and broadcast like any other.
   */
  setLayouts: (layouts: readonly LayoutSummary[]) => void
  /** Replaces the cameras `set_camera` accepts (the config's, saved on the settings page). A camera on the wall that is gone stays until its time is up or it is taken down. */
  setCameras: (cameras: readonly CameraSummary[]) => void
  /** Cancels every timer. Later commands still work, but nothing reverts on its own. */
  stop: () => void
}

export class UnknownDisplayError extends Error {
  constructor(readonly displayId: string) {
    super(`Unknown display "${displayId}"`)
    this.name = 'UnknownDisplayError'
  }
}

export class UnknownScheduleError extends Error {
  constructor(readonly scheduleId: string) {
    super(`Unknown schedule "${scheduleId}"`)
    this.name = 'UnknownScheduleError'
  }
}

/** A `set_schedule` whose `until` is not in the future, or is more than 30 days ahead. */
export class InvalidScheduleUntilError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'InvalidScheduleUntilError'
  }
}

/** The furthest ahead a `set_schedule`'s `until` may be (docs/schedules-plan.md §2.4). */
export const MAX_SCHEDULE_UNTIL_DAYS = 30
const MAX_SCHEDULE_UNTIL_MS = MAX_SCHEDULE_UNTIL_DAYS * 24 * 60 * 60 * 1000

export class UnknownLayoutError extends Error {
  constructor(readonly layoutId: string) {
    super(`Unknown layout "${layoutId}"`)
    this.name = 'UnknownLayoutError'
  }
}

export class UnknownCameraError extends Error {
  constructor(readonly cameraId: string) {
    super(`Unknown camera "${cameraId}"`)
    this.name = 'UnknownCameraError'
  }
}

export class UnknownSharedPhotoError extends Error {
  constructor(readonly photoId: string) {
    super(`Unknown shared photo "${photoId}"`)
    this.name = 'UnknownSharedPhotoError'
  }
}

/** Throws unless `until` is in the future and near enough. Both are in ms. */
function assertUntil(until: number, now: number): void {
  if (until <= now) throw new InvalidScheduleUntilError('until must be in the future')
  if (until > now + MAX_SCHEDULE_UNTIL_MS) throw new InvalidScheduleUntilError(`until must be at most ${MAX_SCHEDULE_UNTIL_DAYS} days ahead`)
}

/** The longest one timer waits. A timer can't be longer than about 24.8 days, and re-arming daily costs nothing. */
export const MAX_TIMER_MS = 24 * 60 * 60 * 1000

export function createDisplayControl(options: DisplayControlOptions): DisplayControl {
  const { db, timeZone, bus, photosConfigured = () => true, photoIntervalSeconds = () => 60, shareHoldMinutes = () => 5, sharedPhotoExists = () => true, sharedDurationMs = () => null, scheduleExists = () => false, chooseSchedule = () => {}, nextStepAnchor = () => null, refresh, now = () => new Date(), log = console } = options
  const monthReturnMinutes = new Map<string, number>()
  const weekStarts = new Map<string, 'monday' | 'sunday'>()
  const resumeAfterMinutes = new Map<string, number>()
  const initialStates = new Map<string, InitialStateConfig | undefined>()
  /** Remembers a display's settings, for a new one or one that changed. */
  function remember(display: ControlDisplay): void {
    monthReturnMinutes.set(display.id, display.month_return_minutes)
    weekStarts.set(display.id, display.week_start)
    resumeAfterMinutes.set(display.id, display.resume_after_minutes ?? 30)
    initialStates.set(display.id, display.initial_state)
  }
  for (const display of options.displays) remember(display)
  let layouts: readonly LayoutSummary[] = options.layouts ?? []
  let cameras: readonly CameraSummary[] = options.cameras ?? []
  const zone = typeof timeZone === 'function' ? timeZone : () => timeZone
  const states = new Map<string, DisplayState>()
  const timers = new Map<string, ReturnType<typeof setTimeout>>()
  let stopped = false

  function contextFor(displayId: string): ControlContext {
    return { now: now(), timeZone: zone(), monthReturnMinutes: monthReturnMinutes.get(displayId)!, weekStart: weekStarts.get(displayId)!, resumeAfterMinutes: resumeAfterMinutes.get(displayId)!, photosConfigured: photosConfigured(), layouts, cameras, photoIntervalSeconds: photoIntervalSeconds(), shareHoldMinutes: shareHoldMinutes(), sharedDurationMs }
  }

  function assertKnown(displayId: string): void {
    if (!monthReturnMinutes.has(displayId)) throw new UnknownDisplayError(displayId)
  }

  /** Stores, remembers and announces `next`, unless it is what the display already has. */
  function commit(displayId: string, next: DisplayState): void {
    const before = states.get(displayId)
    if (before && isEqual(before, next)) return

    saveDisplayState(db, displayId, next)
    states.set(displayId, next)
    bus.emit('state.updated', { displayId, state: next })
    // The wall stays on a photo view but now wants other photos (a schedule window with a feed began or ended): move on now, not when the interval ends. The rotation restarts its timer on this.
    if (before && photoFeedChanged(before, layouts, next, layouts)) bus.emit('photo.next', { displayId })
    schedule(displayId)
  }

  /** The display's state with anything that has run out dropped, loading it from the database on first use. */
  function settle(displayId: string): DisplayState {
    let state = states.get(displayId)
    if (!state) {
      state = loadDisplayState(db, displayId, log) ?? initialDisplayState(initialStates.get(displayId))
      states.set(displayId, state)
    }
    const expired = expireState(state, contextFor(displayId))
    if (expired !== state) commit(displayId, expired)
    return states.get(displayId)!
  }

  /** (Re)starts the display's timer for the next time something runs out. */
  function schedule(displayId: string): void {
    clearTimeout(timers.get(displayId))
    timers.delete(displayId)
    if (stopped) return

    const ctx = contextFor(displayId)
    const at = nextExpiry(states.get(displayId)!, ctx)
    if (at === null) return
    const delay = Math.min(Math.max(at.getTime() - ctx.now.getTime(), 0), MAX_TIMER_MS)
    timers.set(displayId, setTimeout(() => {
      timers.delete(displayId)
      if (stopped) return
      try {
        settle(displayId)
      } catch (error) {
        log.error(`[control] ${displayId}: could not update the state: ${error instanceof Error ? error.message : String(error)}`)
      }
      // Whether it changed or the wait was cut short, there may be a next time.
      schedule(displayId)
    }, delay))
  }

  /** Loads a display's state and arms its timer. */
  function start(displayId: string): void {
    try {
      settle(displayId)
    } catch (error) {
      log.error(`[control] ${displayId}: could not store the state: ${error instanceof Error ? error.message : String(error)}`)
    }
    schedule(displayId)
  }

  /** Throws if `command` names something that isn't there, or a time that is out of range. */
  function assertAllowed(command: ControlCommand): void {
    switch (command.type) {
      case 'set_schedule':
        if (command.schedule !== null && !scheduleExists(command.schedule)) throw new UnknownScheduleError(command.schedule)
        if (command.until !== undefined) assertUntil(Date.parse(command.until), now().getTime())
        break
      case 'set_layout':
        if (!layouts.some(layout => layout.id === command.layout)) throw new UnknownLayoutError(command.layout)
        break
      case 'set_camera':
        if (command.camera !== null && !cameras.some(camera => camera.id === command.camera)) throw new UnknownCameraError(command.camera)
        break
      case 'show_shared': {
        const missing = command.photos.find(photo => !sharedPhotoExists(photo))
        if (missing !== undefined) throw new UnknownSharedPhotoError(missing)
      }
    }
  }

  /** What `next_step` does to the display's playlist, or null when there is no step to move on to. */
  function nextStep(displayId: string): ControlCommand | null {
    const anchor = nextStepAnchor(displayId)
    return anchor && { type: 'schedule_anchor', anchor }
  }

  /** Tells the rest of the app what a command asks of it, beyond the change to the state. */
  function announce(displayId: string, command: ControlCommand, before: DisplayState, after: DisplayState): void {
    switch (command.type) {
      case 'photo_next':
        bus.emit('photo.next', { displayId })
        break
      case 'reload':
        bus.emit('display.reload', { displayId })
        break
      // The presence camera's switch and the Pi's screen belong to the Pi agent: the state is unchanged, and the MQTT bridge sends them on (the agent hands the screen to the kiosk's control).
      case 'set_presence_camera':
        bus.emit('presence_camera.set', { displayId, on: command.on })
        break
      case 'set_kiosk':
        bus.emit('kiosk.set', { displayId, mode: command.mode })
        break
      // The monitor's input is the Pi agent's to switch as well.
      // Nothing is sent for the screen coming on: on the CEC route the agent takes the input itself after every `on` (its `screen.cec.take_input`), so the app has nothing to add. A display with a `monitor` block has the Home Assistant route (PR C.1a) instead: the monitor plugin turns it on and off, and switches it to the wall, on `state.updated` and `wall.show`.
      case 'show_wall':
        bus.emit('wall.show', { displayId })
        break
      // A camera going up asks for the input too, so it shows even when the monitor was on one of its own apps.
      case 'set_camera':
        if (command.camera !== null) bus.emit('wall.show', { displayId })
        break
      // A share starting: a wall already on the photo frame moves on now, and the rotation restarts its timer so the first shared photo gets a whole interval.
      case 'show_shared':
        bus.emit('wall.show', { displayId })
        bus.emit('photo.next', { displayId })
        break
      // A share that lost the photo on show (it was deleted) moves on in the same way.
      case 'shared_forget':
        if (sharedPhotoChanged(before, after)) bus.emit('photo.next', { displayId })
        break
      case 'refresh':
        refresh().catch((error: unknown) => {
          log.error(`[control] ${displayId}: refreshing the calendars failed: ${error instanceof Error ? error.message : String(error)}`)
        })
    }
  }

  // Load every display now, so a month pinned before a restart still reverts on time.
  for (const id of monthReturnMinutes.keys()) start(id)

  return {
    hasDisplay: displayId => monthReturnMinutes.has(displayId),
    weekStartOf(displayId) {
      assertKnown(displayId)
      return weekStarts.get(displayId)!
    },
    hasSchedule: scheduleId => scheduleExists(scheduleId),
    getState(displayId) {
      assertKnown(displayId)
      return settle(displayId)
    },
    applyCommand(displayId, command) {
      assertKnown(displayId)
      assertAllowed(command)
      // The choice is a preference, not state: the runner ticks when the settings say it changed.
      // With `until` the preference stays as it is, and the state holds the schedule to run until then; without it, any earlier "until" ends.
      if (command.type === 'set_schedule' && command.until === undefined) chooseSchedule(displayId, command.schedule)
      const applied = command.type === 'next_step' ? nextStep(displayId) : command
      const before = settle(displayId)
      if (applied === null) return before
      commit(displayId, reduceCommand(before, applied, contextFor(displayId)))
      announce(displayId, command, before, states.get(displayId)!)
      return states.get(displayId)!
    },
    advanceShared(displayId) {
      try {
        assertKnown(displayId)
        if (settle(displayId).shared === null) return
        commit(displayId, reduceCommand(states.get(displayId)!, { type: 'shared_advance' }, contextFor(displayId)))
      } catch (error) {
        log.error(`[control] ${displayId}: could not move the shared photos on: ${error instanceof Error ? error.message : String(error)}`)
      }
    },
    updateDisplay(displayId, update) {
      assertKnown(displayId)
      monthReturnMinutes.set(displayId, update.month_return_minutes)
      weekStarts.set(displayId, update.week_start)
      if (update.resume_after_minutes !== undefined) resumeAfterMinutes.set(displayId, update.resume_after_minutes)
      settle(displayId)
      // A commit has re-armed it already; otherwise the timer still counts for the old limit.
      schedule(displayId)
    },
    setDisplays(next) {
      const wanted = new Set(next.map(display => display.id))
      for (const id of [...monthReturnMinutes.keys()]) {
        if (wanted.has(id)) continue
        clearTimeout(timers.get(id))
        timers.delete(id)
        for (const map of [monthReturnMinutes, weekStarts, resumeAfterMinutes, initialStates, states]) map.delete(id)
      }
      const added: string[] = []
      for (const display of next) {
        const isNew = !monthReturnMinutes.has(display.id)
        remember(display)
        if (isNew) {
          added.push(display.id)
          start(display.id)
          continue
        }
        try {
          settle(display.id)
        } catch (error) {
          log.error(`[control] ${display.id}: could not apply the changed display: ${error instanceof Error ? error.message : String(error)}`)
        }
        schedule(display.id)
      }
      return added
    },
    setCameras(next) {
      cameras = next
    },
    setLayouts(next) {
      const previous = layouts
      layouts = next
      const ids = [...monthReturnMinutes.keys()]
      // A layout on the wall that was edited to another photo feed: its photo is of the old feed, so move on.
      for (const id of ids) {
        const state = states.get(id)
        if (state && photoFeedChanged(state, previous, state, next)) bus.emit('photo.next', { displayId: id })
      }
      for (const id of ids) {
        try {
          settle(id)
        } catch (error) {
          log.error(`[control] ${id}: could not apply the changed layouts: ${error instanceof Error ? error.message : String(error)}`)
        }
      }
    },
    stop() {
      stopped = true
      for (const timer of timers.values()) clearTimeout(timer)
      timers.clear()
    },
  }
}

/** Whether the display's share continues but shows a different photo than before. */
function sharedPhotoChanged(before: DisplayState, after: DisplayState): boolean {
  return after.shared !== null && before.shared?.photos[before.shared.index] !== after.shared.photos[after.shared.index]
}

function isEqual(a: DisplayState, b: DisplayState): boolean {
  return JSON.stringify(a) === JSON.stringify(b)
}
