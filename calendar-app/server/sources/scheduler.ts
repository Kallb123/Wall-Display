import type { CalendarConfig } from '../config/schema'
import { safeErrorMessage } from './errors'

// Polls each calendar on its own interval, so a slow or broken feed never holds
// up the others. It decides when to sync and what to do with how it went:
// start-up jitter, exponential backoff, one sync per calendar at a time, and
// telling the rest of the app when events changed. What a sync does is
// injected, so this file holds no network or database code and a test drives
// it with fake timers.

/** How one sync went. `changed` means events were inserted, updated or deleted. */
export interface SyncOutcome {
  /** `not-modified` when the source said nothing had changed since the last poll. */
  status: 'updated' | 'not-modified'
  changed: boolean
  /** A line for the log, such as "2 added, 1 changed, 0 removed (240 events)". */
  summary: string
  /** Things worth knowing that did not stop the sync. Never contain a URL. */
  warnings?: string[]
}

/** The result of a forced poll, for `POST /api/refresh`. */
export interface RefreshResult {
  calendarId: string
  status: 'updated' | 'not-modified' | 'error'
  /** The safe message (never a URL), when `status` is `error`. */
  error?: string
}

export interface SchedulerOptions {
  calendars: readonly CalendarConfig[]
  /** Whether a calendar's source can be synced yet. The others are left out, and logged once. */
  canSync: (calendar: CalendarConfig) => boolean
  /** Syncs one calendar. May throw: the scheduler backs off and tries again. */
  sync: (calendar: CalendarConfig) => Promise<SyncOutcome>
  /** Called after a sync that inserted, updated or deleted events. */
  onChange: (calendarIds: string[]) => void
  /** Called after every successful sync, whether or not anything changed, so "when did we last hear from the calendar" can be shown. */
  onSuccess?: (calendarId: string) => void
  /** For tests. Default: `Math.random`. */
  random?: () => number
  /** For tests. Default: the console. */
  log?: Pick<Console, 'info' | 'warn' | 'error'>
}

export interface SyncScheduler {
  /** Schedules the first poll of each calendar, a little apart. */
  start: () => void
  /** Polls every calendar now. Resolves when all of them have finished. */
  refreshAll: () => Promise<RefreshResult[]>
  /** Polls the calendars `match` picks now, such as those with a Home Assistant source after its address or token changed. Resolves when they have finished. */
  refreshWhere: (match: (calendar: CalendarConfig) => boolean) => Promise<RefreshResult[]>
  /**
   * Follows a change to the config's calendars (issue 207). A calendar whose
   * source and poll interval are as they were keeps its poller, and its backoff
   * with it, and syncs by the new `CalendarConfig` from its next poll on (the
   * sync reads its rules and detection settings). A calendar that is new, or
   * whose source or interval changed, gets a new poller that polls at once, once
   * any sync in flight for the old one has finished. A calendar that is gone is
   * dropped: a sync in flight for it is ignored when it finishes.
   */
  update: (calendars: readonly CalendarConfig[]) => void
  /** Cancels everything that is waiting and ignores whatever is still in flight. */
  stop: () => void
}

/** The first polls are spread over at most this long, so calendars don't all fetch at the same instant. */
export const MAX_JITTER_MS = 10_000
/** A failing calendar is tried again at least this often. */
export const MAX_BACKOFF_MS = 60 * 60 * 1000

interface Poller {
  calendar: CalendarConfig
  /** What the calendar reads from, as text, to tell when the source changed. Never logged: an address is a secret. */
  sourceKey: string
  intervalMs: number
  /** Failures in a row. Zero after a success. */
  failures: number
  /** Whether a success has been logged yet. The first one always is. */
  reported: boolean
  timer: ReturnType<typeof setTimeout> | undefined
  /** The sync in flight, if any. */
  running: Promise<RefreshResult> | undefined
  /** The sync in flight for the poller this one replaced: this one waits for it, so a calendar is never synced twice at once. */
  predecessor: Promise<unknown> | undefined
  /** Dropped by `update`: nothing it still has in flight is acted on. */
  retired: boolean
}

const sourceKeyOf = (calendar: CalendarConfig): string => JSON.stringify(calendar.source)

function newPoller(calendar: CalendarConfig): Poller {
  return {
    calendar,
    sourceKey: sourceKeyOf(calendar),
    intervalMs: calendar.source.poll_seconds * 1000,
    failures: 0,
    reported: false,
    timer: undefined,
    running: undefined,
    predecessor: undefined,
    retired: false,
  }
}

/** Whether the calendar still reads from the same source at the same interval, so its poller can go on. */
const pollsAlike = (poller: Poller, calendar: CalendarConfig): boolean =>
  sourceKeyOf(calendar) === poller.sourceKey && calendar.source.poll_seconds * 1000 === poller.intervalMs

/** How long to wait after `failures` failures in a row: the interval doubled for each, up to an hour. */
export function retryDelayMs(intervalMs: number, failures: number): number {
  return failures === 0 ? intervalMs : Math.max(intervalMs, Math.min(intervalMs * 2 ** failures, MAX_BACKOFF_MS))
}

export function createSyncScheduler(options: SchedulerOptions): SyncScheduler {
  const { sync, onChange, onSuccess, random = Math.random, log = console } = options
  let pollers: Poller[] = options.calendars.filter(options.canSync).map(newPoller)
  let started = false
  let stopped = false
  let refreshing: Promise<RefreshResult[]> | undefined

  function schedule(poller: Poller, delayMs: number): void {
    clearTimeout(poller.timer)
    if (stopped) return
    poller.timer = setTimeout(() => {
      poller.timer = undefined
      launch(poller)
    }, delayMs)
  }

  /** Syncs now, after the sync of the poller this one replaced, if it is still in flight. */
  function launch(poller: Poller): void {
    if (stopped || poller.retired) return
    const earlier = poller.predecessor
    if (earlier) {
      poller.predecessor = undefined
      void earlier.then(() => launch(poller))
      return
    }
    void run(poller)
  }

  /** Starts a sync for the calendar. Callers make sure none is in flight. */
  function run(poller: Poller): Promise<RefreshResult> {
    const running = poll(poller).finally(() => {
      if (poller.running === running) poller.running = undefined
    })
    poller.running = running
    return running
  }

  /** Notes a good sync, in the log if there is something to say. */
  function noteSuccess(poller: Poller, { changed, summary, warnings = [] }: SyncOutcome): void {
    const { id } = poller.calendar
    if (poller.failures > 0) log.info(`[sync] ${id}: working again after ${poller.failures} failed attempt(s)`)
    poller.failures = 0
    if (changed || !poller.reported) {
      log.info(`[sync] ${id}: ${summary}`)
      for (const warning of warnings) log.warn(`[sync] ${id}: ${warning}`)
    }
    poller.reported = true
  }

  /** Notes a failed sync. The stored events stay as they were. Only the safe message is logged: the URL is a secret. */
  function noteFailure(poller: Poller, message: string): void {
    poller.failures++
    const delay = retryDelayMs(poller.intervalMs, poller.failures)
    log.warn(`[sync] ${poller.calendar.id}: ${message}; the last good events are kept, trying again in ${Math.round(delay / 1000)} s (${poller.failures} in a row)`)
  }

  /** Tells the app about `what`. A failure of its own is only logged. */
  function tell(calendarId: string, what: string, callback: () => void): void {
    try {
      callback()
    } catch (error) {
      log.error(`[sync] ${calendarId}: telling the app about the ${what} failed: ${error instanceof Error ? error.message : String(error)}`)
    }
  }

  /** One sync, and the next one scheduled. Never rejects: a failing feed must not take the server down. */
  async function poll(poller: Poller): Promise<RefreshResult> {
    const { calendar } = poller
    // A forced poll takes the place of the one that was waiting.
    clearTimeout(poller.timer)
    poller.timer = undefined
    // After stop() the database may already be closed. Say nothing, do nothing. The same for a calendar that was removed or changed while it ran.
    const isOver = () => stopped || poller.retired

    let outcome: SyncOutcome
    try {
      outcome = await sync(calendar)
    } catch (error) {
      const message = safeErrorMessage(error)
      if (!isOver()) {
        noteFailure(poller, message)
        schedule(poller, retryDelayMs(poller.intervalMs, poller.failures))
      }
      return { calendarId: calendar.id, status: 'error', error: message }
    }

    if (!isOver()) {
      noteSuccess(poller, outcome)
      schedule(poller, poller.intervalMs)
      if (outcome.changed) tell(calendar.id, 'change', () => onChange([calendar.id]))
      tell(calendar.id, 'sync', () => onSuccess?.(calendar.id))
    }
    return { calendarId: calendar.id, status: outcome.status }
  }

  /** Drops a poller: nothing it still has in flight is acted on. */
  function retire(poller: Poller): void {
    poller.retired = true
    clearTimeout(poller.timer)
    poller.timer = undefined
  }

  /** Drops a poller for one that reads `calendar`, and waits for the old one's sync, if one is running. */
  function replace(poller: Poller, calendar: CalendarConfig): Poller {
    retire(poller)
    return { ...newPoller(calendar), predecessor: poller.running ?? poller.predecessor }
  }

  /** Polls now. If a sync is in flight, waits for it first, then syncs once more: never two at a time. */
  async function force(poller: Poller): Promise<RefreshResult> {
    const earlier = poller.running ?? poller.predecessor
    if (earlier) await earlier
    if (poller.retired) return { calendarId: poller.calendar.id, status: 'error', error: 'the calendar was changed or removed' }
    return stopped ? { calendarId: poller.calendar.id, status: 'error', error: 'the server is shutting down' } : run(poller)
  }

  return {
    start() {
      if (started || stopped) return
      started = true
      const skipped = options.calendars.filter(calendar => !options.canSync(calendar))
      if (skipped.length > 0) {
        log.info(`[sync] not syncing ${skipped.map(calendar => `${calendar.id} (${calendar.source.type})`).join(', ')} yet: that source type has no sync`)
      }
      for (const poller of pollers) {
        schedule(poller, random() * Math.min(MAX_JITTER_MS, poller.intervalMs))
      }
    },

    refreshAll() {
      // Callers that arrive while a refresh is running share it.
      refreshing ??= Promise.all(pollers.map(force)).finally(() => { refreshing = undefined })
      return refreshing
    },

    refreshWhere(match) {
      return Promise.all(pollers.filter(poller => match(poller.calendar)).map(force))
    },

    update(calendars) {
      if (stopped) return
      const wanted = new Map(calendars.filter(options.canSync).map(calendar => [calendar.id, calendar]))
      const kept: Poller[] = []
      const restarted: Poller[] = []
      const dropped: Poller[] = []
      for (const poller of pollers) {
        const next = wanted.get(poller.calendar.id)
        wanted.delete(poller.calendar.id)
        if (!next) {
          retire(poller)
          dropped.push(poller)
        } else if (pollsAlike(poller, next)) {
          poller.calendar = next
          kept.push(poller)
        } else {
          const replacement = replace(poller, next)
          kept.push(replacement)
          restarted.push(replacement)
        }
      }
      const added = [...wanted.values()].map(newPoller)
      pollers = [...kept, ...added]
      // Before start() the first polls are made by start(), with its jitter.
      if (started) for (const poller of [...restarted, ...added]) schedule(poller, 0)
      const changes = Object.entries({ added, restarted, dropped }).filter(([, list]) => list.length > 0)
      if (changes.length > 0) {
        log.info(`[sync] calendars changed: ${changes.map(([what, list]) => `${what} ${list.map(poller => poller.calendar.id).join(', ')}`).join('; ')}`)
      }
    },

    stop() {
      stopped = true
      for (const poller of pollers) {
        clearTimeout(poller.timer)
        poller.timer = undefined
      }
    },
  }
}
