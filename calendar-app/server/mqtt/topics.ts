import { commandSchema, currentMonth, currentWeek, MONITOR_INPUTS } from '../../shared/display'
import type { Command, DisplayState, MonitorInput } from '../../shared/display'
import type { LayoutSummary } from '../../shared/layouts'
import { choiceIdOf, layoutChoices, showLayoutCommand } from '../../shared/premade-layouts'
import { presenceDetailSchema } from '../../shared/presence'
import type { PresenceDetail } from '../../shared/presence'
import type { Schedule, ScreenOffWindow } from '../../shared/schedules'

// The topics the app uses and what their payloads mean (architecture §7.3).
// Pure: no I/O. contracts/mqtt.json is the same table for other programs, and
// test/unit/mqtt/contract.test.ts holds the two together. Every payload is
// UTF-8 text.

export const TOPIC_ROOT = 'wallcal'

/** Topics the app subscribes to, under `wallcal/<display_id>/`. */
export const COMMAND_TOPICS = [
  'view/set',
  'month/set',
  'week/set',
  'screen/set',
  'photo_source/set',
  'brightness/set',
  'auto_presence/set',
  'auto_brightness/set',
  'overlay/set',
  'photo/next',
  'refresh',
  'show_wall',
] as const
export type CommandTopic = (typeof COMMAND_TOPICS)[number]

/** Topics the app publishes the state on, retained. */
export const STATE_TOPICS = [
  'view/state',
  'month/state',
  'week/state',
  'screen/state',
  'photo_source/state',
  'brightness/state',
  'auto_presence/state',
  'auto_brightness/state',
  'overlay/state',
] as const
export type StateTopic = (typeof STATE_TOPICS)[number]

/** When the last calendar sync finished. Retained, but not one of `STATE_TOPICS`: those are the display's settings, each paired with a command topic, and this is a fact about the app. */
export const LAST_SYNC_TOPIC = 'last_sync/state'

/** Whether the monitor is showing the wall: `wall`, `other` (one of its own apps, a cast) or `unknown` when nothing has said. Retained, and a fact the app reports like `LAST_SYNC_TOPIC`, so not one of `STATE_TOPICS`: it has no command topic of its own (`show_wall` is the command). Home Assistant's "Showing the wall" binary sensor reads it. */
export const MONITOR_INPUT_TOPIC = 'monitor_input/state'

/** What `monitor_input/state` carries when the monitor's input is not known. */
export const MONITOR_INPUT_UNKNOWN = 'unknown'

/** Today's special day name, or empty when there is none. Retained, and a fact about the app like `LAST_SYNC_TOPIC`, so not one of `STATE_TOPICS`. */
export const SPECIAL_DAY_TOPIC = 'special_day/state'

/** The attributes of the special day sensor (PR S.5): a JSON object with the name of the person today's special day is linked to, or null. Retained, and the sensor's `json_attributes_topic`. */
export const SPECIAL_DAY_ATTRIBUTES_TOPIC = 'special_day/attributes'

/** Which layout to show, pre-made or the user's own: its exact name, which is what Home Assistant's select sends, or its id (a pre-made one's is its view, `month`). Not one of `COMMAND_TOPICS`: the payload only means something with the layouts at hand (`parseLayoutPayload`), so `parseCommandPayload` can't read it. */
export const LAYOUT_SET_TOPIC = 'layout/set'

/** The name of the layout the display shows, pre-made or the user's own, or empty for one that has gone. Retained, and not one of `STATE_TOPICS` for the same reason as `LAYOUT_SET_TOPIC`: it needs the layouts to be told. */
export const LAYOUT_STATE_TOPIC = 'layout/state'

/** Puts shared photos on the wall (PR W.1): `OFF` ends the share, and a JSON object `{"photos": [ids], "minutes"?, "wake"?}` (or a bare array of ids) shows them. Not one of `COMMAND_TOPICS` for the same reason as `LAYOUT_SET_TOPIC`: the payload is more than `parseCommandPayload`'s one value, and `OFF` is a different command from the JSON. Uploading a picture stays HTTP only. */
export const SHARED_SET_TOPIC = 'shared/set'

/** `ON` while a share holds the wall, `OFF` otherwise. Retained, and a fact about the display like `LAYOUT_STATE_TOPIC`, so not one of `STATE_TOPICS`: `shared/set` is not the same payload as the state. Home Assistant's "Shared photo" binary sensor reads it. */
export const SHARED_STATE_TOPIC = 'shared/state'

/** What the Pi agent should make the panel: `on` or `off`. It is for the agent, so it is under `pi/` (the topic the agent subscribes to), and retained so an agent that starts later still gets the last request. Not one of `STATE_TOPICS`: those are the display's settings, each paired with a command topic, and this is the same `screen` setting told to the panel. */
export const PI_SCREEN_TOPIC = 'pi/screen/set'

/** Which input the monitor is showing, as the Pi agent says it: `wall` or `other`. It is under `pi/` like the others, and a state, so retained: the app takes a retained message, and an empty one (the retained value cleared) means the input is not known. The agent only publishes it where the monitor announces switching away, so it may never come. */
export const PI_SCREEN_INPUT_TOPIC = 'pi/screen/input'

/** Which back end the Pi agent switches the panel with: `black`, `cec` or `output`. The agent says it on every connect, so it is a retained state, and an empty message (the retained value cleared) means it is not known. The settings page warns when it is `cec` and the display's `monitor.power` is on. */
export const PI_SCREEN_BACKEND_TOPIC = 'pi/screen/backend'

/** The back ends the agent can report on `pi/screen/backend`. */
export const SCREEN_BACKENDS = ['black', 'cec', 'output'] as const
export type ScreenBackend = typeof SCREEN_BACKENDS[number]

/** Who switches the monitor's power, as the app tells the Pi agent: `homeassistant` when the display's `monitor.power` is on, `agent` otherwise. The app publishes it, retained, on every connect. The agent only uses it to warn that `cec` and Home Assistant would both switch the power. */
export const PI_SCREEN_ROUTE_TOPIC = 'pi/screen/route'

/** What `pi/screen/set` carries to switch the monitor to the Pi's input (Show the wall). Sent without retain, so the retained `on` or `off` stays on the broker. */
export const PI_SCREEN_WALL_PAYLOAD = 'WALL'

/** A press of the physical button, as the Pi agent classifies it. The app subscribes to it (it is under `pi/`, like `pi/screen/set`), but it is not a command topic: the payload is a gesture, and the `button:` config decides what it does. Not retained, so a press is never replayed. */
export const PI_BUTTON_TOPIC = 'pi/button'

/** What `pi/button` can carry. */
export const BUTTON_GESTURES = ['single', 'double', 'long'] as const
export type ButtonGesture = (typeof BUTTON_GESTURES)[number]

/** Whether the Pi agent's mmWave sensor sees someone: `ON` or `OFF`. Under `pi/` like the button, and not a command topic: the `policies.auto_presence` rules decide what it does. Unlike a button press it is a state, so it is retained, and the retained value is how the app learns the current one when it connects. */
export const PI_PRESENCE_TOPIC = 'pi/presence'

/** Why the Pi agent's presence answer is what it is (presence-sensing-plan §6): a JSON object with the combined state, the mode, a reason and each input's own reading. Under `pi/` like `pi/presence`, and not a command topic: the app only shows it (the Displays tab and the remote). Not retained, because a detail replayed to a late subscriber is old news; the agent sends one when it changes and at least every 30 seconds. */
export const PI_PRESENCE_DETAIL_TOPIC = 'pi/presence/detail'

/** The camera switch the Pi agent reports: `ON` when the camera is allowed to run, `OFF` when it has been switched off. Retained, so the app learns it at once when it connects. It is the saved choice and not whether the device is open right now. Only published when a camera input is configured. */
export const PI_CAMERA_STATE_TOPIC = 'pi/camera/state'

/** Switches the Pi agent's camera on or off, `ON` or `OFF`. For the agent, so under `pi/`. Not retained, because a request replayed after a restart of the agent or the broker would undo what someone chose at the wall. Home Assistant's Camera switch sends it too. */
export const PI_CAMERA_SET_TOPIC = 'pi/camera/set'

/** Asks the Pi agent for one small picture from a camera input, as JSON with a `request_id` and the `input`, to draw the motion mask on (issue 219). Sent only when someone presses the settings page's snapshot button. Not retained: a replayed request would take a picture nobody asked for. The agent answers on `PI_CAMERA_SNAPSHOT_TOPIC`. */
export const PI_CAMERA_SNAPSHOT_GET_TOPIC = 'pi/camera/snapshot/get'

/** The Pi agent's answer to a snapshot request: the picture as base64 JPEG, or why there is none. Not retained, so the picture is never kept on the broker. */
export const PI_CAMERA_SNAPSHOT_TOPIC = 'pi/camera/snapshot'

/** Switches the Pi's own screen between a command-line login (`console`) and the kiosk (`kiosk`). For the agent, which hands it to the kiosk's control on the Pi, so under `pi/`. Not retained, because a request replayed after a restart of the agent or the broker would take the wall away from whoever is using it. */
export const PI_KIOSK_SET_TOPIC = 'pi/kiosk/set'

/** The Pi agent's settings that the app can change (issue 219): every allowed setting's value, where it came from, and the overrides the app set, as JSON. Retained, so the app sees them as soon as it connects. */
export const PI_SETTINGS_STATE_TOPIC = 'pi/settings/state'

/** Asks the Pi agent to change or reset some of its settings, as JSON with a `request_id`, the `base_revision` it was shown and the `changes`. Not retained: a replayed change would undo a later one. The agent answers on `PI_SETTINGS_RESULT_TOPIC`. */
export const PI_SETTINGS_SET_TOPIC = 'pi/settings/set'

/** The Pi agent's answer to a settings request, matched by `request_id`. Not retained: it is only for whoever asked. */
export const PI_SETTINGS_RESULT_TOPIC = 'pi/settings/result'

/** Asks the Pi agent to restart itself, as JSON with a `request_id`. Not retained, so a broker restart doesn't restart the agent again. */
export const PI_AGENT_RESTART_TOPIC = 'pi/agent/restart'

/** How bright the room is, in lux, from the Pi agent's light sensor: a non-negative number as text, such as `12.5`. Under `pi/` like the button and presence, and not a command topic: the `policies.auto_brightness` rules decide what it does. A reading is a measurement, so it is not retained: one replayed to a late subscriber is stale, and worse than none. The agent sends one when the light changes and at least every 30 seconds. */
export const PI_ILLUMINANCE_TOPIC = 'pi/illuminance'

/** Which library schedule the display runs (docs/schedules-plan.md §3): the schedule's id or exact name, which is what Home Assistant's select sends, or `None` (or empty) for none. Not one of `COMMAND_TOPICS`: the payload only means something with the library at hand (`parseSchedulePayload`), like `LAYOUT_SET_TOPIC`. */
export const SCHEDULE_SET_TOPIC = 'schedule/set'

/** The name of the schedule the display runs, or empty when it runs none (or one that has gone). Retained, and not one of `STATE_TOPICS` for the same reason as `SCHEDULE_SET_TOPIC`: it needs the library to be told. */
export const SCHEDULE_STATE_TOPIC = 'schedule/state'

/** Pauses (`ON`, until the next entry) or resumes (`OFF`) the display's schedule. */
export const SCHEDULE_PAUSED_SET_TOPIC = 'schedule/paused/set'

/** `ON` while the schedule is paused (by hand or by the night view), `OFF` otherwise. Retained. */
export const SCHEDULE_PAUSED_STATE_TOPIC = 'schedule/paused/state'

/** Skips to the schedule's next step. Any payload does it, as `show_wall`'s does. */
export const SCHEDULE_NEXT_TOPIC = 'schedule/next/set'

/** The name of the date override in charge of the schedule's entry now (PR P.9, "Christmas Day"), or empty when the week's entries are, or there is no schedule. Retained, and not one of `STATE_TOPICS` for the same reason as `SCHEDULE_STATE_TOPIC`: it needs the library to be told. Home Assistant's Schedule override sensor reads it. */
export const SCHEDULE_OVERRIDE_TOPIC = 'schedule/override/state'

/** What the schedule has on the wall now: the step's view (a custom layout by its name), `Screen off`, `Paused`, or empty. Retained. */
export const SCHEDULE_STEP_TOPIC = 'schedule/step/state'

/** What `schedule/step/state` carries while a screen-off entry is in force. */
export const SCHEDULE_STEP_SCREEN_OFF = 'Screen off'

/** What `schedule/step/state` carries while the schedule is paused. */
export const SCHEDULE_STEP_PAUSED = 'Paused'

/** What Home Assistant's Schedule select calls running no schedule. */
export const SCHEDULE_NONE = 'None'

/** The screen-off windows the Pi agent should keep (docs/schedules-plan.md §4.3): a JSON object `{ windows: [{ start, end, wake_on_presence }], generated_at }`. It is for the agent, so under `pi/`, and retained so an agent that starts later has it. */
export const PI_SCREEN_SCHEDULE_TOPIC = 'pi/screen/schedule'

/** Until when the app ignores what the Pi agent's camera says about presence (quiet hours, a schedule's screen-off window), so that the agent can close the camera: a JSON object `{ until, light_used }`. Under `pi/` because it is for the agent, and retained so an agent that starts later has it. The end is in it, so an agent that loses the app opens the camera again on time. */
export const PI_CAMERA_IGNORED_TOPIC = 'pi/camera/ignored'

/** `online` while connected. The broker publishes `offline` if the app dies (the last will). */
export const AVAILABILITY_TOPIC = 'availability'
export const ONLINE = 'online'
export const OFFLINE = 'offline'

/** `wallcal/hallway` */
export function displayBase(displayId: string): string {
  return `${TOPIC_ROOT}/${displayId}`
}

/** `wallcal/hallway/view/set` */
export function topicFor(displayId: string, suffix: string): string {
  return `${displayBase(displayId)}/${suffix}`
}

/** The display id and command suffix of a full topic, or null if it isn't one of the app's command topics. */
export function parseCommandTopic(topic: string): { displayId: string, suffix: CommandTopic } | null {
  const [root, displayId, ...rest] = topic.split('/')
  if (root !== TOPIC_ROOT || !displayId) return null
  const suffix = rest.join('/')
  return isCommandTopic(suffix) ? { displayId, suffix } : null
}

function isCommandTopic(suffix: string): suffix is CommandTopic {
  return (COMMAND_TOPICS as readonly string[]).includes(suffix)
}

export type ParsedMessage = { ok: true, command: Command } | { ok: false, reason: string }

const QUOTE_LIMIT = 60
const ISSUE_LIMIT = 100

/** The payload as a short JSON string, so a stray newline or control character can't spread over the log. */
function quote(payload: string): string {
  const clipped = payload.length > QUOTE_LIMIT ? `${payload.slice(0, QUOTE_LIMIT)}…` : payload
  return JSON.stringify(clipped)
}

/** A schema message can repeat the payload (an unknown key, say), so it is cut short too. */
function clip(message: string): string {
  return message.length > ISSUE_LIMIT ? `${message.slice(0, ISSUE_LIMIT)}…` : message
}

/** A whole number as a command carries it: no sign, no leading zeros, and `.0` allowed because HA number entities send `50.0`. */
const WHOLE_NUMBER = /^(0|[1-9]\d*)(\.0+)?$/

type Candidate = { command: unknown } | { error: string }

const ON_OFF = { ON: true, OFF: false } as const

function onOff(payload: string, field: 'auto_presence' | 'auto_brightness'): Candidate {
  if (payload !== 'ON' && payload !== 'OFF') return { error: 'must be ON or OFF' }
  return { command: { type: `set_${field}`, [field]: ON_OFF[payload] } }
}

/** What the payload asks for, before `commandSchema` checks it. Values are passed on as they are, so the schema's own message names what is wrong. */
function candidateFor(suffix: CommandTopic, payload: string): Candidate {
  switch (suffix) {
    case 'view/set': return { command: payload === 'next' ? { type: 'next_view' } : { type: 'set_view', view: payload } }
    case 'month/set': return { command: { type: 'set_month', month: payload } }
    case 'week/set': return { command: { type: 'set_week', week: payload } }
    case 'screen/set': return { command: { type: 'set_screen', screen: payload } }
    case 'photo_source/set': return { command: { type: 'set_photo_source', photo_source: payload } }
    case 'brightness/set':
      return WHOLE_NUMBER.test(payload)
        ? { command: { type: 'set_brightness', brightness: Number(payload) } }
        : { error: 'must be a whole number from 0 to 100' }
    case 'auto_presence/set': return onOff(payload, 'auto_presence')
    case 'auto_brightness/set': return onOff(payload, 'auto_brightness')
    case 'overlay/set': return overlayCandidate(payload)
    case 'photo/next': return { command: { type: 'photo_next' } }
    case 'refresh': return { command: { type: 'refresh' } }
    // The payload is ignored, like the refresh's.
    case 'show_wall': return { command: { type: 'show_wall' } }
  }
}

function overlayCandidate(payload: string): Candidate {
  // Empty clears the overlay, so a retained message can be wiped by publishing nothing.
  if (payload.trim() === '') return { command: { type: 'set_overlay', overlay: null } }
  let json: unknown
  try {
    json = JSON.parse(payload)
  } catch {
    return { error: 'must be JSON like {"text":"Bins out tonight"}, or empty to clear' }
  }
  // `null` is valid JSON but not what the contract allows. Clearing is the empty payload.
  if (typeof json !== 'object' || json === null || Array.isArray(json)) return { error: 'must be a JSON object, or empty to clear' }
  return { command: { type: 'set_overlay', overlay: json } }
}

/** The warning reason for a `pi/button` payload that is not a gesture: names the topic and quotes at most 60 characters of the payload, like `parseCommandPayload`'s. */
export function buttonPayloadReason(payload: string): string {
  return `${PI_BUTTON_TOPIC}: must be single, double or long (got ${quote(payload)})`
}

/** The warning reason for a `pi/presence` payload that is not `ON` or `OFF`: names the topic and quotes at most 60 characters of the payload, like the button's. */
export function presencePayloadReason(payload: string): string {
  return `${PI_PRESENCE_TOPIC}: must be ON or OFF (got ${quote(payload)})`
}

/** The warning reason for a `pi/presence/detail` payload that is not a detail the contract allows: names the topic and quotes at most 60 characters of the payload, like the button's. */
export function presenceDetailPayloadReason(payload: string): string {
  return `${PI_PRESENCE_DETAIL_TOPIC}: must be a JSON object as the contract describes (got ${quote(payload)})`
}

/** The warning reason for a `pi/camera/state` payload that is not `ON` or `OFF`: names the topic and quotes at most 60 characters of the payload, like the button's. */
export function cameraStatePayloadReason(payload: string): string {
  return `${PI_CAMERA_STATE_TOPIC}: must be ON or OFF (got ${quote(payload)})`
}

/** The warning reason for a `pi/illuminance` payload that is not a number of lux: names the topic and quotes at most 60 characters of the payload, like the button's. */
export function illuminancePayloadReason(payload: string): string {
  return `${PI_ILLUMINANCE_TOPIC}: must be a number of lux such as 12.5 (got ${quote(payload)})`
}

/** The warning reason for a `pi/screen/input` payload that is not `wall` or `other`: names the topic and quotes at most 60 characters of the payload, like the button's. */
export function screenInputPayloadReason(payload: string): string {
  return `${PI_SCREEN_INPUT_TOPIC}: must be wall or other (got ${quote(payload)})`
}

/** The warning reason for a `pi/screen/backend` payload that is not `black`, `cec` or `output`: names the topic and quotes at most 60 characters of the payload, like the button's. */
export function screenBackendPayloadReason(payload: string): string {
  return `${PI_SCREEN_BACKEND_TOPIC}: must be black, cec or output (got ${quote(payload)})`
}

/** Turns a command topic's payload into a Command, validated with commandSchema. `reason` is safe to log: it names the topic and the fault, and quotes at most 60 characters of the payload. */
export function parseCommandPayload(suffix: CommandTopic, payload: string): ParsedMessage {
  const candidate = candidateFor(suffix, payload)
  if ('error' in candidate) return { ok: false, reason: `${suffix}: ${candidate.error} (got ${quote(payload)})` }

  const parsed = commandSchema.safeParse(candidate.command)
  if (!parsed.success) {
    const issue = parsed.error.issues[0]!
    // The first path segment is the command's own field, which the topic already names.
    const where = issue.path.slice(1).join('.')
    return { ok: false, reason: `${suffix}: ${where ? `${where} ` : ''}${clip(issue.message)} (got ${quote(payload)})` }
  }
  return { ok: true, command: parsed.data }
}

/** Turns a `layout/set` payload into a `set_layout` command. The payload is a layout's exact name or its id, looked up in `layouts`; a name is tried first, as the select in Home Assistant sends one. `reason` is safe to log, like `parseCommandPayload`'s. */
export function parseLayoutPayload(payload: string, layouts: readonly LayoutSummary[]): ParsedMessage {
  const choices = layoutChoices(layouts)
  // A user's own layout may have the id `month` too, and had it first.
  const found = choices.find(choice => choice.name === payload) ?? choices.find(choice => choice.layout === payload) ?? choices.find(choice => choice.layout === null && choice.view === payload)
  if (!found) return { ok: false, reason: `${LAYOUT_SET_TOPIC}: must be the id or exact name of a layout (got ${quote(payload)})` }
  return { ok: true, command: showLayoutCommand(found.id) }
}

/** Turns a `shared/set` payload into a command: `OFF` is `end_shared`, and a JSON object with `photos` (and optionally `minutes` and `wake`), or a bare array of photo ids, is `show_shared`, checked with `commandSchema`. `reason` is safe to log, like `parseCommandPayload`'s. */
export function parseSharedPayload(payload: string): ParsedMessage {
  if (payload === 'OFF') return { ok: true, command: { type: 'end_shared' } }
  const hint = `${SHARED_SET_TOPIC}: must be OFF, a JSON array of photo ids, or a JSON object like {"photos":["<id>"],"minutes":5}`
  let json: unknown
  try {
    json = JSON.parse(payload)
  } catch {
    return { ok: false, reason: `${hint} (got ${quote(payload)})` }
  }
  const body = Array.isArray(json) ? { photos: json } : json
  if (typeof body !== 'object' || body === null) return { ok: false, reason: `${hint} (got ${quote(payload)})` }
  const parsed = commandSchema.safeParse({ ...body, type: 'show_shared' })
  if (!parsed.success) {
    const issue = parsed.error.issues[0]!
    const where = issue.path.join('.')
    return { ok: false, reason: `${SHARED_SET_TOPIC}: ${where ? `${where} ` : ''}${clip(issue.message)} (got ${quote(payload)})` }
  }
  return { ok: true, command: parsed.data }
}

/** Turns a `schedule/set` payload into a `set_schedule` command. The payload is a library schedule's exact name or its id, looked up in `schedules` (a name first, as the select in Home Assistant sends one), or `None` or empty for none. `reason` is safe to log, like `parseCommandPayload`'s. */
export function parseSchedulePayload(payload: string, schedules: readonly Pick<Schedule, 'id' | 'name'>[]): ParsedMessage {
  if (payload.trim() === '' || payload === SCHEDULE_NONE) return { ok: true, command: { type: 'set_schedule', schedule: null } }
  const found = schedules.find(schedule => schedule.name === payload) ?? schedules.find(schedule => schedule.id === payload)
  if (!found) return { ok: false, reason: `${SCHEDULE_SET_TOPIC}: must be the id or exact name of a schedule, or ${SCHEDULE_NONE} (got ${quote(payload)})` }
  return { ok: true, command: { type: 'set_schedule', schedule: found.id } }
}

/** Turns a `schedule/paused/set` payload into a command: `ON` pauses until the next entry, `OFF` resumes. Exactly, like the policies' switches. */
export function parseSchedulePausedPayload(payload: string): ParsedMessage {
  if (payload === 'ON') return { ok: true, command: { type: 'pause_schedule', minutes: null } }
  if (payload === 'OFF') return { ok: true, command: { type: 'resume_schedule' } }
  return { ok: false, reason: `${SCHEDULE_PAUSED_SET_TOPIC}: must be ON or OFF (got ${quote(payload)})` }
}

/** The gesture a `pi/button` payload names, or null for anything else. An exact match, like the contract: `Single` and `single ` are not gestures. */
export function parseButtonPayload(payload: string): ButtonGesture | null {
  return (BUTTON_GESTURES as readonly string[]).includes(payload) ? payload as ButtonGesture : null
}

/** Whether a `pi/presence` payload says someone is there (`ON`) or nobody is (`OFF`), or null for anything else. An exact match, like the contract: `on` and `OFF ` are not presences. */
export function parsePresencePayload(payload: string): boolean | null {
  if (payload === 'ON') return true
  if (payload === 'OFF') return false
  return null
}

/** The detail a `pi/presence/detail` payload carries, or null for anything that is not JSON or not a detail as the contract has it (an unknown key, a state that is not ON, OFF or null, no inputs). */
export function parsePresenceDetailPayload(payload: string): PresenceDetail | null {
  let json: unknown
  try {
    json = JSON.parse(payload)
  } catch {
    return null
  }
  const parsed = presenceDetailSchema.safeParse(json)
  return parsed.success ? parsed.data : null
}

/** Whether a `pi/camera/state` payload says the camera is allowed to run (`on`) or has been switched off (`off`), or null for anything else. An exact match, like the contract: `on` and `OFF ` are not states. */
export function parseCameraStatePayload(payload: string): 'on' | 'off' | null {
  if (payload === 'ON') return 'on'
  if (payload === 'OFF') return 'off'
  return null
}

/** What `pi/camera/set` carries: `ON` to allow the camera to run, `OFF` to switch it off. */
export function cameraSetPayload(on: boolean): 'ON' | 'OFF' {
  return on ? 'ON' : 'OFF'
}

/** The input a `pi/screen/input` payload names, or null for anything else. An exact match, like the contract: `WALL` and `wall ` are not inputs. */
export function parseScreenInputPayload(payload: string): MonitorInput | null {
  return (MONITOR_INPUTS as readonly string[]).includes(payload) ? payload as MonitorInput : null
}

/** The back end a `pi/screen/backend` payload names, or null for anything else. An exact match, like the contract. */
export function parseScreenBackendPayload(payload: string): ScreenBackend | null {
  return (SCREEN_BACKENDS as readonly string[]).includes(payload) ? payload as ScreenBackend : null
}

/** A `pi/illuminance` payload as the contract allows it: a plain decimal number, with no sign, no exponent, no leading zeros and no comma. */
const LUX = /^(0|[1-9]\d*)(\.\d+)?$/

/** The lux a `pi/illuminance` payload carries, or null for anything else. An exact match, like the contract: `-1`, `.5`, `1e3`, `12,5` and ` 5` are not readings. A number too big to be one (it overflows to infinity) is not either. */
export function parseIlluminancePayload(payload: string): number | null {
  if (!LUX.test(payload)) return null
  const lux = Number(payload)
  return Number.isFinite(lux) ? lux : null
}

/** `ON` or `OFF`, as the auto_presence and auto_brightness topics carry a setting. */
export const onOffPayload = (value: boolean): string => value ? 'ON' : 'OFF'

/** Every state topic's payload for `state`. `month/state` is the month the month view shows, so it is the current month in `timeZone` at `now` when nothing is pinned. `week/state` is the first day of the week the week view shows, the current week by the display's `weekStart` when nothing is pinned. `overlay/state` is the overlay's text, or empty when none is shown (it has expired, or been cleared), so Home Assistant's message box empties with it. */
export function statePayloads(state: DisplayState, now: Date, timeZone: string, weekStart: 'monday' | 'sunday'): Record<StateTopic, string> {
  return {
    'view/state': state.view,
    'month/state': state.month ?? currentMonth(now, timeZone),
    'week/state': state.week ?? currentWeek(now, timeZone, weekStart),
    'screen/state': state.screen,
    'photo_source/state': state.photo_source,
    'brightness/state': String(state.brightness),
    'auto_presence/state': onOffPayload(state.auto_presence),
    'auto_brightness/state': onOffPayload(state.auto_brightness),
    'overlay/state': state.overlay?.text ?? '',
  }
}

/** What `schedule/state` carries: the name of the library schedule the display runs (its `schedule` preference, `scheduleId`), empty when there is none or it is no longer in `schedules`. */
export function scheduleStatePayload(scheduleId: string | null, schedules: readonly Pick<Schedule, 'id' | 'name'>[]): string {
  return schedules.find(schedule => schedule.id === scheduleId)?.name ?? ''
}

/** What `schedule/paused/state` carries: `ON` while the schedule is paused, `OFF` otherwise. */
export function schedulePausedPayload(state: Pick<DisplayState, 'schedule'>): string {
  return onOffPayload((state.schedule?.paused_by ?? null) !== null)
}

/** What `schedule/override/state` carries: the name of the override whose entry is in force (the run's `override`, looked up in its schedule), empty for the week's entries, a gap, no schedule, or an override that has gone. */
export function scheduleOverridePayload(state: Pick<DisplayState, 'schedule'>, schedules: readonly Pick<Schedule, 'id' | 'overrides'>[]): string {
  const run = state.schedule
  if (!run || run.override === null) return ''
  return schedules.find(schedule => schedule.id === run.id)?.overrides.find(override => override.id === run.override)?.name ?? ''
}

/** What `schedule/step/state` carries: `Paused` while paused, `Screen off` in a screen-off entry, a playlist step's view (as the View select shows views, and a custom layout by its name, a scene step by the scene's name, or `Scene` if it has gone), or empty in a gap, with no schedule, or when the step can't be found. */
export function scheduleStepPayload(state: Pick<DisplayState, 'schedule'>, schedules: readonly Pick<Schedule, 'id' | 'entries' | 'overrides'>[], layouts: readonly LayoutSummary[], scenes: readonly { id: string, name: string }[] = []): string {
  const run = state.schedule
  if (!run) return ''
  if (run.paused_by !== null) return SCHEDULE_STEP_PAUSED
  if (run.kind === 'screen_off') return SCHEDULE_STEP_SCREEN_OFF
  if (run.kind !== 'playlist' || run.entry === null || run.step === null) return ''
  const found = schedules.find(schedule => schedule.id === run.id)
  const action = (run.override === null ? found?.entries : found?.overrides.find(override => override.id === run.override)?.entries)?.[run.entry]?.action
  const step = action?.type === 'playlist' ? action.steps[run.step] : undefined
  if (!step) return ''
  if (step.view === 'scene') return scenes.find(scene => scene.id === step.scene)?.name ?? 'Scene'
  if (step.view !== 'custom') return step.view
  return layouts.find(layout => layout.id === step.layout)?.name ?? step.view
}

/** What `pi/screen/schedule` carries: the windows as ISO 8601 UTC instants, and when the timetable was made. */
export function piScreenSchedulePayload(windows: readonly ScreenOffWindow[], generatedAt: Date): string {
  return JSON.stringify({
    windows: windows.map(window => ({ start: window.start.toISOString(), end: window.end.toISOString(), wake_on_presence: window.wake_on_presence })),
    generated_at: generatedAt.toISOString(),
  })
}

/** What `pi/camera/ignored` carries: until when presence is ignored, as an ISO 8601 UTC instant, or null while it isn't, and whether the room's light is used (auto brightness is on), which a camera that estimates it stays open for. */
export function piCameraIgnoredPayload(until: Date | null, lightUsed: boolean): string {
  return JSON.stringify({ until: until?.toISOString() ?? null, light_used: lightUsed })
}

/** What `layout/state` carries: the name of the layout the display shows, pre-made or the user's own, empty when it is no longer in `layouts`. */
export function layoutStatePayload(state: Pick<DisplayState, 'view' | 'layout'>, layouts: readonly LayoutSummary[]): string {
  const id = choiceIdOf(state)
  return layoutChoices(layouts).find(choice => choice.id === id)?.name ?? ''
}

/** What `shared/state` carries: `ON` while a share holds the wall, `OFF` otherwise. */
export function sharedStatePayload(state: Pick<DisplayState, 'shared'>): string {
  return onOffPayload(state.shared !== null)
}

/** What `last_sync/state` carries: an ISO 8601 UTC instant, such as `2026-10-28T12:00:00.000Z`. */
export function lastSyncPayload(at: Date): string {
  return at.toISOString()
}

/** What `special_day/state` carries: today's special day name, or empty when there is none. */
export function specialDayPayload(name: string | null): string {
  return name ?? ''
}

/** What `special_day/attributes` carries: `{"person":"Theo"}`, or `{"person":null}` when there is no special day or it is linked to nobody. */
export function specialDayAttributesPayload(person: string | null): string {
  return JSON.stringify({ person })
}

/** What `pi/screen/set` carries: `state.screen` as it is, `on` or `off`. */
export function piScreenPayload(state: DisplayState): string {
  return state.screen
}

/** What `pi/screen/route` carries: `homeassistant` when the display's monitor has `power` on, `agent` otherwise. */
export function piScreenRoutePayload(monitor: { power: boolean } | undefined): string {
  return monitor?.power ? 'homeassistant' : 'agent'
}

/** What `monitor_input/state` carries: `state.monitor_input` as it is, `wall` or `other`, or `unknown` when nothing has said. */
export function monitorInputPayload(state: Pick<DisplayState, 'monitor_input'>): string {
  return state.monitor_input ?? MONITOR_INPUT_UNKNOWN
}
