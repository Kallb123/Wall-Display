import type { PiSettingSource, PiSettingsChange, PiSettingsResult, PiSettingsState } from '../../shared/piSettings'
import { piCameraInput, piInputPath, readPiCameraLight, writePiCameraLight } from '../../shared/piSettings'

// The Pi section of a display's card on the Displays tab (issue 219): what the
// form edits, how it reads the agent's settings and what it sends back. Only
// the camera's light so far; the other settings join it PR by PR.

/** How a setting's source reads under it. */
export function piSourceLabel(source: PiSettingSource | undefined): string {
  if (source === 'remote') return 'Changed here'
  if (source === 'file') return 'From the Pi\'s config file'
  return 'The agent\'s default'
}

/** The camera light part of the form: on or off, and the scale as typed (empty for the default). */
export interface PiCameraLightDraft {
  on: boolean
  scale: string
}

/** The light the camera input has now, as the form starts it, or null without a camera input. */
export function piCameraLightDraft(state: PiSettingsState): PiCameraLightDraft | null {
  const camera = piCameraInput(state)
  if (!camera) return null
  const light = readPiCameraLight(state.values[piInputPath(camera.id, 'light')])
  return { on: light.on, scale: light.on && light.scale !== null ? String(light.scale) : '' }
}

/** What is wrong with the typed scale, or null. The agent checks the range itself. */
export function piScaleProblem(draft: PiCameraLightDraft): string | null {
  if (!draft.on || draft.scale.trim() === '') return null
  const scale = Number(draft.scale)
  return Number.isFinite(scale) && scale > 0 ? null : 'A number above 0, such as 1.3'
}

/** The change to send for the camera's light, or null when the form says what the agent already runs with. A camera's `gain_unity` is kept as it is. */
export function piCameraLightChange(state: PiSettingsState, draft: PiCameraLightDraft): PiSettingsChange | null {
  const camera = piCameraInput(state)
  if (!camera || piScaleProblem(draft) !== null) return null
  const path = piInputPath(camera.id, 'light')
  const now = readPiCameraLight(state.values[path])
  const scale = draft.scale.trim() === '' ? null : Number(draft.scale)
  const gainUnity = now.on ? now.gain_unity : null
  const next = draft.on ? { on: true as const, scale, gain_unity: gainUnity } : { on: false as const }
  const unchanged = now.on === next.on && (!next.on || (now.on && (now.scale ?? 1) === (next.scale ?? 1)))
  if (unchanged) return null
  return { base_revision: state.revision, changes: { [path]: writePiCameraLight(next) }, reset: [] }
}

/** The change that puts the camera's light back to the config file's. */
export function piCameraLightReset(state: PiSettingsState): PiSettingsChange | null {
  const camera = piCameraInput(state)
  if (!camera) return null
  return { base_revision: state.revision, changes: {}, reset: [piInputPath(camera.id, 'light')] }
}

/** How many settings were changed from the app and are in force. */
export function piRemoteCount(state: PiSettingsState): number {
  return Object.values(state.source).filter(source => source === 'remote').length
}

/** What the form says after the agent answered: the outcome line, and the problems it gave, by setting where it named one. */
export function piResultOutcome(result: PiSettingsResult): { tone: 'note' | 'error', text: string, problems: string[] } {
  if (result.ok) {
    return {
      tone: 'note',
      text: result.applied === 'reloading' ? 'Saved. The agent is restarting to use it, which takes a few seconds.' : 'Saved. The agent already runs with that.',
      problems: [],
    }
  }
  return {
    tone: 'error',
    text: 'The Pi agent didn\'t take that',
    problems: result.errors.map(error => error.path ? `${error.path}: ${error.message}` : error.message),
  }
}

// --- Settings shown as plain fields (PR 3 on): numbers, choices and roles ---

/** One setting on the form. `key` is its path after `presence.inputs.<id>.` for an input's, and the whole path otherwise. An empty number is sent as null, which is the agent's default (an input's hold_ms then follows presence.hold_ms). */
export type PiField =
  | { kind: 'number', key: string, label: string, hint: string, integer?: boolean, min?: number, max?: number, above?: number }
  | { kind: 'choice', key: string, label: string, hint: string, options: { value: string, label: string }[] }
  | { kind: 'roles', key: string, label: string, hint: string }
  | { kind: 'boolean', key: string, label: string, hint: string, text: string }
  | { kind: 'window', key: string, label: string, hint: string }

/** A group of fields: the presence settings as a whole, how the inputs are combined, or one input. */
export interface PiGroup {
  id: string
  title: string
  fields: (PiField & { path: string })[]
}

/** A field's value as the form holds it: text for a number or a choice, `true` or `false` as text for a boolean, the ticked roles (null for the agent's default) for roles, and [from, to] as HH:MM for a window (two empty strings for none). */
export type PiDraftValue = string | string[] | null
export type PiDraft = Record<string, PiDraftValue>

export const PI_ROLES = ['trigger', 'confirm', 'hold', 'veto'] as const

const INPUT_TYPE_LABELS: Record<string, string> = {
  gpio: 'GPIO sensor',
  ld2410_uart: 'LD2410 radar',
  ld2420_uart: 'LD2420 radar',
  mqtt: 'MQTT sensor',
  camera: 'Camera',
}

const PRESENCE_FIELDS: PiField[] = [
  { kind: 'number', key: 'presence.hold_ms', label: 'Hold', hint: 'Milliseconds a change has to last before it counts, 0 to 10000. Empty for 500.', integer: true, min: 0, max: 10_000 },
  { kind: 'number', key: 'presence.distance_report_m', label: 'Distance step', hint: 'Metres the nearest person has to move before the distance is sent again. Empty for 0.1.', above: 0, max: 11.2 },
]

const FUSION_MODE: PiField = {
  kind: 'choice',
  key: 'presence.fusion.mode',
  label: 'Combine by',
  hint: 'Any: someone is there if any input says so. Confirm: arriving needs a trigger and a confirm input to agree. Score: the inputs\' weights add up.',
  options: [{ value: 'any', label: 'Any input' }, { value: 'confirm', label: 'Confirm' }, { value: 'score', label: 'Score' }],
}

const FUSION_FIELDS: Record<string, PiField[]> = {
  any: [],
  confirm: [
    { kind: 'number', key: 'presence.fusion.confirm_window_s', label: 'Confirm window', hint: 'Seconds a trigger and a confirmation may be apart, 0 to 60. Empty for 5.', min: 0, max: 60 },
    { kind: 'choice', key: 'presence.fusion.unconfirmable', label: 'When nothing can confirm', hint: 'What to do while every confirm input is blind or has failed.', options: [{ value: 'trust_trigger', label: 'Trust the trigger' }, { value: 'wait', label: 'Wait' }] },
    { kind: 'number', key: 'presence.fusion.veto_after_s', label: 'Veto after', hint: 'Seconds a veto input has to say nobody before it ends presence, 1 to 3600 and more than the window. Empty for off.', min: 1, max: 3600 },
  ],
  score: [
    { kind: 'number', key: 'presence.fusion.on_score', label: 'On at', hint: 'The score at which someone is there, above 0 and at most 100. Empty for 1.', above: 0, max: 100 },
    { kind: 'number', key: 'presence.fusion.off_score', label: 'Off below', hint: 'The score below which nobody is, 0 or more and less than On at. Empty for 0.4.', min: 0, max: 100 },
  ],
}
const FUSION_HOLD: PiField = { kind: 'number', key: 'presence.fusion.hold_ms', label: 'Combined hold', hint: 'Milliseconds of hold on the combined answer, after each input\'s own, 0 to 10000. Empty for 0.', integer: true, min: 0, max: 10_000 }

const CAMERA_FIELDS: PiField[] = [
  { kind: 'window', key: 'off_hours', label: 'Off hours', hint: 'The camera is off from the first time to the second, on the Pi\'s clock, and may cross midnight. Both empty for never.' },
  { kind: 'boolean', key: 'pause_when_ignored', label: 'Off when ignored', hint: 'The camera is off while quiet hours or a schedule\'s screen-off window stop it from changing the screen, and comes on 2 minutes before they end. Turn this off if Home Assistant uses its presence then.', text: 'Turn off when ignored' },
  { kind: 'number', key: 'dark_luma', label: 'Dark below', hint: 'The picture\'s mean brightness, 0 to 255, below which the camera counts as blind. Empty for 25.', min: 0, max: 255 },
  { kind: 'number', key: 'dark_lux', label: 'Dark below (lux)', hint: 'With a light sensor, the lux below which the camera counts as blind, 0 to 100000. Empty for 3.', min: 0, max: 100_000 },
  { kind: 'number', key: 'screen_settle_s', label: 'Ignore after screen switches', hint: 'Seconds its movement is ignored after the screen goes on or off, 0 to 60. The change of light can look like someone moving. Longer if the screen turns itself back on. Empty for 15.', min: 0, max: 60 },
  { kind: 'number', key: 'motion.fps', label: 'Frames a second', hint: 'While something moves, 0.2 to 30. Empty for 5.', min: 0.2, max: 30 },
  { kind: 'number', key: 'motion.idle_fps', label: 'Frames a second when still', hint: 'After 10 seconds of stillness, 0.2 to the moving rate. Empty for 2.', min: 0.2, max: 30 },
  { kind: 'number', key: 'motion.learn_rate', label: 'Learning rate', hint: 'How fast the background learns the scene, 0.001 to 1. Empty for 0.05.', min: 0.001, max: 1 },
  { kind: 'number', key: 'motion.min_area', label: 'Smallest movement', hint: 'The share of the picture that must change, 0 to 1. Empty for 0.005.', min: 0, max: 1 },
  { kind: 'number', key: 'motion.min_frames', label: 'For frames', hint: 'How many frames in a row it must change for, 1 to 100. Empty for 2.', integer: true, min: 1, max: 100 },
  { kind: 'number', key: 'motion.light_jump', label: 'Light jump', hint: 'A change in brightness bigger than this share is a light going on, not a person, 0.01 to 10. Empty for 0.2.', min: 0.01, max: 10 },
  { kind: 'boolean', key: 'person.enabled', label: 'Person detection', hint: 'Looks for people as well as motion, when the model is installed.', text: 'Look for people' },
  { kind: 'number', key: 'person.min_confidence', label: 'Least confidence', hint: 'A box scoring less is not a person, 0.05 to 0.99. Empty for 0.45.', min: 0.05, max: 0.99 },
  { kind: 'number', key: 'person.active_interval_s', label: 'Look every (moving)', hint: 'Seconds between looks while something moves and nobody has been seen, 0.5 to 60. Empty for 2.', min: 0.5, max: 60 },
  { kind: 'number', key: 'person.still_interval_s', label: 'Look every (still)', hint: 'Seconds between looks at someone sitting still, 1 to 600 and at least the moving one. Empty for 15.', min: 1, max: 600 },
  { kind: 'number', key: 'person.max_per_minute', label: 'Most looks a minute', hint: '1 to 600. Empty for 30.', integer: true, min: 1, max: 600 },
]

function inputFields(type: string, mode: string, several: boolean): PiField[] {
  const fields: PiField[] = [
    { kind: 'number', key: 'hold_ms', label: 'Hold', hint: 'Milliseconds, 0 to 10000. Empty to use the presence hold.', integer: true, min: 0, max: 10_000 },
  ]
  if (type === 'ld2420_uart') {
    fields.push(
      { kind: 'number', key: 'min_m', label: 'From', hint: 'Metres: only someone at least this far away counts, 0 to 11.2. Empty for 0.', min: 0, max: 11.2 },
      { kind: 'number', key: 'max_m', label: 'To', hint: 'Metres: only someone at most this far away counts, up to 11.2. Empty for 11.2.', min: 0, max: 11.2 },
    )
  }
  if (type === 'camera') fields.push(...CAMERA_FIELDS)
  if (type === 'mqtt') fields.push({ kind: 'number', key: 'stale_after_s', label: 'Stale after', hint: 'Seconds without a message before the sensor counts as failed, 1 to 86400. Empty for never.', min: 1, max: 86_400 })
  if (several) fields.push({ kind: 'roles', key: 'roles', label: 'Roles', hint: 'What this input does when inputs are combined. None ticked for its default.' })
  if (several && mode === 'confirm' && type === 'ld2420_uart') {
    fields.push({ kind: 'number', key: 'trust_within_m', label: 'Trust within', hint: 'Metres: someone closer needs no confirming, up to 11.2. Empty for off.', above: 0, max: 11.2 })
  }
  if (several && mode === 'score') {
    fields.push(
      { kind: 'number', key: 'weight', label: 'Weight', hint: 'What it adds to the score while it says yes, 0 to 10. Empty for its default.', min: 0, max: 10 },
      { kind: 'number', key: 'decay_s', label: 'Fade', hint: 'Seconds its part of the score takes to fade once it stops, 0 to 600. Empty for 5.', min: 0, max: 600 },
    )
  }
  return fields
}

/** The presence groups for this agent, for the fusion mode the form has now (the fields that go with the other modes are hidden). Only settings the agent publishes are shown, so an agent without presence shows none. Thresholds stay in the file: they come from `wallcal-agent calibrate ld2420`. */
export function piPresenceGroups(state: PiSettingsState, draft: PiDraft): PiGroup[] {
  const has = (path: string) => path in state.values
  const keep = (fields: PiField[], path: (field: PiField) => string) => fields.map(field => ({ ...field, path: path(field) })).filter(field => has(field.path))
  const inputs = state.available.inputs
  const several = inputs.length > 1
  const modeValue = draft['presence.fusion.mode']
  const mode = typeof modeValue === 'string' && modeValue !== '' ? modeValue : 'any'
  const groups: PiGroup[] = []
  const presence = keep(PRESENCE_FIELDS.filter(field => field.key !== 'presence.distance_report_m' || inputs.some(input => input.type === 'ld2420_uart')), field => field.key)
  if (presence.length > 0) groups.push({ id: 'presence', title: 'Presence', fields: presence })
  if (several) {
    const fusion = keep([FUSION_MODE, FUSION_HOLD, ...(FUSION_FIELDS[mode] ?? [])], field => field.key)
    if (fusion.length > 0) groups.push({ id: 'fusion', title: 'Combining the sensors', fields: fusion })
  }
  for (const input of inputs) {
    const fields = keep(inputFields(input.type, mode, several), field => piInputPath(input.id, field.key))
    if (fields.length > 0) groups.push({ id: `input-${input.id}`, title: `${input.id} · ${INPUT_TYPE_LABELS[input.type] ?? input.type}`, fields })
  }
  return groups
}

const BUTTON_FIELDS: PiField[] = [
  { kind: 'number', key: 'button.bounce_ms', label: 'Bounce', hint: 'Milliseconds a change has to last to count, 0 to 200. Empty for 30.', integer: true, min: 0, max: 200 },
  { kind: 'number', key: 'button.double_press_ms', label: 'Double press gap', hint: 'The longest gap in milliseconds from letting go to pressing again, 100 to 2000. Empty for 400.', integer: true, min: 100, max: 2000 },
  { kind: 'number', key: 'button.long_press_ms', label: 'Long press', hint: 'Milliseconds held for a long press, 300 to 10000. Empty for 1000.', integer: true, min: 300, max: 10_000 },
]

const LIGHT_SAMPLE: PiField = { kind: 'number', key: 'light.sample_ms', label: 'Read every', hint: 'Milliseconds between readings of the sensor, 200 to 60000. Empty for 1000.', integer: true, min: 200, max: 60_000 }
const LIGHT_FIELDS: PiField[] = [
  { kind: 'number', key: 'light.change_percent', label: 'Send on a change of', hint: 'Percent different from the last one sent, 1 to 100. Empty for 10.', min: 1, max: 100 },
  { kind: 'number', key: 'light.change_lux', label: 'And at least', hint: 'Lux different, so flicker in the dark is not a change, 0 to 1000. Empty for 0.5.', min: 0, max: 1000 },
  { kind: 'number', key: 'light.report_seconds', label: 'Send at least every', hint: 'Seconds, even when nothing changes, 5 to 3600. Empty for 30.', integer: true, min: 5, max: 3600 },
]

const FALLBACK_FIELDS: PiField[] = [
  { kind: 'boolean', key: 'fallback.enabled', label: 'When the app is away', hint: 'Turns the screen off when nobody has been there a while, and on when someone comes, while the app or the broker can\'t be reached.', text: 'Look after the screen' },
  { kind: 'number', key: 'fallback.timeout_minutes', label: 'Take over after', hint: 'Minutes the app has to be away first, 1 to 1440. Empty for 5.', integer: true, min: 1, max: 1440 },
  { kind: 'number', key: 'fallback.off_after_minutes', label: 'Screen off after', hint: 'Minutes with nobody there, 1 to 1440. Empty for 10.', integer: true, min: 1, max: 1440 },
]

const SCREEN_FIELDS: PiField[] = [
  { kind: 'number', key: 'screen.poll_seconds', label: 'Check the panel every', hint: 'Seconds between reads of whether the panel is on, 0 for never or at least 5. Empty for 60.', integer: true, min: 0, max: 86_400 },
  { kind: 'number', key: 'screen.command_timeout_seconds', label: 'Command time limit', hint: 'Seconds a screen command may take, 1 to 60. Empty for 10.', integer: true, min: 1, max: 60 },
  { kind: 'number', key: 'diagnostics_interval_seconds', label: 'Diagnostics every', hint: 'Seconds between the CPU temperature, uptime and Wi-Fi readings, at least 5. Empty for 60.', integer: true, min: 5, max: 86_400 },
]

/** The agent's other groups: the button and the light sensor (when they are on, or the camera estimates the light), the offline fallback, and the screen and diagnostics. */
export function piAgentGroups(state: PiSettingsState): PiGroup[] {
  const has = (path: string) => path in state.values
  const keep = (fields: PiField[]) => fields.map(field => ({ ...field, path: field.key })).filter(field => has(field.path))
  const { sensors } = state.available
  const camera = piCameraInput(state)
  const cameraLight = camera !== null && readPiCameraLight(state.values[piInputPath(camera.id, 'light')]).on
  const groups: PiGroup[] = []
  const add = (id: string, title: string, fields: PiField[]) => {
    const kept = keep(fields)
    if (kept.length > 0) groups.push({ id, title, fields: kept })
  }
  if (sensors.button) add('button', 'Button', BUTTON_FIELDS)
  if (sensors.light || cameraLight) add('light', 'Light', [...(sensors.light ? [LIGHT_SAMPLE] : []), ...LIGHT_FIELDS])
  add('fallback', 'Without the app', FALLBACK_FIELDS)
  add('screen', 'Screen and diagnostics', SCREEN_FIELDS)
  return groups
}

/** Every group the form shows, presence first. */
export function piGroups(state: PiSettingsState, draft: PiDraft): PiGroup[] {
  return [...piPresenceGroups(state, draft), ...piAgentGroups(state)]
}

/** Every field's path the form may show for this agent, whatever the mode, so the draft holds them all. */
function allFieldPaths(state: PiSettingsState): string[] {
  const paths = new Set<string>()
  for (const mode of ['any', 'confirm', 'score']) {
    for (const group of piGroups(state, { 'presence.fusion.mode': mode })) for (const field of group.fields) paths.add(field.path)
  }
  return [...paths]
}

function fieldOf(state: PiSettingsState, path: string): PiField | undefined {
  for (const mode of ['any', 'confirm', 'score']) {
    for (const group of piGroups(state, { 'presence.fusion.mode': mode })) {
      const field = group.fields.find(candidate => candidate.path === path)
      if (field) return field
    }
  }
  return undefined
}

/** A value as the form holds it. */
function toDraft(field: PiField, value: unknown): PiDraftValue {
  if (field.kind === 'boolean') return value === true ? 'true' : 'false'
  if (field.kind === 'window') {
    const window = value as { from?: unknown, to?: unknown } | null
    return window && typeof window.from === 'string' && typeof window.to === 'string' ? [window.from, window.to] : ['', '']
  }
  if (field.kind === 'roles') return Array.isArray(value) ? value.filter((role): role is string => typeof role === 'string') : null
  if (value === null || value === undefined) return ''
  return String(value)
}

/** The form's values for the plain fields, from what the agent runs with. */
export function piFieldsDraft(state: PiSettingsState): PiDraft {
  const draft: PiDraft = {}
  for (const path of allFieldPaths(state)) draft[path] = toDraft(fieldOf(state, path)!, state.values[path])
  return draft
}

/** What is wrong with a typed time window: it has both times or neither, and they differ. */
function windowProblem(value: PiDraftValue): string | null {
  const [from = '', to = ''] = Array.isArray(value) ? value : []
  if (from === '' && to === '') return null
  if (!CLOCK.test(from) || !CLOCK.test(to)) return 'Both times, or neither'
  return from === to ? 'Two different times' : null
}

/** What is wrong with a typed number, against the field's limits. */
function numberProblem(field: Extract<PiField, { kind: 'number' }>, text: string): string | null {
  const number = Number(text)
  if (!Number.isFinite(number)) return 'A number'
  if (field.integer && !Number.isInteger(number)) return 'A whole number'
  if (field.min !== undefined && number < field.min) return `At least ${field.min}`
  if (field.above !== undefined && number <= field.above) return `More than ${field.above}`
  if (field.max !== undefined && number > field.max) return `At most ${field.max}`
  return null
}

/** What is wrong with a field's typed value, or null. The agent checks it again, with the rules that span fields. */
export function piFieldProblem(field: PiField, value: PiDraftValue): string | null {
  if (field.kind === 'window') return windowProblem(value)
  if (field.kind !== 'number' || typeof value !== 'string' || value.trim() === '') return null
  return numberProblem(field, value)
}

const CLOCK = /^(?:[01]\d|2[0-3]):[0-5]\d$/

/** A field's value to send. */
function fromDraft(field: PiField, value: PiDraftValue): unknown {
  if (field.kind === 'boolean') return value === 'true'
  if (field.kind === 'window') {
    const [from = '', to = ''] = Array.isArray(value) ? value : []
    return from === '' && to === '' ? null : { from, to }
  }
  if (field.kind === 'roles') return Array.isArray(value) && value.length > 0 ? PI_ROLES.filter(role => value.includes(role)) : null
  if (typeof value !== 'string' || value.trim() === '') return null
  return field.kind === 'number' ? Number(value) : value
}

/** The plain fields the form changed, as values to send, or null while any of them has a problem. A field set back to what the agent runs with is left out. */
export function piFieldsChanges(state: PiSettingsState, draft: PiDraft): Record<string, unknown> | null {
  const changes: Record<string, unknown> = {}
  for (const path of allFieldPaths(state)) {
    const field = fieldOf(state, path)!
    const value = draft[path] ?? null
    if (piFieldProblem(field, value) !== null) return null
    const next = fromDraft(field, value)
    if (JSON.stringify(next) !== JSON.stringify(fromDraft(field, toDraft(field, state.values[path])))) changes[path] = next
  }
  return changes
}

/** The paths of a group that were changed from the app, for its "Use the config file's". */
export function piGroupRemotePaths(state: PiSettingsState, group: PiGroup): string[] {
  return group.fields.map(field => field.path).filter(path => state.source[path] === 'remote')
}
