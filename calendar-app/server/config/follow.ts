import type { EventBus } from '../events/bus'
import type { AppConfig } from './schema'
import { stableJson } from './stored'

// Keeps a service in step with the config (issue 207). The service plugins
// used to read the config once at boot; now each one hands its start and stop
// to `followConfig`, which starts it and, when `config.updated` says the
// config changed, starts it again, but only if the part of the config the
// service depends on (its inputs) changed. Narrow inputs matter: a save of a
// display's theme changes the `displays` section, and that must not drop the
// MQTT or Home Assistant connections.
//
// Plain module, so a unit test can drive it with a fake bus. The plugins use
// it; not auto-imported.

export interface FollowOptions<Input, Running> {
  /** The service's name, for the log: `mqtt` logs as `[mqtt]`. Also the key that finds the follower a hot reload left behind. */
  name: string
  bus: Pick<EventBus, 'on'>
  /** The config in force. Called at each `config.updated`, so it must give the new one. */
  config: () => AppConfig
  /** What the service depends on, or null when the config turns it off. Compared as JSON, so keep it to the fields the service reads. */
  inputs: (config: AppConfig) => Input | null
  /** Starts the service. Not awaited: a service never waits for the network. At boot a throw reaches the caller, as it always did; after a change it is logged. */
  start: (input: Input, config: AppConfig) => Running
  /** Stops what `start` made. A restart waits for it before it starts the next one. */
  stop: (running: Running) => void | Promise<void>
  /** Why the service is off when `inputs` gives null, for the log: `no mqtt block in the config`. Logged at boot (`[name] off: ...`). */
  off: string
  /** What a restart is called in the log: `reconnecting` gives `[mqtt] the config changed: reconnecting`. Default `restarting`. */
  restarting?: string
  /** Called after the service was stopped because a change turned it off, so the walls stop showing what it last said. */
  turnedOff?: (config: AppConfig) => void
  log?: Pick<Console, 'info' | 'error'>
}

export interface Follower {
  /** Stops following the config, waits for a restart in progress, and stops the service. */
  stop: () => Promise<void>
}

// The follower each service has now. A hot reload runs a plugin again in the same process, and the bus outlives it, so the old follower is stopped when its replacement is made.
const active = new Map<string, Follower>()

export function followConfig<Input, Running>(options: FollowOptions<Input, Running>): Follower {
  const { name, bus, inputs, log = console } = options
  void active.get(name)?.stop()

  // What is running (boxed, as a service may be anything), and the inputs it was started with.
  let running: { value: Running } | undefined
  let runningKey = stableJson(inputs(options.config()))
  // The inputs of the latest config seen, so a save that changes nothing the service reads queues nothing.
  let wantedKey = runningKey
  let stopped = false
  let queue: Promise<void> = Promise.resolve()

  const first = inputs(options.config())
  if (first === null) log.info(`[${name}] off: ${options.off}`)
  else running = { value: options.start(first, options.config()) }

  /** Stops the service, if one is running. Returns whether there was one. */
  async function stopRunning(): Promise<boolean> {
    if (running === undefined) return false
    const old = running
    running = undefined
    try {
      await options.stop(old.value)
    } catch (error) {
      log.error(`[${name}] stopping failed: ${describe(error)}`)
    }
    return true
  }

  function changed(): void {
    const key = stableJson(inputs(options.config()))
    if (key === wantedKey) return
    wantedKey = key
    queue = queue.then(apply)
  }

  async function apply(): Promise<void> {
    if (stopped) return
    // Read the config now, not when the change was announced: later saves are folded into this restart.
    const config = options.config()
    const input = inputs(config)
    const key = stableJson(input)
    if (key === runningKey) return
    const was = running !== undefined
    log.info(`[${name}] the config changed: ${input === null ? 'turning off' : was ? (options.restarting ?? 'restarting') : 'starting'}`)
    await stopRunning()
    if (stopped) return
    runningKey = key
    try {
      if (input === null) {
        if (was) options.turnedOff?.(config)
      } else {
        running = { value: options.start(input, config) }
      }
    } catch (error) {
      log.error(`[${name}] could not start after the config changed: ${describe(error)}`)
    }
  }

  const unsubscribe = bus.on('config.updated', changed)

  const follower: Follower = {
    async stop() {
      stopped = true
      unsubscribe()
      if (active.get(name) === follower) active.delete(name)
      await queue
      await stopRunning()
    },
  }
  active.set(name, follower)
  return follower
}

function describe(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}
