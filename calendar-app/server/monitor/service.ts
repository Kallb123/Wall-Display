import type { MonitorConfig } from '../config/schema'
import { safeErrorMessage } from '../sources/errors'
import { MAX_JITTER_MS, retryDelayMs } from '../sources/scheduler'
import { readMonitor } from './parse'
import type { MonitorReading } from './parse'

// Drives a display's monitor through its Home Assistant media_player: switches
// it to the wall, and with `power` turns it on and off with the wall's screen.
// It reads the entity in two ways: by polling the ones whose input is tracked
// (the same shape as the timers service: a first poll soon after start,
// backing off while Home Assistant fails, one fetch at a time, the last good
// answer kept) and from states pushed in by the WebSocket (see the plugin),
// which are applied at once. What a read or a call does is injected, so this
// file holds no network code and a test drives it with fake timers.
//
// Some Samsung sets toggle power with a single key, so a call that would
// toggle is only made after reading the state, and never when the state is
// unknown (the entity is unavailable): turn_on only goes to a monitor that is
// off, and turn_off only to one that is on.
//
// The operations on one display run one at a time, so a turn on that is still
// waiting for the monitor does not get a turn off in the middle of it. One that
// arrives while another is waiting replaces it: the latest screen state wins.

export interface MonitorServiceOptions {
  /** The displays that have a monitor, with what their block says. */
  displays: readonly ({ id: string } & Pick<MonitorConfig, 'entity_id' | 'wall_source' | 'power' | 'track_input'>)[]
  /** Fetches the entity's state object, unread (see parse.ts). May throw: a poll backs off and tries again, an operation gives up. */
  load: (entityId: string) => Promise<unknown>
  /** Calls a media_player service on the entity, such as `select_source` with `{ source }`. May throw. */
  call: (service: 'select_source' | 'turn_on' | 'turn_off', entityId: string, data?: Record<string, unknown>) => Promise<void>
  /** Called with what the monitor shows when it changed, and the first time anything has been read, for a display that tracks its input. The app's name is only set with `other`. */
  onInput: (displayId: string, input: 'wall' | 'other' | null, app: string | null) => void
  /** The time between polls of each entity, in milliseconds. Default 30 000. */
  intervalMs?: number
  /** How long to wait for a monitor that was turned on to say so, in milliseconds. Default 20 000. */
  powerWaitMs?: number
  /** How often to read the monitor while waiting for it, in milliseconds. Default 1 000. */
  powerPollMs?: number
  /** For tests. Default: `Date.now`. */
  now?: () => number
  /** For tests. Default: `Math.random`. */
  random?: () => number
  /** For tests. Default: the console. */
  log?: Pick<Console, 'info' | 'warn' | 'error'>
}

/** How one display's monitor is doing. Neither the URL nor the token is in it. */
export interface MonitorStatus {
  display_id: string
  entity_id: string
  power: 'on' | 'off' | null
  input: 'wall' | 'other' | null
  app: string | null
  last_success_at: string | null
  last_error: string | null
}

export interface MonitorService {
  /** Whether the display has a monitor. */
  has: (displayId: string) => boolean
  /** Schedules the first poll of each entity whose input is tracked, a little apart. */
  start: () => void
  /** Cancels everything that is waiting and ignores whatever is still in flight. */
  stop: () => void
  /** A state from the WebSocket, applied at once: the entity's state object, or null for an entity that was removed. Entities that are not ours are ignored. */
  push: (entityId: string, state: unknown) => void
  status: () => MonitorStatus[]
  /** Switches the monitor to the wall, if it is on. Never rejects. */
  showWall: (displayId: string) => Promise<void>
  /** Follows the wall's screen: on takes the monitor to the wall (turning it on first with `power`), off turns it off with `power`. Never rejects. */
  setScreen: (displayId: string, on: boolean) => Promise<void>
  /** Reads every entity now. Never rejects. */
  refresh: () => Promise<void>
}

interface Operation {
  kind: 'wall' | 'screen'
  run: () => Promise<void>
  /** Everyone waiting for this one, including the operations it replaced. */
  done: (() => void)[]
}

interface Tracked {
  displayId: string
  entityId: string
  wallSource: string
  power: boolean
  trackInput: boolean
  /** What the entity says now (the last good answer). */
  reading: MonitorReading
  /** What was last sent to `onInput`, as a string to compare. Undefined until the first. */
  reported: string | undefined
  lastSuccessAt: string | null
  lastError: string | null
  /** Goes up with each pushed state, so a poll that started before one doesn't undo it. */
  version: number
  failures: number
  /** The failure last logged, so the same one is not logged at every poll. */
  loggedError: string | null
  timer: ReturnType<typeof setTimeout> | undefined
  polling: Promise<void> | undefined
  /** Whether an operation is running, and the ones waiting. */
  busy: boolean
  queue: Operation[]
  /** Called by a read, to wake an operation that is waiting for the monitor. */
  wake: (() => void) | undefined
}

export function createMonitorService(options: MonitorServiceOptions): MonitorService {
  const { load, call, onInput, intervalMs = 30_000, powerWaitMs = 20_000, powerPollMs = 1_000, now = Date.now, random = Math.random, log = console } = options
  let started = false
  let stopped = false

  const tracked: Tracked[] = options.displays.map(display => ({
    displayId: display.id,
    entityId: display.entity_id,
    wallSource: display.wall_source,
    power: display.power,
    trackInput: display.track_input,
    reading: { power: null, input: null, app: null },
    reported: undefined,
    lastSuccessAt: null,
    lastError: null,
    version: 0,
    failures: 0,
    loggedError: null,
    timer: undefined,
    polling: undefined,
    busy: false,
    queue: [],
    wake: undefined,
  }))
  const byDisplay = new Map(tracked.map(entry => [entry.displayId, entry]))

  /** Takes what the entity says now, and tells the app if the input changed. */
  function apply(entry: Tracked, raw: unknown): void {
    entry.reading = readMonitor(raw, entry.wallSource)
    entry.lastSuccessAt = new Date(now()).toISOString()
    entry.lastError = null
    if (entry.trackInput) {
      const { input, app } = entry.reading
      const key = JSON.stringify([input, app])
      if (key !== entry.reported) {
        entry.reported = key
        try {
          onInput(entry.displayId, input, app)
        } catch (error) {
          log.error(`[monitor] ${entry.displayId}: telling the app about the input failed: ${error instanceof Error ? error.message : String(error)}`)
        }
      }
    }
    entry.wake?.()
  }

  /** Reads the entity now for an operation. Throws, with the failure noted, if it can't be read. */
  async function read(entry: Tracked): Promise<MonitorReading> {
    const version = entry.version
    try {
      const raw = await load(entry.entityId)
      // A state pushed while this was in flight is newer than the answer.
      if (!stopped && entry.version === version) apply(entry, raw)
    } catch (error) {
      entry.lastError = safeErrorMessage(error)
      throw error
    }
    return entry.reading
  }

  /** Reads once more after a call, so `monitor_input` follows. A failure here is not worth a line: the next poll will say. */
  async function reread(entry: Tracked): Promise<void> {
    try {
      await read(entry)
    } catch {
      // The call itself went through.
    }
  }

  /** Waits for the monitor to say it is on: a push, or a read every `powerPollMs`, up to `powerWaitMs`. A read that fails is tried again. */
  async function waitForOn(entry: Tracked): Promise<boolean> {
    const deadline = now() + powerWaitMs
    while (!stopped) {
      await new Promise<void>((resolve) => {
        const timeout = setTimeout(done, Math.max(0, Math.min(powerPollMs, deadline - now())))
        function done(): void {
          clearTimeout(timeout)
          entry.wake = undefined
          resolve()
        }
        entry.wake = done
      })
      if (stopped) return false
      if (entry.reading.power !== 'on') await reread(entry)
      if (entry.reading.power === 'on') return true
      if (now() >= deadline) return false
    }
    return false
  }

  async function invoke(entry: Tracked, service: 'select_source' | 'turn_on' | 'turn_off', data?: Record<string, unknown>): Promise<boolean> {
    try {
      await call(service, entry.entityId, data)
      return true
    } catch (error) {
      log.warn(`[monitor] ${entry.displayId}: ${entry.entityId}: ${service} failed: ${safeErrorMessage(error)}`)
      return false
    }
  }

  async function selectWall(entry: Tracked): Promise<void> {
    if (await invoke(entry, 'select_source', { source: entry.wallSource })) await reread(entry)
  }

  /** Reads the state for an operation. Null, with a warning, if it can't be read. */
  async function readForOperation(entry: Tracked): Promise<MonitorReading | null> {
    try {
      return await read(entry)
    } catch (error) {
      if (!stopped) log.warn(`[monitor] ${entry.displayId}: ${entry.entityId}: could not read the monitor: ${safeErrorMessage(error)}`)
      return null
    }
  }

  async function doShowWall(entry: Tracked): Promise<void> {
    const reading = await readForOperation(entry)
    if (!reading || stopped) return
    if (reading.power !== 'on') {
      log.info(`[monitor] ${entry.displayId}: not switching to the wall, the monitor is ${reading.power === 'off' ? 'off' : 'not answering'} (the next time the screen comes on, it takes the input)`)
      return
    }
    await selectWall(entry)
  }

  async function doScreenOn(entry: Tracked): Promise<void> {
    if (!entry.power) return doShowWall(entry)
    const reading = await readForOperation(entry)
    if (!reading || stopped) return
    if (reading.power === null) {
      log.warn(`[monitor] ${entry.displayId}: ${entry.entityId} is unavailable, so the monitor was not turned on (power is never switched when its state is not known)`)
      return
    }
    if (reading.power === 'off') {
      if (!await invoke(entry, 'turn_on')) return
      if (!await waitForOn(entry)) {
        if (!stopped) log.warn(`[monitor] ${entry.displayId}: ${entry.entityId} did not turn on within ${Math.round(powerWaitMs / 1000)} s, so it was not switched to the wall`)
        return
      }
    }
    await selectWall(entry)
  }

  async function doScreenOff(entry: Tracked): Promise<void> {
    if (!entry.power) return
    const reading = await readForOperation(entry)
    if (!reading || stopped) return
    if (reading.power === null) {
      log.warn(`[monitor] ${entry.displayId}: ${entry.entityId} is unavailable, so the monitor was not turned off (power is never switched when its state is not known)`)
      return
    }
    if (reading.power === 'on' && await invoke(entry, 'turn_off')) await reread(entry)
  }

  /** Runs the queue one operation at a time. Operations never throw. */
  async function drain(entry: Tracked): Promise<void> {
    if (entry.busy) return
    entry.busy = true
    try {
      for (let next = entry.queue.shift(); next; next = entry.queue.shift()) {
        try {
          if (!stopped) await next.run()
        } catch (error) {
          log.error(`[monitor] ${entry.displayId}: ${error instanceof Error ? error.message : String(error)}`)
        }
        for (const done of next.done) done()
      }
    } finally {
      entry.busy = false
    }
  }

  /** Queues an operation. One of the same kind that is still waiting is replaced, and its waiters are released with the new one. */
  function enqueue(entry: Tracked, kind: Operation['kind'], run: () => Promise<void>): Promise<void> {
    if (stopped) return Promise.resolve()
    return new Promise<void>((resolve) => {
      const replaced = entry.queue.findIndex(waiting => waiting.kind === kind)
      const done = replaced === -1 ? [] : entry.queue.splice(replaced, 1)[0]!.done
      entry.queue.push({ kind, run, done: [...done, resolve] })
      void drain(entry)
    })
  }

  function schedule(entry: Tracked, delayMs: number): void {
    clearTimeout(entry.timer)
    // A refresh before start() reads once and leaves the timing to start().
    if (stopped || !started) return
    entry.timer = setTimeout(() => {
      entry.timer = undefined
      void run(entry)
    }, delayMs)
  }

  function run(entry: Tracked): Promise<void> {
    const current = poll(entry).finally(() => {
      if (entry.polling === current) entry.polling = undefined
    })
    entry.polling = current
    return current
  }

  /** One read of one entity, and its next one scheduled. Never rejects: a failing Home Assistant must not take the server down. */
  async function poll(entry: Tracked): Promise<void> {
    // A forced poll takes the place of the one that was waiting.
    clearTimeout(entry.timer)
    entry.timer = undefined
    const version = entry.version

    let raw: unknown
    try {
      raw = await load(entry.entityId)
    } catch (error) {
      const message = safeErrorMessage(error)
      if (stopped) return
      entry.failures++
      entry.lastError = message
      const delay = retryDelayMs(intervalMs, entry.failures)
      // The last good reading stays as it was. Only the safe message is logged: the URL is a secret.
      if (message !== entry.loggedError) {
        entry.loggedError = message
        log.warn(`[monitor] ${entry.displayId}: ${entry.entityId}: ${message}; the last good reading is kept, trying again in ${Math.round(delay / 1000)} s`)
      }
      schedule(entry, delay)
      return
    }
    // After stop() the app may be shutting down. Say nothing, do nothing.
    if (stopped) return

    if (entry.loggedError !== null) log.info(`[monitor] ${entry.displayId}: ${entry.entityId}: working again after ${entry.failures} failed ${entry.failures === 1 ? 'attempt' : 'attempts'}`)
    entry.failures = 0
    entry.loggedError = null
    schedule(entry, intervalMs)

    // A state pushed while this was in flight is newer than the answer, which is dropped.
    if (entry.version === version) apply(entry, raw)
  }

  return {
    has: displayId => byDisplay.has(displayId),

    start() {
      if (started || stopped) return
      started = true
      for (const entry of tracked) {
        if (entry.trackInput) schedule(entry, random() * Math.min(MAX_JITTER_MS, intervalMs))
      }
    },

    stop() {
      stopped = true
      for (const entry of tracked) {
        clearTimeout(entry.timer)
        entry.timer = undefined
        entry.wake?.()
      }
    },

    push(entityId, state) {
      if (stopped) return
      for (const entry of tracked) {
        if (entry.entityId !== entityId) continue
        entry.version++
        apply(entry, state)
      }
    },

    status: () => tracked.map(entry => ({
      display_id: entry.displayId,
      entity_id: entry.entityId,
      power: entry.reading.power,
      input: entry.reading.input,
      app: entry.reading.app,
      last_success_at: entry.lastSuccessAt,
      last_error: entry.lastError,
    })),

    showWall(displayId) {
      const entry = byDisplay.get(displayId)
      return entry ? enqueue(entry, 'wall', () => doShowWall(entry)) : Promise.resolve()
    },

    setScreen(displayId, on) {
      const entry = byDisplay.get(displayId)
      if (!entry) return Promise.resolve()
      return enqueue(entry, 'screen', () => (on ? doScreenOn(entry) : doScreenOff(entry)))
    },

    async refresh() {
      if (stopped) return
      await Promise.all(tracked.map(entry => entry.polling ?? (entry.trackInput ? run(entry) : readForOperation(entry).then(() => undefined))))
    },
  }
}
