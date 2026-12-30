import { randomUUID } from 'node:crypto'
import { connect as mqttConnect } from 'mqtt'
import type { IClientOptions } from 'mqtt'
import type { DisplayState } from '../../shared/display'
import type { LayoutSummary } from '../../shared/layouts'
import { layoutChoices } from '../../shared/premade-layouts'
import { NO_PRESENCE, presenceDetailStatus } from '../../shared/presence'
import type { PresenceDetail, PresenceStatus } from '../../shared/presence'
import { screenTimetable } from '../../shared/schedules'
import type { OverrideDays, Schedule, ScreenOffWindow } from '../../shared/schedules'
import { wallTimeOf, zonedWallTimeToUtc } from '../../shared/zoned-time'
import { DEFAULT_BUTTON } from '../config/schema'
import type { ButtonConfig, MqttConfig } from '../config/schema'
import { buttonCommand } from '../control/button'
import { UnknownSharedPhotoError } from '../control/service'
import type { DisplayControl } from '../control/service'
import type { EventBus } from '../events/bus'
import { BIRTH_ONLINE, birthTopic, discoveryMessages } from './discovery'
import type { ScreenBackend } from './topics'
import { NO_PI_SETTINGS, parsePiSettingsResult, parsePiSettingsState, parsePiSnapshot } from '../../shared/piSettings'
import type { PiSettingsChange, PiSettingsResult, PiSettingsState, PiSettingsStatus, PiSnapshot } from '../../shared/piSettings'
import { AVAILABILITY_TOPIC, buttonPayloadReason, cameraSetPayload, cameraStatePayloadReason, COMMAND_TOPICS, illuminancePayloadReason, LAST_SYNC_TOPIC, lastSyncPayload, LAYOUT_SET_TOPIC, LAYOUT_STATE_TOPIC, layoutStatePayload, MONITOR_INPUT_TOPIC, monitorInputPayload, OFFLINE, ONLINE, parseCameraStatePayload, parseCommandPayload, parseButtonPayload, parseCommandTopic, parseIlluminancePayload, parseLayoutPayload, parsePresenceDetailPayload, parsePresencePayload, parseSchedulePausedPayload, parseSchedulePayload, parseScreenInputPayload, PI_BUTTON_TOPIC, PI_CAMERA_IGNORED_TOPIC, PI_CAMERA_SET_TOPIC, PI_CAMERA_SNAPSHOT_GET_TOPIC, PI_CAMERA_SNAPSHOT_TOPIC, PI_KIOSK_SET_TOPIC, PI_CAMERA_STATE_TOPIC, PI_AGENT_RESTART_TOPIC, PI_SETTINGS_RESULT_TOPIC, PI_SETTINGS_SET_TOPIC, PI_SETTINGS_STATE_TOPIC, PI_ILLUMINANCE_TOPIC, PI_PRESENCE_DETAIL_TOPIC, PI_PRESENCE_TOPIC, PI_SCREEN_BACKEND_TOPIC, PI_SCREEN_INPUT_TOPIC, PI_SCREEN_ROUTE_TOPIC, PI_SCREEN_TOPIC, PI_SCREEN_WALL_PAYLOAD, piCameraIgnoredPayload, piScreenPayload, piScreenRoutePayload, parseScreenBackendPayload, parseSharedPayload, screenBackendPayloadReason, presenceDetailPayloadReason, presencePayloadReason, PI_SCREEN_SCHEDULE_TOPIC, piScreenSchedulePayload, SCHEDULE_NEXT_TOPIC, SCHEDULE_OVERRIDE_TOPIC, scheduleOverridePayload, SCHEDULE_PAUSED_SET_TOPIC, SCHEDULE_PAUSED_STATE_TOPIC, schedulePausedPayload, SCHEDULE_SET_TOPIC, SCHEDULE_STATE_TOPIC, scheduleStatePayload, SCHEDULE_STEP_TOPIC, scheduleStepPayload, screenInputPayloadReason, SHARED_SET_TOPIC, SHARED_STATE_TOPIC, sharedStatePayload, SPECIAL_DAY_ATTRIBUTES_TOPIC, SPECIAL_DAY_TOPIC, specialDayAttributesPayload, specialDayPayload, statePayloads, topicFor } from './topics'

// Keeps each display's state on an MQTT broker and takes commands from it
// (architecture §7.3, contracts/mqtt.json). MQTT allows one last will per
// connection and availability is per display, so each display gets its own
// connection. With discovery on, it also publishes Home Assistant's entity
// configs for the display on every connect, and again when Home Assistant
// says it has restarted. It also tells the Pi agent what the panel should be,
// on `pi/screen/set`, whenever the screen setting changes, and listens for the
// agent's button presses on `pi/button`, which the `button:` config turns into
// commands, for its mmWave sensor on `pi/presence`, which it hands on to the
// auto presence policy (control/presence.ts), and for its light sensor on
// `pi/illuminance`, which it hands on to the auto brightness policy
// (control/brightness.ts). It also keeps what the agent says about presence
// beyond that (why, in `pi/presence/detail`, and whether the camera may run,
// in `pi/camera/state`) for `presence()`, which the API shows on the settings
// page and the remote, and switches the agent's camera with `setCamera()`
// (`pi/camera/set`, not retained) when the bus says someone asked. It also
// listens for which input the monitor is showing, on `pi/screen/input`, which
// it keeps in the display's state, and publishes that for Home Assistant on
// `monitor_input/state`; `showWall()` switches the monitor back to the Pi's
// input by sending `WALL` on `pi/screen/set`, not retained, when the bus says
// someone asked (and not through the retained on/off, which stays as it is). The display's schedule from the library
// (docs/schedules-plan.md §3) has a select (`schedule/set`, `schedule/state`), a pause switch,
// a next step button and a step sensor, and the Pi agent is given the screen-off timetable
// on `pi/screen/schedule` (on connect, when the schedules or settings change, and daily at 03:00). This file decides when to connect, retry and publish; the topics
// and payloads are in topics.ts and discovery.ts, and the MQTT client itself
// is injected, so a test drives it with a fake and fake timers. A broker that
// is missing or down never stops the app: nothing here throws or waits for it.

/** The part of an MQTT.js client the bridge uses, so a test can pass a fake. */
export interface MqttLink {
  readonly connected: boolean
  /** The socket, when there is one. Only used to cut off a connection that will not close. */
  readonly stream?: { destroy: () => unknown }
  on: <Name extends keyof MqttLinkEvents>(event: Name, listener: MqttLinkEvents[Name]) => unknown
  publish: (topic: string, payload: string, options: { qos: 0 | 1 | 2, retain: boolean }, callback?: (error?: Error | null) => void) => unknown
  subscribe: (topics: string[], options: { qos: 0 | 1 | 2 }, callback?: (error: Error | null, granted?: { topic: string, qos: number }[]) => void) => unknown
  /** Opens the connection again after a `close`. */
  reconnect: () => unknown
  end: (force: boolean, callback?: () => void) => unknown
}

export interface MqttLinkEvents {
  connect: () => void
  close: () => void
  error: (error: Error) => void
  message: (topic: string, payload: Buffer, packet: { retain: boolean }) => void
}

// MqttClient has more events than the bridge listens for, so TypeScript can't see it fits MqttLink. It does.
const connectWithMqttJs = (url: string, options: IClientOptions): MqttLink => mqttConnect(url, options) as unknown as MqttLink

export interface MqttBridgeOptions {
  config: MqttConfig
  /** The displays in the config: each one gets a connection. The name is what Home Assistant calls the device when there is more than one display. */
  displays: readonly { id: string, name: string, monitor?: { track_input: boolean, power: boolean } | undefined }[]
  /** When the last calendar sync succeeded, for `last_sync/state`. Called on every check, so it should be cheap. Default: never synced. */
  lastSync?: () => Date | null
  /** Today's special day, for `special_day/state` (its name) and `special_day/attributes` (its person's name): `name` is `null` when there is none (published as empty), `person` is `null` when it is linked to nobody, and the whole answer is `undefined` while that isn't known yet (not published). Called on every check, so it should be cheap. Default: not known. */
  specialDay?: () => { name: string | null, person: string | null } | undefined
  /** The custom layouts (PR 5.17), by name, for the Layout select and `layout/state`, and to read `layout/set` with. Called on every check, so it should be cheap. Default: none. */
  layouts?: () => readonly LayoutSummary[]
  /** The special day scenes (PR P.10), for the name the Schedule step sensor shows during a scene step. Default: none. */
  scenes?: () => readonly { id: string, name: string }[]
  /** The schedule library, for the Schedule select, `schedule/state`, `schedule/step/state`, reading `schedule/set` and the screen timetable. Called on every check, so it should be cheap. Default: none. */
  schedules?: () => readonly Schedule[]
  /** The dates each special-day override of a schedule covers from now, for the screen timetable (PR P.9). Default: none. */
  overrideDays?: (schedule: Schedule) => OverrideDays
  /** The id of the library schedule the display runs (its `schedule` preference), or null for none. Called on every check, so it should be cheap. Default: none. */
  schedule?: (displayId: string) => string | null
  /** The display time zone, which decides what the current month is. */
  timeZone: string
  /** What each gesture of the Pi agent's button does. Default: the config's defaults. */
  button?: ButtonConfig
  /** Told what the Pi agent's presence sensor says, per display: `true` for someone there, `false` for nobody, `null` once the retained value is cleared and it is not known. Normally the auto presence policy's `report`. Default: nobody listens. */
  presence?: { report: (displayId: string, present: boolean | null) => void }
  /** Told what the Pi agent's light sensor reads, per display, in lux. Normally the auto brightness policy's `report`. Default: nobody listens. */
  brightness?: { report: (displayId: string, lux: number) => void }
  /** Until when presence can't change the screen of a display in this state (`presenceIgnoredUntil`), or null when it can, for `pi/camera/ignored`. Called on every check, so it should be cheap. Default: never ignored. */
  presenceIgnored?: (state: DisplayState, now: Date) => Date | null
  control: Pick<DisplayControl, 'getState' | 'applyCommand' | 'weekStartOf'>
  bus: EventBus
  /** For tests. Default: `connect` from MQTT.js. */
  connect?: (url: string, options: IClientOptions) => MqttLink
  /** For tests. Default: the real time. */
  now?: () => Date
  /** For tests. Default: `Math.random`. */
  random?: () => number
  /** For tests. Default: the console. */
  log?: Pick<Console, 'info' | 'warn' | 'error'>
}

export interface MqttBridgeStatus {
  displayId: string
  state: 'connecting' | 'connected' | 'disconnected'
  /** The last connection error, without any secret. Null once connected. */
  lastError: string | null
  /** The back end the Pi agent last said it switches the screen with, on `pi/screen/backend`. Null when it has not, or the retained message was cleared. */
  screenBackend: ScreenBackend | null
}

export interface MqttBridge {
  status: () => MqttBridgeStatus[]
  /**
   * Publishes the discovery configs again on every connection that is up, for
   * the settings page's "Republish discovery". A display that is down gets them
   * when it connects, so it is left out. Returns the ids of the displays it
   * published for, and none when discovery is off.
   */
  republishDiscovery: () => string[]
  /** What the Pi agent last said about presence on this display: `NO_PRESENCE` when the display is not one of the bridge's, or nothing has been heard. The detail's age is counted from when it arrived here. */
  presence: (displayId: string) => PresenceStatus
  /** Whether the display's connection to the broker is up, which is when `setCamera` can send. False for a display that is not one of the bridge's. */
  isConnected: (displayId: string) => boolean
  /** Asks the Pi agent to switch its camera on or off, on `pi/camera/set` (not retained). Returns false, and sends nothing, when the display's connection is not up or the bridge has stopped. True means it was handed to the broker, not that the agent acted: `pi/camera/state` says that. */
  setCamera: (displayId: string, on: boolean) => boolean
  /** Asks the Pi agent to switch the monitor to the Pi's input, as `WALL` on `pi/screen/set`, not retained (the retained `on` or `off` stays on the broker, and an agent that starts later must not take the input on its own). Returns false, and sends nothing, when the display's connection is not up or the bridge has stopped. True means it was handed to the broker, not that the monitor switched. */
  showWall: (displayId: string) => boolean
  /** Asks the Pi agent to switch the Pi's own screen to a command-line login (`console`) or back to the kiosk (`kiosk`), on `pi/kiosk/set` (not retained). Returns false, and sends nothing, when the display's connection is not up or the bridge has stopped. True means it was handed to the broker, not that the screen switched. */
  setKiosk: (displayId: string, mode: 'console' | 'kiosk') => boolean
  /** What the Pi agent last published about its settings on `pi/settings/state`, and whether the display's connection is up. `NO_PI_SETTINGS` for a display that is not one of the bridge's. */
  piSettings: (displayId: string) => PiSettingsStatus
  /** Asks the Pi agent to change its settings, on `pi/settings/set` (not retained), and waits up to `PI_SETTINGS_WAIT_MS` for its answer on `pi/settings/result`. */
  changePiSettings: (displayId: string, change: PiSettingsChange) => Promise<PiSettingsOutcome>
  /** Asks the Pi agent to restart itself, on `pi/agent/restart` (not retained), and waits for its answer like `changePiSettings`. */
  restartPiAgent: (displayId: string) => Promise<PiSettingsOutcome>
  /** Asks the Pi agent for one picture from its camera input `input`, on `pi/camera/snapshot/get` (not retained), and waits up to `PI_SETTINGS_WAIT_MS` for it on `pi/camera/snapshot`. The picture is handed back and kept nowhere. */
  piSnapshot: (displayId: string, input: string) => Promise<PiSnapshotOutcome>
  /** Publishes `offline`, ends every connection and cancels the timers. Resolves within a few seconds even if the broker is gone. */
  stop: () => Promise<void>
}

/** The first retry comes after this long, and each one after takes twice as long. */
export const MIN_RECONNECT_MS = 1000
/** A retry never waits longer than this. */
export const MAX_RECONNECT_MS = 60_000
/** `month/state` and `week/state` follow the calendar, and `pi/camera/ignored` the quiet hours, when nothing else changes, so every connection is checked this often. */
export const RECHECK_MS = 60_000
/** A connection has to stay up this long before the backoff starts again from a second. A broker that accepts and then drops at once (two apps with the same client id, which it keeps swapping) still backs off. */
export const STABLE_MS = 30_000
/** `stop()` waits this long for the broker to take `offline`, and again for it to close the connection. */
export const STOP_WAIT_MS = 1500

/** How long the bridge waits for the Pi agent to answer a settings request. The agent answers before it restarts, so this is only the round trip. */
export const PI_SETTINGS_WAIT_MS = 10_000

/** How a request to the Pi agent's settings went: not sent (the display's connection is down), sent with no answer in time, or answered. */
export type PiSettingsOutcome =
  | { kind: 'offline' }
  | { kind: 'timeout' }
  | { kind: 'answer', result: PiSettingsResult }

/** How a request for a camera snapshot went, like `PiSettingsOutcome`. */
export type PiSnapshotOutcome =
  | { kind: 'offline' }
  | { kind: 'timeout' }
  | { kind: 'answer', snapshot: PiSnapshot }

/** How many days ahead `pi/screen/schedule` looks (docs/schedules-plan.md §4.3). */
const TIMETABLE_DAYS = 8
/** The time of day the timetable is made again, in the display time zone. */
const TIMETABLE_HOUR = 3

/** How long from `from` until the next 03:00 in `timeZone`, at least a second. */
function msUntilNextRefresh(from: Date, timeZone: string): number {
  const today = wallTimeOf(from, timeZone)
  const next = (day: number): Date => zonedWallTimeToUtc({ year: today.year, month: today.month, day, hour: TIMETABLE_HOUR }, timeZone)
  let at = next(today.day)
  if (at.getTime() - from.getTime() < 1000) at = next(today.day + 1)
  return at.getTime() - from.getTime()
}

const CONNECT_TIMEOUT_MS = 10_000
const JITTER = 0.2

/** How long to wait before the retry after `failures` failures in a row (at least 1): 1 s, 2 s, 4 s and so on up to a minute, give or take 20 % so a room full of displays doesn't retry in step. `random` is a number from 0 up to 1. */
export function reconnectDelayMs(failures: number, random: number): number {
  const base = Math.min(MIN_RECONNECT_MS * 2 ** (Math.max(failures, 1) - 1), MAX_RECONNECT_MS)
  return Math.min(Math.round(base * (1 - JITTER + 2 * JITTER * random)), MAX_RECONNECT_MS)
}

/** The broker as a log line or the settings page names it: the scheme, host and port, such as `mqtt://mosquitto:1883`. The credentials are in the config, not the URL, and never in this. */
export function brokerName(url: string): string {
  const broker = new URL(url)
  return `${broker.protocol}//${broker.host}`
}

interface Link {
  displayId: string
  displayName: string
  /** The display's `monitor` block, if it has one: Home Assistant switches that monitor, so the bridge leaves it alone (and, with `track_input`, leaves what it shows to Home Assistant too). */
  monitor: { track_input: boolean, power: boolean } | undefined
  client: MqttLink | undefined
  state: MqttBridgeStatus['state']
  lastError: string | null
  /** What this connection last published on each state topic (and on `last_sync/state`, `special_day/state`, `special_day/attributes`, `layout/state`, `shared/state`, `pi/screen/set`, `pi/screen/route`, `pi/camera/ignored`, `monitor_input/state`, `schedule/state`, `schedule/paused/state` and `schedule/step/state`). Emptied on every connect, so a connect publishes everything. */
  published: Map<string, string>
  /** The windows of the `pi/screen/schedule` this connection last published (the payload without its `generated_at`), or undefined before it has. Emptied on every connect. */
  timetable: string | undefined
  /** The `schedule_until` the timetable was last worked out for, as JSON, so a change of it makes a new one. */
  timetableUntil: string
  /** Connections that failed or dropped since the last one that lasted `STABLE_MS`. */
  failures: number
  /** When the current connection came up, in ms. */
  connectedAt: number
  /** Whether this run of failures has been logged yet. Only the first of a run is. */
  reported: boolean
  retry: ReturnType<typeof setTimeout> | undefined
  /** What `pi/presence` last said, or null when it has not or the retained message was cleared. Kept across reconnects. */
  present: boolean | null
  /** The latest valid `pi/presence/detail`, and when it arrived (ms). Kept across reconnects, and aged by `presence()`. */
  detail: { detail: PresenceDetail, receivedAt: number } | null
  /** The last `pi/camera/state`, or null when it has not been said or was cleared. Kept across reconnects, as the camera's retained value arrives again on connect anyway. */
  camera: 'on' | 'off' | null
  /** Whether a `pi/screen/input` message has been ignored (and said so) because Home Assistant tracks the monitor's input. */
  ignoredScreenInput: boolean
  /** The last valid `pi/screen/backend`, or null when it has not been said or was cleared. Kept across reconnects, as the retained value arrives again on connect anyway. */
  screenBackend: ScreenBackend | null
  /** The last valid `pi/settings/state`, or null when it has not been said or was cleared. Kept across reconnects, as the retained value arrives again on connect anyway. */
  piSettings: PiSettingsState | null
  /** The settings requests waiting for the agent's answer, by request id. */
  pending: Map<string, (outcome: PiSettingsOutcome) => void>
  /** The snapshot requests waiting for the agent's picture, by request id. */
  snapshots: Map<string, (outcome: PiSnapshotOutcome) => void>
}

export function createMqttBridge(options: MqttBridgeOptions): MqttBridge {
  const { config, timeZone, control, bus, connect = connectWithMqttJs, now = () => new Date(), random = Math.random, log = console, button = DEFAULT_BUTTON, presence, brightness, lastSync = () => null, specialDay = () => undefined, layouts = () => [], scenes = () => [], schedules = () => [], schedule = () => null, overrideDays = () => ({}), presenceIgnored = () => null } = options
  const broker = brokerName(config.url)
  let stopped = false
  let stopping: Promise<void> | undefined

  /** The message of an error, with the password cut out in case a broker or a library echoes it. */
  function describe(error: unknown): string {
    // An AggregateError (a host that resolves to several addresses) has no message of its own.
    const code = (error as { code?: unknown } | null)?.code
    let message = error instanceof Error && error.message !== '' ? error.message : typeof code === 'string' ? code : String(error)
    if (config.password) message = message.replaceAll(config.password, '***')
    return message
  }

  const links: Link[] = options.displays.map(({ id, name, monitor }) => ({
    displayId: id,
    displayName: name,
    monitor,
    client: undefined,
    state: 'connecting',
    lastError: null,
    published: new Map(),
    timetable: undefined,
    timetableUntil: 'null',
    failures: 0,
    connectedAt: 0,
    reported: false,
    retry: undefined,
    present: null,
    detail: null,
    camera: null,
    ignoredScreenInput: false,
    screenBackend: null,
    piSettings: null,
    pending: new Map(),
    snapshots: new Map(),
  }))

  /** Publishes at QoS 1 on `topic`, which is the whole topic, retained unless `retain` says not. `name` is what a warning calls it. */
  function send(link: Link, topic: string, name: string, payload: string, onError?: () => void, retain = true): void {
    link.client!.publish(topic, payload, { qos: 1, retain }, (error) => {
      if (!error) return
      // A publish that was still waiting when the connection dropped. The reconnect publishes everything again.
      onError?.()
      if (link.state === 'connected') log.warn(`[mqtt] ${link.displayId}: could not publish ${name}: ${describe(error)}`)
    })
  }

  /** Publishes on one of the display's own topics, such as `view/state`: `suffix` goes after `wallcal/<display id>/`. */
  function publish(link: Link, suffix: string, payload: string, onError?: () => void): void {
    send(link, topicFor(link.displayId, suffix), suffix, payload, onError)
  }

  /** Publishes Home Assistant's config for each of the display's entities. Their topics are under the discovery prefix, not the display's. */
  function publishDiscovery(link: Link): void {
    const messages = discoveryMessages({
      prefix: config.discovery_prefix,
      display: { id: link.displayId, name: link.displayName },
      displayCount: links.length,
      layouts: layoutChoices(layoutsNow(link)).map(choice => choice.name),
      schedules: schedulesNow(link).map(entry => entry.name),
    })
    for (const { topic, payload } of messages) send(link, topic, topic, payload)
  }

  /** The scenes, or none if the getter fails (logged). */
  function scenesNow(link: Link): readonly { id: string, name: string }[] {
    try {
      return scenes()
    } catch (error) {
      log.error(`[mqtt] ${link.displayId}: could not read the scenes: ${describe(error)}`)
      return []
    }
  }

  /** The custom layouts, or none if the getter fails (logged), so the rest still goes out. */
  function layoutsNow(link: Link): readonly LayoutSummary[] {
    try {
      return layouts()
    } catch (error) {
      log.error(`[mqtt] ${link.displayId}: could not read the custom layouts: ${describe(error)}`)
      return []
    }
  }

  /** The schedule library, or none if the getter fails (logged), so the rest still goes out. */
  function schedulesNow(link: Link): readonly Schedule[] {
    try {
      return schedules()
    } catch (error) {
      log.error(`[mqtt] ${link.displayId}: could not read the schedules: ${describe(error)}`)
      return []
    }
  }

  /** The id of the library schedule the display runs, or null for none or if the getter fails (logged). */
  function scheduleIdNow(link: Link): string | null {
    try {
      return schedule(link.displayId)
    } catch (error) {
      log.error(`[mqtt] ${link.displayId}: could not read the display's schedule: ${describe(error)}`)
      return null
    }
  }

  /** `last_sync/state`'s payload, or nothing before the first sync. A getter that fails is logged and skipped, so the state topics still go out. */
  function lastSyncEntry(link: Link): [typeof LAST_SYNC_TOPIC, string][] {
    try {
      const at = lastSync()
      return at ? [[LAST_SYNC_TOPIC, lastSyncPayload(at)]] : []
    } catch (error) {
      log.error(`[mqtt] ${link.displayId}: could not read the last sync time: ${describe(error)}`)
      return []
    }
  }

  /** The payloads of `special_day/state` and `special_day/attributes`, or nothing while today's special day isn't known. A getter that fails is logged and skipped, like the last sync's. */
  function specialDayEntry(link: Link): [typeof SPECIAL_DAY_TOPIC | typeof SPECIAL_DAY_ATTRIBUTES_TOPIC, string][] {
    try {
      const today = specialDay()
      return today === undefined
        ? []
        : [[SPECIAL_DAY_TOPIC, specialDayPayload(today.name)], [SPECIAL_DAY_ATTRIBUTES_TOPIC, specialDayAttributesPayload(today.person)]]
    } catch (error) {
      log.error(`[mqtt] ${link.displayId}: could not read today's special day: ${describe(error)}`)
      return []
    }
  }

  /** Publishes the state topics, and `pi/screen/set`, whose payload is not what this connection last published. */
  function publishState(link: Link): void {
    if (link.state !== 'connected') return
    let state: DisplayState
    try {
      state = control.getState(link.displayId)
    } catch (error) {
      log.error(`[mqtt] ${link.displayId}: could not read the state: ${describe(error)}`)
      return
    }
    const library = schedulesNow(link)
    const entries: [string, string][] = [
      ...Object.entries(statePayloads(state, now(), timeZone, control.weekStartOf(link.displayId))),
      [SCHEDULE_STATE_TOPIC, scheduleStatePayload(scheduleIdNow(link), library)],
      [SCHEDULE_PAUSED_STATE_TOPIC, schedulePausedPayload(state)],
      [SCHEDULE_STEP_TOPIC, scheduleStepPayload(state, library, layoutsNow(link), scenesNow(link))],
      [SCHEDULE_OVERRIDE_TOPIC, scheduleOverridePayload(state, library)],
      [PI_SCREEN_TOPIC, piScreenPayload(state)],
      [PI_SCREEN_ROUTE_TOPIC, piScreenRoutePayload(link.monitor)],
      [PI_CAMERA_IGNORED_TOPIC, piCameraIgnoredPayload(presenceIgnored(state, now()), state.auto_brightness)],
      [LAYOUT_STATE_TOPIC, layoutStatePayload(state, layoutsNow(link))],
      [MONITOR_INPUT_TOPIC, monitorInputPayload(state)],
      [SHARED_STATE_TOPIC, sharedStatePayload(state)],
      ...lastSyncEntry(link),
      ...specialDayEntry(link),
    ]
    for (const [topic, payload] of entries) {
      if (link.published.get(topic) === payload) continue
      link.published.set(topic, payload)
      // Forget a payload that didn't get through, so the next check sends it again.
      publish(link, topic, payload, () => link.published.delete(topic))
    }
  }

  /**
   * Publishes the screen-off windows of the next days to the Pi agent, retained (an agent that starts later has them).
   * A timetable with the same windows as the last one is not sent again unless `force` is set (connecting, and the
   * daily one, whose look-ahead has moved on).
   */
  function publishTimetable(link: Link, force = false): void {
    if (link.state !== 'connected') return
    const at = now()
    const library = schedulesNow(link)
    // The remote's "until" decides while it lasts, the display's own choice otherwise.
    let until: DisplayState['schedule_until'] = null
    try {
      until = control.getState(link.displayId).schedule_until
    } catch (error) {
      log.error(`[mqtt] ${link.displayId}: could not read the state: ${describe(error)}`)
    }
    link.timetableUntil = JSON.stringify(until)
    const id = until !== null && library.some(entry => entry.id === until.schedule) ? until.schedule : scheduleIdNow(link)
    const chosen = library.find(entry => entry.id === id)
    let windows: ScreenOffWindow[]
    try {
      windows = chosen ? screenTimetable(chosen, timeZone, at, TIMETABLE_DAYS, overrideDays(chosen)) : []
    } catch (error) {
      log.error(`[mqtt] ${link.displayId}: could not work out the screen timetable: ${describe(error)}`)
      return
    }
    const payload = piScreenSchedulePayload(windows, at)
    const key = JSON.stringify((JSON.parse(payload) as { windows: unknown }).windows)
    if (!force && link.timetable === key) return
    link.timetable = key
    send(link, topicFor(link.displayId, PI_SCREEN_SCHEDULE_TOPIC), PI_SCREEN_SCHEDULE_TOPIC, payload, () => { link.timetable = undefined })
  }

  function onConnect(link: Link): void {
    if (stopped) return
    const client = link.client!
    link.state = 'connected'
    link.lastError = null
    log.info(`[mqtt] ${link.displayId}: connected to ${broker}${link.failures > 0 ? ` (after ${link.failures} failed attempt(s))` : ''}`)
    link.connectedAt = now().getTime()
    link.reported = false
    link.published.clear()
    link.timetable = undefined

    publish(link, AVAILABILITY_TOPIC, ONLINE)
    if (config.discovery) publishDiscovery(link)
    const topics = [...COMMAND_TOPICS, LAYOUT_SET_TOPIC, SCHEDULE_SET_TOPIC, SCHEDULE_PAUSED_SET_TOPIC, SCHEDULE_NEXT_TOPIC, SHARED_SET_TOPIC, PI_BUTTON_TOPIC, PI_PRESENCE_TOPIC, PI_PRESENCE_DETAIL_TOPIC, PI_CAMERA_STATE_TOPIC, PI_ILLUMINANCE_TOPIC, PI_SCREEN_INPUT_TOPIC, PI_SCREEN_BACKEND_TOPIC, PI_SETTINGS_STATE_TOPIC, PI_SETTINGS_RESULT_TOPIC, PI_CAMERA_SNAPSHOT_TOPIC].map(suffix => topicFor(link.displayId, suffix))
    // Home Assistant's birth message is how it asks for the configs again after a restart.
    if (config.discovery) topics.push(birthTopic(config.discovery_prefix))
    client.subscribe(topics, { qos: 1 }, (error, granted) => {
      if (error) {
        if (!stopped) log.warn(`[mqtt] ${link.displayId}: could not subscribe to the command, button, presence, camera, illuminance, monitor input, screen back end and Pi settings topics: ${describe(error)}`)
        return
      }
      // A broker that refuses a topic (its access rules) grants QoS 128 for it.
      const refused = (granted ?? []).filter(grant => grant.qos === 128).map(grant => grant.topic)
      if (refused.length > 0) log.warn(`[mqtt] ${link.displayId}: the broker refused the subscription to ${refused.join(', ')}`)
    })
    publishState(link)
    publishTimetable(link, true)
  }

  function onClose(link: Link): void {
    if (stopped) return
    const wasConnected = link.state === 'connected'
    link.state = 'disconnected'
    if (wasConnected && now().getTime() - link.connectedAt >= STABLE_MS) link.failures = 0
    link.failures++
    if (!link.reported) {
      link.reported = true
      const reason = link.lastError ? ` (${link.lastError})` : ''
      log.warn(wasConnected
        ? `[mqtt] ${link.displayId}: lost the connection to ${broker}${reason}; trying again in the background`
        : `[mqtt] ${link.displayId}: cannot connect to ${broker}${reason}; trying again in the background`)
    }
    // A client can report `close` more than once for one connection.
    if (link.retry) return
    link.retry = setTimeout(() => {
      link.retry = undefined
      if (stopped) return
      link.state = 'connecting'
      try {
        link.client!.reconnect()
      } catch (error) {
        // Nothing is left that would schedule another try, so do it here.
        link.lastError = describe(error)
        onClose(link)
      }
    }, reconnectDelayMs(link.failures, random()))
  }

  /** A press from the Pi agent's button: looks up what the config says the gesture does and applies it. `ha` and `none` do nothing here, and are not logged, as Home Assistant sees every press either way. */
  function onButton(link: Link, topic: string, payload: string, retained: boolean): void {
    // A retained press would run again on every connect. The agent never retains one, so this is someone else's.
    if (retained) {
      log.warn(`[mqtt] ${link.displayId}: ignored the retained message on ${topic} (publish an empty retained message there to remove it)`)
      return
    }
    const gesture = parseButtonPayload(payload)
    if (!gesture) {
      log.warn(`[mqtt] ${link.displayId}: ignored a message: ${buttonPayloadReason(payload)}`)
      return
    }
    try {
      const command = buttonCommand(button[gesture], control.getState(link.displayId))
      if (command) control.applyCommand(link.displayId, command)
    } catch (error) {
      log.error(`[mqtt] ${link.displayId}: could not apply the ${gesture} press of the button: ${describe(error)}`)
    }
  }

  /** What the Pi agent's sensor says. Unlike a press it is a state, and retained, so a retained message is the current one and is taken. An empty one is the retained message being cleared: the state is not known, which is not worth a warning. */
  function onPresence(link: Link, payload: string): void {
    const present = payload === '' ? null : parsePresencePayload(payload)
    if (present === null && payload !== '') {
      log.warn(`[mqtt] ${link.displayId}: ignored a message: ${presencePayloadReason(payload)}`)
      return
    }
    link.present = present
    try {
      presence?.report(link.displayId, present)
    } catch (error) {
      log.error(`[mqtt] ${link.displayId}: could not act on the presence: ${describe(error)}`)
    }
  }

  /** Why the agent's presence answer is what it is. The agent never retains it (an old detail is not the state now), so a retained one is someone else's and is ignored with a warning, like a retained reading. One that is not a detail is warned about and ignored, and the last good one stays. */
  function onPresenceDetail(link: Link, topic: string, payload: string, retained: boolean): void {
    if (retained) {
      log.warn(`[mqtt] ${link.displayId}: ignored the retained message on ${topic} (publish an empty retained message there to remove it)`)
      return
    }
    const detail = parsePresenceDetailPayload(payload)
    if (!detail) {
      log.warn(`[mqtt] ${link.displayId}: ignored a message: ${presenceDetailPayloadReason(payload)}`)
      return
    }
    link.detail = { detail, receivedAt: now().getTime() }
  }

  /** The camera switch the agent reports. Retained, so a retained message is the current one and is taken. An empty one is the retained message being cleared: it is not known, which is not worth a warning. One that is not ON or OFF is warned about and ignored, and the last good one stays. */
  function onCameraState(link: Link, payload: string): void {
    const camera = payload === '' ? null : parseCameraStatePayload(payload)
    if (camera === null && payload !== '') {
      log.warn(`[mqtt] ${link.displayId}: ignored a message: ${cameraStatePayloadReason(payload)}`)
      return
    }
    link.camera = camera
  }

  /** Which input the monitor is showing, as the agent says it. Retained, so a retained message is the current one and is taken. An empty one is the retained message being cleared: the input is not known, which is not worth a warning. One that is not `wall` or `other` is warned about and ignored, and the last good one stays. */
  function onScreenInput(link: Link, payload: string): void {
    // With `track_input` Home Assistant reads what the monitor shows, so the agent's word is not taken. Said once, as the agent's retained message arrives on every connect.
    if (link.monitor?.track_input) {
      if (!link.ignoredScreenInput) log.info(`[mqtt] ${link.displayId}: ignoring ${PI_SCREEN_INPUT_TOPIC}: the display's monitor.track_input reads the monitor through Home Assistant`)
      link.ignoredScreenInput = true
      return
    }
    const input = payload === '' ? null : parseScreenInputPayload(payload)
    if (input === null && payload !== '') {
      log.warn(`[mqtt] ${link.displayId}: ignored a message: ${screenInputPayloadReason(payload)}`)
      return
    }
    try {
      control.applyCommand(link.displayId, { type: 'monitor_input', input, app: null })
    } catch (error) {
      log.error(`[mqtt] ${link.displayId}: could not apply the monitor input from ${PI_SCREEN_INPUT_TOPIC}: ${describe(error)}`)
    }
  }

  /** The back end the agent switches the screen with. Retained, so a retained message is the current one and is taken. An empty one is the retained message being cleared: it is not known, which is not worth a warning. One that is not `black`, `cec` or `output` is warned about and ignored, and the last good one stays. */
  function onScreenBackend(link: Link, payload: string): void {
    const backend = payload === '' ? null : parseScreenBackendPayload(payload)
    if (backend === null && payload !== '') {
      log.warn(`[mqtt] ${link.displayId}: ignored a message: ${screenBackendPayloadReason(payload)}`)
      return
    }
    link.screenBackend = backend
  }

  /** The Pi agent's settings. Retained, so a retained message is the current one and is taken. An empty one is the retained message being cleared. One that is not valid (an agent with a newer schema, say) is warned about and ignored, and the last good one stays. */
  function onPiSettingsState(link: Link, payload: string): void {
    if (payload === '') {
      link.piSettings = null
      return
    }
    const state = parsePiSettingsState(payload)
    if (!state) {
      log.warn(`[mqtt] ${link.displayId}: ignored a message on ${PI_SETTINGS_STATE_TOPIC}: not the settings this app understands (is the agent newer than the app?)`)
      return
    }
    link.piSettings = state
  }

  /** The Pi agent's answer to a settings request. Only for whoever asked, so the agent never retains one: a retained one is someone else's and is ignored, like a retained reading. An answer nobody here is waiting for (another app's, or one too late) is dropped quietly. */
  function onPiSettingsResult(link: Link, topic: string, payload: string, retained: boolean): void {
    if (retained) {
      log.warn(`[mqtt] ${link.displayId}: ignored the retained message on ${topic} (publish an empty retained message there to remove it)`)
      return
    }
    const result = parsePiSettingsResult(payload)
    if (!result) {
      log.warn(`[mqtt] ${link.displayId}: ignored a message on ${PI_SETTINGS_RESULT_TOPIC}: not a settings answer`)
      return
    }
    const resolve = result.request_id === null ? undefined : link.pending.get(result.request_id)
    if (!resolve) return
    link.pending.delete(result.request_id!)
    resolve({ kind: 'answer', result })
  }

  /** A picture the Pi agent took for a snapshot request. Only for whoever asked, so a retained one is ignored, and one nobody here is waiting for is dropped quietly. Never logged or kept: it is a picture of the room. */
  function onPiSnapshot(link: Link, topic: string, payload: string, retained: boolean): void {
    if (retained) {
      log.warn(`[mqtt] ${link.displayId}: ignored the retained message on ${topic} (publish an empty retained message there to remove it)`)
      return
    }
    const snapshot = parsePiSnapshot(payload)
    if (!snapshot) {
      log.warn(`[mqtt] ${link.displayId}: ignored a message on ${PI_CAMERA_SNAPSHOT_TOPIC}: not a snapshot answer`)
      return
    }
    const resolve = link.snapshots.get(snapshot.request_id)
    if (!resolve) return
    link.snapshots.delete(snapshot.request_id)
    resolve({ kind: 'answer', snapshot })
  }

  /** What the Pi agent's light sensor reads. A reading is a measurement and the agent never retains one, so a retained message is someone else's and old news, which must not be taken for the light now. It is ignored with a warning, as a retained press is. An empty message says nothing, and is ignored without a warning. */
  function onIlluminance(link: Link, topic: string, payload: string, retained: boolean): void {
    if (retained) {
      log.warn(`[mqtt] ${link.displayId}: ignored the retained message on ${topic} (publish an empty retained message there to remove it)`)
      return
    }
    if (payload === '') return
    const lux = parseIlluminancePayload(payload)
    if (lux === null) {
      log.warn(`[mqtt] ${link.displayId}: ignored a message: ${illuminancePayloadReason(payload)}`)
      return
    }
    try {
      brightness?.report(link.displayId, lux)
    } catch (error) {
      log.error(`[mqtt] ${link.displayId}: could not act on the light reading: ${describe(error)}`)
    }
  }

  /** A layout chosen in Home Assistant's select, or published by hand: its id or exact name. Retained messages are ignored like every other set topic's, and one that names no layout is warned about and ignored. */
  function onLayout(link: Link, topic: string, payload: string, retained: boolean): void {
    if (retained) {
      log.warn(`[mqtt] ${link.displayId}: ignored the retained message on ${topic} (publish an empty retained message there to remove it)`)
      return
    }
    const parsed = parseLayoutPayload(payload, layoutsNow(link))
    if (!parsed.ok) {
      log.warn(`[mqtt] ${link.displayId}: ignored a message: ${parsed.reason}`)
      return
    }
    try {
      control.applyCommand(link.displayId, parsed.command)
    } catch (error) {
      log.error(`[mqtt] ${link.displayId}: could not apply the command from ${LAYOUT_SET_TOPIC}: ${describe(error)}`)
    }
  }

  /** Shared photos put on the wall from an automation: `OFF`, or the ids to show. Retained messages are ignored like every other set topic's. One that is not a payload the contract allows is warned about and ignored, and so is one naming a photo that is not stored (the photo may have been deleted since the automation was written). */
  function onShared(link: Link, topic: string, payload: string, retained: boolean): void {
    if (retained) {
      log.warn(`[mqtt] ${link.displayId}: ignored the retained message on ${topic} (publish an empty retained message there to remove it)`)
      return
    }
    const parsed = parseSharedPayload(payload)
    if (!parsed.ok) {
      log.warn(`[mqtt] ${link.displayId}: ignored a message: ${parsed.reason}`)
      return
    }
    try {
      control.applyCommand(link.displayId, parsed.command)
    } catch (error) {
      if (error instanceof UnknownSharedPhotoError) {
        log.warn(`[mqtt] ${link.displayId}: ignored a message: ${SHARED_SET_TOPIC}: ${error.message}`)
        return
      }
      log.error(`[mqtt] ${link.displayId}: could not apply the command from ${SHARED_SET_TOPIC}: ${describe(error)}`)
    }
  }

  /** The schedule chosen in Home Assistant's select, or published by hand: a library schedule's id or exact name, or `None`. Retained messages are ignored like every other set topic's, and one that names no schedule is warned about and ignored. */
  function onSchedule(link: Link, topic: string, payload: string, retained: boolean): void {
    if (retained) {
      log.warn(`[mqtt] ${link.displayId}: ignored the retained message on ${topic} (publish an empty retained message there to remove it)`)
      return
    }
    apply(link, parseSchedulePayload(payload, schedulesNow(link)), SCHEDULE_SET_TOPIC)
  }

  /** The pause switch, and the next step button, whose payload is ignored. Retained messages are ignored like every other set topic's. */
  function onScheduleControl(link: Link, topic: string, suffix: string, payload: string, retained: boolean): void {
    if (retained) {
      log.warn(`[mqtt] ${link.displayId}: ignored the retained message on ${topic} (publish an empty retained message there to remove it)`)
      return
    }
    apply(link, suffix === SCHEDULE_NEXT_TOPIC ? { ok: true, command: { type: 'next_step' } } : parseSchedulePausedPayload(payload), suffix)
  }

  /** Applies a parsed message's command, or says why it was ignored. */
  function apply(link: Link, parsed: ReturnType<typeof parseSchedulePayload>, suffix: string): void {
    if (!parsed.ok) {
      log.warn(`[mqtt] ${link.displayId}: ignored a message: ${parsed.reason}`)
      return
    }
    try {
      control.applyCommand(link.displayId, parsed.command)
    } catch (error) {
      log.error(`[mqtt] ${link.displayId}: could not apply the command from ${suffix}: ${describe(error)}`)
    }
  }

  function onMessage(link: Link, topic: string, payload: Buffer, retained: boolean): void {
    if (config.discovery && topic === birthTopic(config.discovery_prefix)) {
      // A retained `online` is old news: the connect that subscribed has just published every config.
      if (!retained && !stopped && link.state === 'connected' && payload.toString('utf8') === BIRTH_ONLINE) {
        log.info(`[mqtt] ${link.displayId}: Home Assistant says it is online, so the discovery configs are published again`)
        publishDiscovery(link)
      }
      return
    }
    if (topic === topicFor(link.displayId, PI_BUTTON_TOPIC)) {
      onButton(link, topic, payload.toString('utf8'), retained)
      return
    }
    if (topic === topicFor(link.displayId, PI_PRESENCE_TOPIC)) {
      onPresence(link, payload.toString('utf8'))
      return
    }
    if (topic === topicFor(link.displayId, PI_PRESENCE_DETAIL_TOPIC)) {
      onPresenceDetail(link, topic, payload.toString('utf8'), retained)
      return
    }
    if (topic === topicFor(link.displayId, PI_CAMERA_STATE_TOPIC)) {
      onCameraState(link, payload.toString('utf8'))
      return
    }
    if (topic === topicFor(link.displayId, PI_ILLUMINANCE_TOPIC)) {
      onIlluminance(link, topic, payload.toString('utf8'), retained)
      return
    }
    if (topic === topicFor(link.displayId, PI_SCREEN_INPUT_TOPIC)) {
      onScreenInput(link, payload.toString('utf8'))
      return
    }
    if (topic === topicFor(link.displayId, PI_SCREEN_BACKEND_TOPIC)) {
      onScreenBackend(link, payload.toString('utf8'))
      return
    }
    if (topic === topicFor(link.displayId, PI_SETTINGS_STATE_TOPIC)) {
      onPiSettingsState(link, payload.toString('utf8'))
      return
    }
    if (topic === topicFor(link.displayId, PI_SETTINGS_RESULT_TOPIC)) {
      onPiSettingsResult(link, topic, payload.toString('utf8'), retained)
      return
    }
    if (topic === topicFor(link.displayId, PI_CAMERA_SNAPSHOT_TOPIC)) {
      onPiSnapshot(link, topic, payload.toString('utf8'), retained)
      return
    }
    if (topic === topicFor(link.displayId, LAYOUT_SET_TOPIC)) {
      onLayout(link, topic, payload.toString('utf8'), retained)
      return
    }
    if (topic === topicFor(link.displayId, SHARED_SET_TOPIC)) {
      onShared(link, topic, payload.toString('utf8'), retained)
      return
    }
    if (topic === topicFor(link.displayId, SCHEDULE_SET_TOPIC)) {
      onSchedule(link, topic, payload.toString('utf8'), retained)
      return
    }
    for (const suffix of [SCHEDULE_PAUSED_SET_TOPIC, SCHEDULE_NEXT_TOPIC]) {
      if (topic === topicFor(link.displayId, suffix)) {
        onScheduleControl(link, topic, suffix, payload.toString('utf8'), retained)
        return
      }
    }
    const parsedTopic = parseCommandTopic(topic)
    if (!parsedTopic || parsedTopic.displayId !== link.displayId) return
    // A retained command would run again on every connect. Publish it empty to clear it from the broker.
    if (retained) {
      log.warn(`[mqtt] ${link.displayId}: ignored the retained message on ${topic} (publish an empty retained message there to remove it)`)
      return
    }

    const parsed = parseCommandPayload(parsedTopic.suffix, payload.toString('utf8'))
    if (!parsed.ok) {
      log.warn(`[mqtt] ${link.displayId}: ignored a message: ${parsed.reason}`)
      return
    }
    try {
      control.applyCommand(link.displayId, parsed.command)
    } catch (error) {
      log.error(`[mqtt] ${link.displayId}: could not apply the command from ${parsedTopic.suffix}: ${describe(error)}`)
    }
  }

  function open(link: Link): void {
    const clientOptions: IClientOptions = {
      clientId: `${config.client_id}-${link.displayId}`,
      clean: true,
      // MQTT.js would retry every second for ever. Backing off is ours to do (see onClose).
      reconnectPeriod: 0,
      connectTimeout: CONNECT_TIMEOUT_MS,
      // A reconnect starts from nothing: onConnect subscribes and publishes everything again.
      queueQoSZero: false,
      resubscribe: false,
      will: { topic: topicFor(link.displayId, AVAILABILITY_TOPIC), payload: OFFLINE, qos: 1, retain: true },
    }
    if (config.username !== undefined) clientOptions.username = config.username
    if (config.password !== undefined) clientOptions.password = config.password

    let client: MqttLink
    try {
      client = connect(config.url, clientOptions)
    } catch (error) {
      // The URL was validated, so this is not expected. The app runs on without MQTT for this display.
      link.state = 'disconnected'
      link.lastError = describe(error)
      log.error(`[mqtt] ${link.displayId}: could not start the connection: ${link.lastError}`)
      return
    }
    link.client = client

    // These stay attached after stop(): an `error` with no listener would crash the process.
    client.on('connect', () => onConnect(link))
    client.on('close', () => onClose(link))
    client.on('error', (error) => {
      link.lastError = describe(error)
      // Failing to connect is reported once, from `close`. One on a live connection may not close it.
      if (link.state === 'connected' && !stopped) log.warn(`[mqtt] ${link.displayId}: connection error: ${link.lastError}`)
    })
    client.on('message', (topic, payload, packet) => onMessage(link, topic, payload, packet.retain))
  }

  for (const link of links) open(link)

  const unsubscribe = bus.on('state.updated', ({ displayId, state }) => {
    const link = links.find(candidate => candidate.displayId === displayId)
    if (!link) return
    publishState(link)
    // The remote's "until" changes which schedule the screen timetable is of.
    if (JSON.stringify(state.schedule_until) !== link.timetableUntil) publishTimetable(link)
  })
  // A sync changes `last_sync/state` and nothing else, so nothing else would tell the bridge.
  const unsubscribeSync = bus.on('sync.succeeded', () => links.forEach(publishState))
  // A new resolution, or midnight, changes `special_day/state` and `special_day/attributes` and nothing else.
  const unsubscribeSpecialDays = bus.on('special_days.updated', () => links.forEach(publishState))
  // A special day that moved can move a special-day override's screen-off windows.
  const unsubscribeSpecialDaysChanged = bus.on('special_days.changed', () => links.forEach((link) => {
    // A scene's name is what the Schedule step sensor shows during a scene step.
    publishState(link)
    publishTimetable(link)
  }))
  // The Layout select's options are the layout names, so the configs go out again, and the state with them: a layout may have been renamed or deleted.
  const unsubscribeLayouts = bus.on('layouts.updated', () => {
    if (stopped) return
    for (const link of links) {
      if (link.state === 'connected' && config.discovery) publishDiscovery(link)
      publishState(link)
    }
  })
  // The Schedule select's options are the schedule names, so the configs go out again, and the state and the timetable with them: a schedule may have been renamed, edited or deleted.
  const unsubscribeSchedules = bus.on('schedules.updated', () => {
    if (stopped) return
    for (const link of links) {
      if (link.state === 'connected' && config.discovery) publishDiscovery(link)
      publishState(link)
      publishTimetable(link)
    }
  })
  // The display's `schedule` preference is a setting, so a save may have chosen another one (and the shared settings can't change it, but cost nothing to check).
  const unsubscribeSettings = bus.on('settings.updated', ({ displayIds, shared }) => {
    if (stopped) return
    for (const link of links) {
      if (!shared && !displayIds.includes(link.displayId)) continue
      publishState(link)
      publishTimetable(link)
    }
  })
  // Someone asked for the Pi agent's camera to be switched (the remote, or a trigger).
  const unsubscribeCamera = bus.on('presence_camera.set', ({ displayId, on }) => {
    if (!setCamera(displayId, on)) log.warn(`[mqtt] ${displayId}: could not switch the camera ${on ? 'on' : 'off'}: MQTT is not connected`)
  })
  // Someone asked for the Pi's screen to show a console login or the kiosk (the remote, or a trigger).
  const unsubscribeKiosk = bus.on('kiosk.set', ({ displayId, mode }) => {
    if (!setKiosk(displayId, mode)) log.warn(`[mqtt] ${displayId}: could not ask the Pi for the ${mode}: MQTT is not connected`)
  })
  // Someone asked for the monitor to be switched to the Pi's input (the remote, Home Assistant, a trigger, or a camera going up).
  const unsubscribeWall = bus.on('wall.show', ({ displayId }) => {
    // A display with a monitor block is switched through Home Assistant (the monitor plugin), not by the Pi agent.
    if (links.find(link => link.displayId === displayId)?.monitor) return
    if (!showWall(displayId)) log.warn(`[mqtt] ${displayId}: could not switch the monitor to the wall: MQTT is not connected`)
  })
  // The timetable looks `TIMETABLE_DAYS` ahead from when it was made, so it is made again every day at 03:00 in the display time zone.
  let timetableTimer: ReturnType<typeof setTimeout> | undefined
  function planTimetable(): void {
    if (stopped) return
    timetableTimer = setTimeout(() => {
      links.forEach(link => publishTimetable(link, true))
      planTimetable()
    }, msUntilNextRefresh(now(), timeZone))
    timetableTimer.unref()
  }
  planTimetable()
  const recheck = setInterval(() => links.forEach(publishState), RECHECK_MS)
  recheck.unref()

  function isConnected(displayId: string): boolean {
    return !stopped && links.some(link => link.displayId === displayId && link.state === 'connected')
  }

  function setCamera(displayId: string, on: boolean): boolean {
    const link = links.find(candidate => candidate.displayId === displayId)
    if (!link || !isConnected(displayId)) return false
    // Not retained: a request replayed after the agent or the broker restarts would undo what someone chose at the wall.
    send(link, topicFor(displayId, PI_CAMERA_SET_TOPIC), PI_CAMERA_SET_TOPIC, cameraSetPayload(on), undefined, false)
    log.info(`[mqtt] ${displayId}: asked the Pi agent to switch the camera ${on ? 'on' : 'off'}`)
    return true
  }

  function setKiosk(displayId: string, mode: 'console' | 'kiosk'): boolean {
    const link = links.find(candidate => candidate.displayId === displayId)
    if (!link || !isConnected(displayId)) return false
    // Not retained: a request replayed after the agent or the broker restarts would take the wall away from whoever is using it.
    send(link, topicFor(displayId, PI_KIOSK_SET_TOPIC), PI_KIOSK_SET_TOPIC, mode, undefined, false)
    log.info(`[mqtt] ${displayId}: asked the Pi for the ${mode}`)
    return true
  }

  function showWall(displayId: string): boolean {
    const link = links.find(candidate => candidate.displayId === displayId)
    if (!link || !isConnected(displayId)) return false
    // Not retained, and not through `link.published`: the retained `on` or `off` must stay on the broker, and a retained WALL would make an agent that starts later take the input.
    send(link, topicFor(displayId, PI_SCREEN_TOPIC), PI_SCREEN_TOPIC, PI_SCREEN_WALL_PAYLOAD, undefined, false)
    log.info(`[mqtt] ${displayId}: asked the Pi agent to switch the monitor to the wall`)
    return true
  }

  /** Sends a request to the Pi agent (not retained: a replayed change would undo a later one, a replayed restart would restart it again) and waits for the answer with its request id. */
  function askPi(displayId: string, suffix: string, body: Record<string, unknown>, what: string): Promise<PiSettingsOutcome> {
    const link = links.find(candidate => candidate.displayId === displayId)
    if (!link || !isConnected(displayId)) return Promise.resolve({ kind: 'offline' })
    const requestId = randomUUID()
    return new Promise((resolve) => {
      const timer = setTimeout(() => {
        link.pending.delete(requestId)
        log.warn(`[mqtt] ${displayId}: the Pi agent did not answer the request to ${what} within ${PI_SETTINGS_WAIT_MS / 1000} s`)
        resolve({ kind: 'timeout' })
      }, PI_SETTINGS_WAIT_MS)
      timer.unref?.()
      link.pending.set(requestId, (outcome) => {
        clearTimeout(timer)
        resolve(outcome)
      })
      send(link, topicFor(displayId, suffix), suffix, JSON.stringify({ request_id: requestId, ...body }), undefined, false)
      log.info(`[mqtt] ${displayId}: asked the Pi agent to ${what}`)
    })
  }

  function changePiSettings(displayId: string, change: PiSettingsChange): Promise<PiSettingsOutcome> {
    const paths = [...Object.keys(change.changes), ...change.reset]
    return askPi(displayId, PI_SETTINGS_SET_TOPIC, { base_revision: change.base_revision, changes: change.changes, reset: change.reset }, `change ${paths.join(', ')}`)
  }

  function restartPiAgent(displayId: string): Promise<PiSettingsOutcome> {
    return askPi(displayId, PI_AGENT_RESTART_TOPIC, {}, 'restart')
  }

  function piSnapshot(displayId: string, input: string): Promise<PiSnapshotOutcome> {
    const link = links.find(candidate => candidate.displayId === displayId)
    if (!link || !isConnected(displayId)) return Promise.resolve({ kind: 'offline' })
    const requestId = randomUUID()
    return new Promise((resolve) => {
      const timer = setTimeout(() => {
        link.snapshots.delete(requestId)
        log.warn(`[mqtt] ${displayId}: the Pi agent did not send the camera snapshot within ${PI_SETTINGS_WAIT_MS / 1000} s`)
        resolve({ kind: 'timeout' })
      }, PI_SETTINGS_WAIT_MS)
      timer.unref?.()
      link.snapshots.set(requestId, (outcome) => {
        clearTimeout(timer)
        resolve(outcome)
      })
      // Not retained: a replayed request would take a picture nobody asked for.
      send(link, topicFor(displayId, PI_CAMERA_SNAPSHOT_GET_TOPIC), PI_CAMERA_SNAPSHOT_GET_TOPIC, JSON.stringify({ request_id: requestId, input }), undefined, false)
      log.info(`[mqtt] ${displayId}: asked the Pi agent for a camera snapshot`)
    })
  }

  /** Resolves when `start`'s callback is called, or after `STOP_WAIT_MS`, whichever is first. */
  function within(start: (done: () => void) => void): Promise<void> {
    return new Promise((resolve) => {
      const timer = setTimeout(resolve, STOP_WAIT_MS)
      start(() => {
        clearTimeout(timer)
        resolve()
      })
    })
  }

  async function close(link: Link): Promise<void> {
    clearTimeout(link.retry)
    link.retry = undefined
    const client = link.client
    link.state = 'disconnected'
    if (!client) return

    try {
      // A clean disconnect doesn't fire the last will, so say it ourselves.
      if (client.connected) await within(done => client.publish(topicFor(link.displayId, AVAILABILITY_TOPIC), OFFLINE, { qos: 1, retain: true }, done))
      // With no connection there is nothing to say goodbye to.
      await within(done => client.end(!client.connected, done))
    } catch (error) {
      log.error(`[mqtt] ${link.displayId}: could not disconnect cleanly: ${describe(error)}`)
    }
    // Whatever is left (a broker that stopped answering) must not keep the process alive.
    client.stream?.destroy()
  }

  return {
    status: () => links.map(({ displayId, state, lastError, screenBackend }) => ({ displayId, state, lastError, screenBackend })),

    republishDiscovery() {
      if (!config.discovery || stopped) return []
      const connected = links.filter(link => link.state === 'connected')
      for (const link of connected) publishDiscovery(link)
      log.info(connected.length > 0
        ? `[mqtt] the discovery configs were published again for ${connected.map(link => link.displayId).join(', ')}, as asked`
        : '[mqtt] asked to publish the discovery configs again, but no display is connected')
      return connected.map(link => link.displayId)
    },

    presence(displayId) {
      const link = links.find(candidate => candidate.displayId === displayId)
      if (!link) return NO_PRESENCE
      return {
        present: link.present,
        camera: link.camera,
        detail: link.detail ? presenceDetailStatus(link.detail.detail, (now().getTime() - link.detail.receivedAt) / 1000) : null,
      }
    },

    isConnected,

    setCamera,

    showWall,

    setKiosk,

    piSettings(displayId) {
      const link = links.find(candidate => candidate.displayId === displayId)
      if (!link) return NO_PI_SETTINGS
      return { connected: isConnected(displayId), state: link.piSettings }
    },

    changePiSettings,

    restartPiAgent,

    piSnapshot,

    stop() {
      stopping ??= (async () => {
        // Before anything is awaited, so nothing new is published or retried.
        stopped = true
        unsubscribe()
        unsubscribeSync()
        unsubscribeSpecialDays()
        unsubscribeSpecialDaysChanged()
        unsubscribeLayouts()
        unsubscribeSchedules()
        unsubscribeSettings()
        clearTimeout(timetableTimer)
        unsubscribeCamera()
        unsubscribeKiosk()
        unsubscribeWall()
        clearInterval(recheck)
        for (const link of links) {
          for (const resolve of link.pending.values()) resolve({ kind: 'offline' })
          link.pending.clear()
          for (const resolve of link.snapshots.values()) resolve({ kind: 'offline' })
          link.snapshots.clear()
        }
        await Promise.all(links.map(close))
      })()
      return stopping
    },
  }
}
