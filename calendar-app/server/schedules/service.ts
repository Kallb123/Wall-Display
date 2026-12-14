import type { Schedule } from '../../shared/schedules'

// Keeps the schedules in memory, so the control service, the runner, MQTT and
// the sockets can all ask "what schedules are there?" without touching the
// database, and tells the rest of the app when they change. What it reads is
// injected, so this file holds no database code.

export interface SchedulesServiceOptions {
  /** Reads every stored schedule, by name. May throw: the last good list is kept. */
  load: () => Schedule[]
  /** Called with the whole new list whenever it differs from the last one. */
  onChange: (schedules: Schedule[]) => void
  /** For tests. Default: the console. */
  log?: Pick<Console, 'warn' | 'error'>
}

export interface SchedulesService {
  /** Loads the schedules for the first time, without calling `onChange`: subscribers read `get()` when they start. */
  start: () => void
  /** The schedules, by name. Empty before `start()`. */
  get: () => Schedule[]
  /** Reloads after a write, and calls `onChange` if the list changed. Never throws. */
  changed: () => void
}

export function createSchedulesService(options: SchedulesServiceOptions): SchedulesService {
  const { load, onChange, log = console } = options
  let latest: Schedule[] = []
  let sent = JSON.stringify(latest)

  function reload(notify: boolean): void {
    try {
      latest = load()
    } catch (error) {
      log.warn(`[schedules] reading them failed: ${error instanceof Error ? error.message : String(error)}; the last good list is kept`)
      return
    }
    const json = JSON.stringify(latest)
    if (json === sent) return
    sent = json
    if (!notify) return
    try {
      onChange(latest)
    } catch (error) {
      log.error(`[schedules] telling the app about the change failed: ${error instanceof Error ? error.message : String(error)}`)
    }
  }

  return {
    start: () => reload(false),
    get: () => latest,
    changed: () => reload(true),
  }
}
