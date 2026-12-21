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

/** A group of fields: the presence settings as a whole, how the inputs are combined, or one input. */
export interface PiGroup {
  id: string
  title: string
  fields: (PiField & { path: string })[]
}

/** A field's value as the form holds it: text for a number or a choice, the ticked roles (null for the agent's default) for roles. */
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

/** Every field's path the form may show for this agent, whatever the mode, so the draft holds them all. */
function allFieldPaths(state: PiSettingsState): string[] {
  const paths = new Set<string>()
  for (const mode of ['any', 'confirm', 'score']) {
    for (const group of piPresenceGroups(state, { 'presence.fusion.mode': mode })) for (const field of group.fields) paths.add(field.path)
  }
  return [...paths]
}

function fieldOf(state: PiSettingsState, path: string): PiField | undefined {
  for (const mode of ['any', 'confirm', 'score']) {
    for (const group of piPresenceGroups(state, { 'presence.fusion.mode': mode })) {
      const field = group.fields.find(candidate => candidate.path === path)
      if (field) return field
    }
  }
  return undefined
}

/** A value as the form holds it. */
function toDraft(field: PiField, value: unknown): PiDraftValue {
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

/** What is wrong with a field's typed value, or null. The agent checks it again, with the rules that span fields. */
export function piFieldProblem(field: PiField, value: PiDraftValue): string | null {
  if (field.kind !== 'number' || typeof value !== 'string' || value.trim() === '') return null
  const number = Number(value)
  if (!Number.isFinite(number)) return 'A number'
  if (field.integer && !Number.isInteger(number)) return 'A whole number'
  if (field.min !== undefined && number < field.min) return `At least ${field.min}`
  if (field.above !== undefined && number <= field.above) return `More than ${field.above}`
  if (field.max !== undefined && number > field.max) return `At most ${field.max}`
  return null
}

/** A field's value to send. */
function fromDraft(field: PiField, value: PiDraftValue): unknown {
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
