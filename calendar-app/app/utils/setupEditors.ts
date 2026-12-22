import { premadeId, showLayoutCommand } from '../../shared/premade-layouts'
import type { CameraKind, Command, CommandInput } from '../../shared/display'
import type {
  BehaviourSettings,
  BrightnessCurveUpdate,
  ButtonUpdate,
  CameraBody,
  CameraCreate,
  CameraSettings,
  GeneralUpdate,
  PolledEntitySettings,
  PolledEntityUpdate,
  SetupButtonAction,
  SetupTriggerWhen,
  TimersSettings,
  TimersUpdate,
} from '../../shared/settings'
import type { TriggerBody, TriggerSettings } from '../../shared/triggers'

// The drafts of the settings tabs' editors for the Home Assistant features and the
// behaviour settings (issue 207), and the bodies they send. Pure: the
// components keep a draft, compare it with what is saved to know whether there
// is anything to save, and turn it into the body. Numbers are drafted as the
// text typed, so a blank or a half-typed one is sent as it is and the server's
// message says what is wrong.

/** A number as typed: blank is null, anything else `Number()` of it (NaN for nonsense, which the server refuses). A number input's `v-model` may already hold a number. */
export function typedNumber(text: string | number): number | null {
  if (typeof text === 'number') return text
  return text.trim() === '' ? null : Number(text)
}

/** A plain copy, also of a draft Vue has made reactive (which `structuredClone` refuses). */
const plainCopy = <T>(value: T): T => JSON.parse(JSON.stringify(value)) as T

const numberText = (value: number | null | undefined): string => value === null || value === undefined ? '' : String(value)

// The time zone and the events kept --------------------------------------------

export interface EventsKeptDraft {
  monthsBack: string
  monthsAhead: string
}

export function eventsKeptDraftFrom(settings: Pick<BehaviourSettings, 'sync'>): EventsKeptDraft {
  return { monthsBack: numberText(settings.sync.months_back), monthsAhead: numberText(settings.sync.months_ahead) }
}

/** What the Events kept card says while its settings are folded away. */
export function eventsKeptSummary(settings: Pick<BehaviourSettings, 'sync'>): string {
  const months = (count: number) => `${count} ${count === 1 ? 'month' : 'months'}`
  return `This month, ${months(settings.sync.months_back)} back and ${months(settings.sync.months_ahead)} ahead.`
}

export function eventsKeptBody(draft: EventsKeptDraft): GeneralUpdate {
  return {
    sync: { months_back: typedNumber(draft.monthsBack) as number, months_ahead: typedNumber(draft.monthsAhead) as number },
  }
}

/** The IANA time zones this browser knows, for the time zone's suggestions. Empty where the browser can't list them. */
export function knownTimeZones(): string[] {
  try {
    return Intl.supportedValuesOf('timeZone')
  } catch {
    return []
  }
}

// The button ------------------------------------------------------------------

/** Every action a press can have, in the order the menu offers them. */
export const SETUP_BUTTON_ACTIONS: readonly SetupButtonAction[] = [
  'next_view', 'toggle_photo', 'next_photo', 'toggle_screen',
  'next_month', 'prev_month', 'this_month',
  'next_week', 'prev_week', 'this_week',
  'refresh', 'show_wall', 'ha', 'none',
]

export const SETUP_GESTURES = [
  { key: 'single', label: 'Single press' },
  { key: 'double', label: 'Double press' },
  { key: 'long', label: 'Long press' },
] as const satisfies readonly { key: keyof ButtonUpdate, label: string }[]

// The brightness curve ----------------------------------------------------------

export interface CurvePointDraft {
  lux: string
  brightness: string
}

export function curveDraftFrom(curve: BehaviourSettings['brightness_curve']): CurvePointDraft[] {
  return curve.map(point => ({ lux: numberText(point.lux), brightness: numberText(point.brightness) }))
}

export function curveBody(draft: readonly CurvePointDraft[]): BrightnessCurveUpdate {
  return { curve: draft.map(point => ({ lux: typedNumber(point.lux) as number, brightness: typedNumber(point.brightness) as number })) }
}

/** A point to add after the last: ten times its lux (or 10 after 0), at full brightness. */
export function nextCurvePoint(draft: readonly CurvePointDraft[]): CurvePointDraft {
  const last = typedNumber(draft.at(-1)?.lux ?? '')
  const lux = last === null || !Number.isFinite(last) ? 0 : last === 0 ? 10 : last * 10
  return { lux: String(lux), brightness: '100' }
}

// The weather and the next alarm ----------------------------------------------

export interface PolledEntityDraft {
  entityId: string
  pollSeconds: string
}

export function polledDraftFrom(settings: PolledEntitySettings | null, defaultPoll: number): PolledEntityDraft {
  return { entityId: settings?.entity_id ?? '', pollSeconds: numberText(settings?.poll_seconds ?? defaultPoll) }
}

export function polledBody(draft: PolledEntityDraft): PolledEntityUpdate {
  return { entity_id: draft.entityId.trim(), poll_seconds: typedNumber(draft.pollSeconds) as number }
}

// Kitchen timers ----------------------------------------------------------------

export interface TimersDraft {
  /** `displays` null is every display. */
  entities: { entityId: string, displays: string[] | null }[]
  pollSeconds: string
  doneSeconds: string
}

export const DEFAULT_TIMERS: TimersSettings = { entities: [], poll_seconds: 30, done_seconds: 60 }

export function timersDraftFrom(settings: TimersSettings | null): TimersDraft {
  const timers = settings ?? DEFAULT_TIMERS
  return {
    entities: timers.entities.map(entity => ({ entityId: entity.entity_id, displays: entity.displays ? [...entity.displays] : null })),
    pollSeconds: numberText(timers.poll_seconds),
    doneSeconds: numberText(timers.done_seconds),
  }
}

export function timersBody(draft: TimersDraft): TimersUpdate {
  return {
    entities: draft.entities.map(entity => ({ entity_id: entity.entityId.trim(), ...(entity.displays ? { displays: [...entity.displays] } : {}) })),
    poll_seconds: typedNumber(draft.pollSeconds) as number,
    done_seconds: typedNumber(draft.doneSeconds) as number,
  }
}

/**
 * Ticks or unticks a display in a list where null is every display: unticking
 * one from every display lists the others, and ticking the last one back is
 * every display again. An empty list is kept, for the server to refuse.
 */
export function toggleDisplay(current: readonly string[] | null, id: string, all: readonly string[]): string[] | null {
  const ticked = current ?? all
  const next = ticked.includes(id) ? ticked.filter(other => other !== id) : all.filter(other => other === id || ticked.includes(other))
  return next.length === all.length && all.every(other => next.includes(other)) ? null : next
}

// Cameras -----------------------------------------------------------------------

export interface CameraDraft {
  name: string
  /** Blank on an edit keeps the saved address. */
  url: string
  kind: 'auto' | CameraKind
}

export function cameraDraftFrom(camera: CameraSettings | null): CameraDraft {
  return { name: camera?.name ?? '', url: '', kind: camera?.kind ?? 'auto' }
}

export function cameraBody(draft: CameraDraft): CameraBody {
  const name = draft.name.trim()
  const url = draft.url.trim()
  return { ...(name ? { name } : {}), ...(url ? { url } : {}), kind: draft.kind }
}

export function cameraCreateBody(id: string, draft: CameraDraft): CameraCreate {
  return { id: id.trim(), ...cameraBody(draft), url: draft.url.trim() }
}

// Triggers ----------------------------------------------------------------------

export interface TriggerDraft {
  kind: 'state' | 'event'
  /** Entity ids, separated by commas or spaces. */
  entityIds: string
  /** States, separated by commas; blank is any. */
  from: string
  to: string
  eventType: string
  /** JSON, or blank for none. */
  eventData: string
  displays: string[] | null
  actions: CommandInput[]
}

const splitList = (text: string, by: RegExp): string[] => text.split(by).map(item => item.trim()).filter(item => item !== '')

export function blankTriggerDraft(): TriggerDraft {
  return { kind: 'state', entityIds: '', from: '', to: 'on', eventType: '', eventData: '', displays: null, actions: [] }
}

export function triggerDraftFrom(trigger: TriggerBody | TriggerSettings): TriggerDraft {
  const { when } = trigger
  const list = (value: string | number | (string | number)[] | undefined) => value === undefined ? '' : (Array.isArray(value) ? value : [value]).join(', ')
  return {
    kind: when.event_type !== undefined ? 'event' : 'state',
    entityIds: when.entity_id === undefined ? '' : (Array.isArray(when.entity_id) ? when.entity_id : [when.entity_id]).join(', '),
    from: list(when.from),
    to: list(when.to),
    eventType: when.event_type ?? '',
    eventData: when.event_data ? JSON.stringify(when.event_data) : '',
    displays: trigger.displays ? [...trigger.displays] : null,
    actions: trigger.actions.map(action => plainCopy(action) as CommandInput),
  }
}

/** The event data as typed: blank is none, JSON that doesn't read is sent as text for the server to refuse. */
function eventDataOf(text: string): unknown {
  if (text.trim() === '') return undefined
  try {
    return JSON.parse(text)
  } catch {
    return text
  }
}

/** Whether the event data reads as a JSON object (or is blank). */
export function eventDataReads(text: string): boolean {
  const value = eventDataOf(text)
  return value === undefined || (typeof value === 'object' && value !== null && !Array.isArray(value))
}

export function triggerBody(draft: TriggerDraft): TriggerBody {
  const from = splitList(draft.from, /,/)
  const to = splitList(draft.to, /,/)
  const data = eventDataOf(draft.eventData)
  const when: TriggerBody['when'] = draft.kind === 'state'
    ? { entity_id: splitList(draft.entityIds, /[\s,]+/), ...(from.length ? { from } : {}), ...(to.length ? { to } : {}) }
    : { event_type: draft.eventType.trim(), ...(data !== undefined ? { event_data: data as Record<string, unknown> } : {}) }
  return { when, ...(draft.displays ? { displays: [...draft.displays] } : {}), actions: draft.actions.map(action => plainCopy(action)) }
}

/** What the trigger waits for, in the words the list uses. */
export function triggerWhenSummary(when: TriggerSettings['when']): SetupTriggerWhen {
  return when.event_type !== undefined
    ? { kind: 'event', event_type: when.event_type, event_data: when.event_data ?? null }
    : { kind: 'state', entity_ids: when.entity_id ?? [], from: when.from ?? null, to: when.to ?? null }
}

/** The actions the form can add, each with the fields it asks for. Any other action is kept, and can be written in the Code view. */
export const TRIGGER_ACTION_CHOICES = [
  { type: 'set_camera', label: 'Show a camera' },
  { type: 'set_camera_off', label: 'Take the camera down' },
  { type: 'set_screen_on', label: 'Turn the screen on' },
  { type: 'set_screen_off', label: 'Turn the screen off' },
  { type: 'set_view', label: 'Show a layout' },
  { type: 'next_view', label: 'Go to the next layout' },
  { type: 'set_overlay', label: 'Show a message' },
  { type: 'set_overlay_off', label: 'Clear the message' },
  { type: 'set_brightness', label: 'Set the brightness' },
  { type: 'toggle_photo', label: 'Turn the photo frame on or off' },
  { type: 'photo_next', label: 'Go to the next photo' },
  { type: 'show_wall', label: 'Show the wall (switch the monitor back)' },
  { type: 'refresh', label: 'Reload the wall' },
] as const

export type TriggerActionChoice = (typeof TRIGGER_ACTION_CHOICES)[number]['type']

/** What the form asks for beside the choice. */
export interface TriggerActionFields {
  camera: string
  seconds: string
  wake: boolean
  /** The layout to show, by its id in the list of choices. */
  layout: string
  text: string
  ttl: string
  brightness: string
}

export function blankActionFields(cameraId = ''): TriggerActionFields {
  return { camera: cameraId, seconds: '60', wake: true, layout: premadeId('month'), text: '', ttl: '', brightness: '50' }
}

/** The action the choice and its fields make. A number left blank or nonsense is sent as it is, for the server to refuse. */
export function triggerAction(choice: TriggerActionChoice, fields: TriggerActionFields): CommandInput {
  switch (choice) {
    case 'set_camera': return { type: 'set_camera', camera: fields.camera, seconds: typedNumber(fields.seconds) as number, wake: fields.wake }
    case 'set_camera_off': return { type: 'set_camera', camera: null }
    case 'set_screen_on': return { type: 'set_screen', screen: 'on' }
    case 'set_screen_off': return { type: 'set_screen', screen: 'off' }
    case 'set_view': return showLayoutCommand(fields.layout)
    case 'set_overlay': {
      const ttl = typedNumber(fields.ttl)
      return { type: 'set_overlay', overlay: { text: fields.text, ...(ttl !== null ? { ttl } : {}) } }
    }
    case 'set_overlay_off': return { type: 'set_overlay', overlay: null }
    case 'set_brightness': return { type: 'set_brightness', brightness: typedNumber(fields.brightness) as number }
    default: return { type: choice }
  }
}

/** An action as the list shows it. One the form couldn't have made (an id typed in code) is still worded. */
export function triggerActionLabel(action: CommandInput, cameraName: (id: string) => string, layoutName?: (id: string) => string): string {
  // The defaults a stored action has filled in, for one added in the form before it is saved.
  const filled = action.type === 'set_camera'
    ? { seconds: 60, wake: true, ...action }
    : action.type === 'pause_schedule'
      ? { minutes: null, ...action }
      : action.type === 'show_shared'
        ? { wake: true, ...action }
        : action
  return commandLabel(filled as Command, cameraName, layoutName)
}

/** Moves the item at `index` by `by` places, within the list. */
export function moved<T>(list: readonly T[], index: number, by: -1 | 1): T[] {
  const target = index + by
  if (target < 0 || target >= list.length) return [...list]
  const next = [...list]
  ;[next[index], next[target]] = [next[target]!, next[index]!]
  return next
}
